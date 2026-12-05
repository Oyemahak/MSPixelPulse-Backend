import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { googleDrive, googleDriveRoots } from '../../google/drive.js';
import { signDriveUploadCompletion, verifyDriveUploadCompletion } from '../../storage/fileAccessToken.js';
import { audit, childId, requireLesson } from './content.js';
import { requireCourse } from './courses.js';
import { AcademyError, transaction } from './database.js';
import { httpsAcademyUrl } from './richText.js';
import { requireLessonProgression } from './progression.js';

const scope = 'academy-material';
const fileTypes = new Map([
  ['pdf', 'application/pdf'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
  ['png', 'image/png'], ['webp', 'image/webp'], ['mp4', 'video/mp4'],
  ['gif', 'image/gif'], ['heic', 'image/heic'], ['heif', 'image/heif'],
  ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4'], ['wav', 'audio/wav'],
  ['pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
]);
const materialFields = 'id, name, mime_type AS "mimeType", size_bytes AS "size"';
const lessonMaterialFields = materialFields + ', url, created_at, position';
const previewType = /^(application\/pdf|image\/(jpeg|png|webp|gif)|video\/mp4|audio\/(mpeg|mp4|wav))$/;
const isPresentation = (file) => file.mimeType === 'application/pdf' && /-slides\.pdf$/i.test(file.name);

export const academyDriveStorage = {
  async folder() {
    const configured = process.env.ACADEMY_DRIVE_FOLDER_ID?.trim();
    if (configured) return configured;
    const folder = await googleDrive.findOrCreateFolder({
      name: 'MSPixelPulse Academy', parentId: googleDriveRoots().root,
      appProperties: { folderRole: scope },
    });
    return folder.id;
  },
  start: (options) => googleDrive.createResumableUploadSession(options),
  metadata: (id) => googleDrive.getMetadata(id),
  download: (id) => googleDrive.downloadStream(id),
};

async function authorizeUpload(db, actor, courseId, lessonId, lock = false) {
  const course = await requireCourse(db, actor, courseId, { edit: true, lock });
  if (course.status === 'archived') throw new AcademyError(409, 'Reopen this course to add files.');
  await requireLesson(db, courseId, lessonId);
}

function uploadFields(body) {
  const name = String(body?.name ?? '').replace(/[\u0000-\u001f\u007f/\\]/g, '').trim();
  const extension = name.split('.').at(-1).toLowerCase();
  const mimeType = fileTypes.get(extension);
  const size = body?.size;
  if (!name.includes('.') || !mimeType || name.length > 180) {
    throw new AcademyError(415, 'Choose a PDF, PowerPoint, Word document, supported image, audio or MP4 file.');
  }
  if (!Number.isInteger(size) || size < 1 || size > 50 * 1024 * 1024) {
    throw new AcademyError(413, 'Choose a file up to 50 MB.');
  }
  return { name, size, mimeType };
}

export async function initiateAcademyUpload(drive, body, origin, scope, owner) {
  const file = uploadFields(body);
  const id = randomUUID();
  const parentId = await drive.folder();
  const { uploadUrl } = await drive.start({
    ...file, parentId, origin, appProperties: { academyMaterialId: id },
  });
  const token = signDriveUploadCompletion({ ...file, id, parentId, ...owner }, 60 * 60, scope);
  return { url: uploadUrl, token, mimeType: file.mimeType };
}

export async function confirmAcademyUpload(drive, body, scope, owner) {
  const upload = verifyDriveUploadCompletion(body?.token, scope);
  if (!upload || Object.entries(owner).some(([key, value]) => value !== upload[key])) {
    throw new AcademyError(403, 'This upload has expired or belongs to another item.');
  }
  const driveId = body?.driveId;
  if (typeof driveId !== 'string' || !/^[\w-]{1,160}$/.test(driveId)) {
    throw new AcademyError(400, 'The file upload did not finish.');
  }
  const file = await drive.metadata(driveId);
  if (file.trashed || file.appProperties?.academyMaterialId !== upload.id ||
    file.appProperties?.mspixelpulseManaged !== 'true' || !file.parents?.includes(upload.parentId) ||
    file.mimeType !== upload.mimeType || Number(file.size) !== upload.size) {
    throw new AcademyError(400, 'The uploaded file did not match the selected file.');
  }
  return { upload, driveId };
}

async function findMaterial(db, lessonId, id) {
  const { rows: [material] } = await db.query(
    'SELECT * FROM academy.materials WHERE id=$1 AND lesson_id=$2 AND archived_at IS NULL', [childId(id), lessonId]);
  if (!material) throw new AcademyError(404, 'Material not found.');
  return material;
}

async function startUpload(db, drive, actor, courseId, lessonId, body, origin) {
  await authorizeUpload(db, actor, courseId, lessonId);
  const replaceId = body?.replaceId ?? null;
  if (replaceId && !(await findMaterial(db, lessonId, replaceId)).drive_file_id) {
    throw new AcademyError(400, 'A file can only replace another file.');
  }
  return initiateAcademyUpload(drive, body, origin, scope, { courseId, lessonId, actorId: actor.id, replaceId });
}

async function finishUpload(db, drive, actor, courseId, lessonId, body) {
  await authorizeUpload(db, actor, courseId, lessonId);
  const { upload, driveId } = await confirmAcademyUpload(drive, body, scope, { courseId, lessonId, actorId: actor.id });
  return transaction(db, async (client) => {
    await authorizeUpload(client, actor, courseId, lessonId, true);
    const { rows: [existing] } = await client.query(
      `SELECT ${materialFields},drive_file_id,archived_at FROM academy.materials WHERE id=$1 AND lesson_id=$2`, [upload.id, lessonId]);
    if (existing) {
      if (existing.drive_file_id !== driveId) throw new AcademyError(409, 'This upload was already used.');
      if (existing.archived_at) throw new AcademyError(409, 'This upload is in the material archive.');
      delete existing.drive_file_id;
      delete existing.archived_at;
      return existing;
    }
    const replacing = upload.replaceId ? await findMaterial(client, lessonId, upload.replaceId) : null;
    if (replacing) await client.query('UPDATE academy.materials SET archived_at=now() WHERE id=$1', [replacing.id]);
    const { rows: [saved] } = await client.query(
      `INSERT INTO academy.materials(id, lesson_id, drive_file_id, name, mime_type, size_bytes,
          uploaded_by, position, created_at, version_group_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9,now()),$10) RETURNING ${materialFields}`,
      [upload.id, lessonId, driveId, upload.name, upload.mimeType, upload.size, actor.id,
        replacing?.position ?? null, replacing?.created_at ?? null, replacing?.version_group_id ?? replacing?.id ?? null]);
    await audit(client, actor, courseId, replacing ? 'material.replaced' : 'material.added');
    return saved;
  });
}

function linkFields(body) {
  const name = String(body?.name ?? '').trim();
  const url = httpsAcademyUrl(body?.url);
  if (!name || name.length > 180) throw new AcademyError(400, 'Enter a material name up to 180 characters.');
  if (!url) throw new AcademyError(400, 'Enter a complete HTTPS learning link.');
  return { name, url };
}

export function registerMaterials(router, database, handle, drive = academyDriveStorage) {
  const path = '/courses/:courseId/lessons/:lessonId/materials';
  router.get(path, handle(async (req, res) => {
    const { courseId, lessonId } = req.params;
    const db = database();
    const materials = await transaction(db, async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const course = await requireCourse(client, req.academyActor, courseId);
      await requireLesson(client, courseId, lessonId);
      await requireLessonProgression(client, req.academyActor, course, lessonId);
      const { rows } = await client.query(
        `SELECT ${lessonMaterialFields} FROM academy.materials WHERE lesson_id=$1 AND archived_at IS NULL ORDER BY position NULLS LAST,created_at,id`, [lessonId]);
      const student = req.academyActor.role === 'student';
      const presentation = student && rows.find(isPresentation);
      return rows.filter((file) => !student || file.url ||
        (presentation ? file.id === presentation.id : previewType.test(file.mimeType)))
        .map(({ url, position, created_at, ...file }) => url ? { ...file, url } :
          isPresentation(file) ? { ...file, presentation: true } : file);
    });
    res.json({ materials });
  }));
  router.get(path + '/archive', handle(async (req,res) => {
    const { courseId,lessonId } = req.params;
    const db = database();
    await requireCourse(db,req.academyActor,courseId,{ edit:true });
    await requireLesson(db,courseId,lessonId);
    const { rows } = await db.query(`SELECT ${materialFields},archived_at AS "archivedAt"
      FROM academy.materials WHERE lesson_id=$1 AND archived_at IS NOT NULL
      ORDER BY archived_at DESC,id LIMIT 100`,[lessonId]);
    res.json({ materials:rows });
  }));
  router.post(path + '/:materialId/restore', handle(async (req,res) => {
    const { courseId,lessonId,materialId } = req.params;
    const actor = req.academyActor;
    await transaction(database(),async (client) => {
      await authorizeUpload(client,actor,courseId,lessonId,true);
      const { rows:[original] } = await client.query(`SELECT id,position,archived_at,
        coalesce(version_group_id,id) AS group_id FROM academy.materials WHERE id=$1 AND lesson_id=$2`,
        [childId(materialId),lessonId]);
      if (!original) throw new AcademyError(404,'Material not found.');
      if (!original.archived_at) return;
      const { rows:[current] } = await client.query(`UPDATE academy.materials SET archived_at=now()
        WHERE lesson_id=$1 AND coalesce(version_group_id,id)=$2 AND archived_at IS NULL
        RETURNING position`,[lessonId,original.group_id]);
      await client.query('UPDATE academy.materials SET archived_at=NULL,position=$2 WHERE id=$1',
        [original.id,current ? current.position : original.position]);
      await audit(client,actor,courseId,'material.restored');
    });
    res.status(204).end();
  }));
  router.post(path + '/upload', handle(async (req, res) => {
    const { courseId, lessonId } = req.params;
    res.json(await startUpload(database(), drive, req.academyActor, courseId, lessonId, req.body, req.get('origin')));
  }));
  router.post(path + '/complete', handle(async (req, res) => {
    const { courseId, lessonId } = req.params;
    res.status(201).json(await finishUpload(database(), drive, req.academyActor, courseId, lessonId, req.body));
  }));
  router.post(path + '/links', handle(async (req, res) => {
    const { courseId, lessonId } = req.params;
    const actor = req.academyActor;
    const { name, url } = linkFields(req.body);
    const added = await transaction(database(), async client => {
      await authorizeUpload(client, actor, courseId, lessonId, true);
      const { rows: [link] } = await client.query(
        'INSERT INTO academy.materials(id,lesson_id,name,url,uploaded_by) VALUES($1,$2,$3,$4,$5) RETURNING id,name,url',
        [randomUUID(), lessonId, name, url, actor.id]);
      await audit(client, actor, courseId, 'material.link_added');
      return link;
    });
    res.status(201).json(added);
  }));
  router.put(path + '/order', handle(async (req, res) => {
    const { courseId, lessonId } = req.params;
    const actor = req.academyActor;
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || ids.length > 300 || new Set(ids).size !== ids.length) {
      throw new AcademyError(400, 'Choose a valid material order.');
    }
    ids.forEach(childId);
    await transaction(database(), async client => {
      await authorizeUpload(client, actor, courseId, lessonId, true);
      const { rows } = await client.query('SELECT id FROM academy.materials WHERE lesson_id=$1 AND archived_at IS NULL', [lessonId]);
      const expected = new Set(rows.map((row) => row.id));
      if (expected.size !== ids.length || ids.some((id) => !expected.has(id))) {
        throw new AcademyError(409, 'The material list changed. Refresh and reorder again.');
      }
      await client.query(`UPDATE academy.materials item SET position=ordered.position
        FROM unnest($2::uuid[]) WITH ORDINALITY AS ordered(id,position)
        WHERE item.lesson_id=$1 AND item.id=ordered.id`, [lessonId, ids]);
      await audit(client, actor, courseId, 'materials.reordered');
    });
    res.status(204).end();
  }));
  router.patch(path + '/:materialId', handle(async (req, res) => {
    const { courseId, lessonId, materialId } = req.params;
    const actor = req.academyActor;
    const name = String(req.body?.name ?? '').replace(/[\u0000-\u001f\u007f/\\]/g, '').trim();
    if (!name || name.length > 180) throw new AcademyError(400, 'Enter a material name up to 180 characters.');
    await transaction(database(), async client => {
      await authorizeUpload(client, actor, courseId, lessonId, true);
      await findMaterial(client, lessonId, materialId);
      await client.query('UPDATE academy.materials SET name=$1 WHERE id=$2 AND lesson_id=$3', [name, materialId, lessonId]);
      await audit(client, actor, courseId, 'material.renamed');
    });
    res.status(204).end();
  }));
  router.delete(path + '/:materialId', handle(async (req, res) => {
    const { courseId, lessonId, materialId } = req.params;
    const actor = req.academyActor;
    await transaction(database(), async client => {
      await authorizeUpload(client, actor, courseId, lessonId, true);
      await findMaterial(client, lessonId, materialId);
      await client.query('UPDATE academy.materials SET archived_at=now() WHERE id=$1 AND lesson_id=$2', [materialId, lessonId]);
      await audit(client, actor, courseId, 'material.archived');
    });
    res.status(204).end();
  }));
  for (const mode of ['download','preview']) router.get(path + '/:materialId/' + mode, handle(async (req, res) => {
    const { courseId, lessonId, materialId } = req.params;
    const file = await transaction(database(), async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const course = await requireCourse(client, req.academyActor, courseId);
      await requireLesson(client, courseId, lessonId);
      await requireLessonProgression(client, req.academyActor, course, lessonId);
      const { rows: [file] } = await client.query(
        'SELECT drive_file_id,name,mime_type FROM academy.materials WHERE id=$1 AND lesson_id=$2 AND archived_at IS NULL',
        [childId(materialId), lessonId]);
      if (!file?.drive_file_id) throw new AcademyError(404, 'File not found.');
      if (req.academyActor.role === 'student' && !previewType.test(file.mime_type)) {
        throw new AcademyError(404, 'File not found.');
      }
      if (mode === 'preview' && !previewType.test(file.mime_type)) throw new AcademyError(415, 'A preview is unavailable for this file.');
      return file;
    });
    if (mode === 'download') res.attachment(file.name).type('application/octet-stream');
    else res.set('Content-Disposition','inline').set('X-Content-Type-Options','nosniff').type(file.mime_type);
    if (req.method === 'HEAD') return res.end();
    const stream = await drive.download(file.drive_file_id);
    await pipeline(stream, res);
  }));
}
