import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { googleDrive, googleDriveRoots } from '../../google/drive.js';
import { signDriveUploadCompletion, verifyDriveUploadCompletion } from '../../storage/fileAccessToken.js';
import { audit, childId, requireLesson } from './content.js';
import { requireCourse } from './courses.js';
import { AcademyError, transaction } from './database.js';

const scope = 'academy-material';
const fileTypes = new Map([
  ['pdf', 'application/pdf'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
  ['png', 'image/png'], ['webp', 'image/webp'], ['mp4', 'video/mp4'],
  ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4'],
]);
const materialFields = 'id, name, mime_type AS "mimeType", size_bytes AS "size"';

const driveStorage = {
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
    throw new AcademyError(415, 'Choose a PDF, JPG, PNG, WebP, MP4, MP3 or M4A file.');
  }
  if (!Number.isInteger(size) || size < 1 || size > 50 * 1024 * 1024) {
    throw new AcademyError(413, 'Choose a file up to 50 MB.');
  }
  return { name, size, mimeType };
}

async function startUpload(db, drive, actor, courseId, lessonId, body, origin) {
  await authorizeUpload(db, actor, courseId, lessonId);
  const file = uploadFields(body);
  const id = randomUUID();
  const parentId = await drive.folder();
  const { uploadUrl } = await drive.start({
    ...file, parentId, origin, appProperties: { academyMaterialId: id },
  });
  const token = signDriveUploadCompletion({ ...file, id, parentId, courseId, lessonId, actorId: actor.id }, 60 * 60, scope);
  return { url: uploadUrl, token, mimeType: file.mimeType };
}

async function finishUpload(db, drive, actor, courseId, lessonId, body) {
  const upload = verifyDriveUploadCompletion(body?.token, scope);
  if (!upload || upload.actorId !== actor.id || upload.courseId !== courseId || upload.lessonId !== lessonId) {
    throw new AcademyError(403, 'This upload has expired or belongs to another lesson.');
  }
  const driveId = body?.driveId;
  if (typeof driveId !== 'string' || !/^[\w-]{1,160}$/.test(driveId)) {
    throw new AcademyError(400, 'The file upload did not finish.');
  }
  await authorizeUpload(db, actor, courseId, lessonId);
  const file = await drive.metadata(driveId);
  if (file.trashed || file.appProperties?.academyMaterialId !== upload.id ||
    file.appProperties?.mspixelpulseManaged !== 'true' || !file.parents?.includes(upload.parentId) ||
    file.mimeType !== upload.mimeType || Number(file.size) !== upload.size) {
    throw new AcademyError(400, 'The uploaded file did not match the selected file.');
  }
  return transaction(db, async (client) => {
    await authorizeUpload(client, actor, courseId, lessonId, true);
    const { rows: [saved] } = await client.query(
      `INSERT INTO academy.materials(id,lesson_id,drive_file_id,name,mime_type,size_bytes,uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING RETURNING ${materialFields}`,
      [upload.id, lessonId, driveId, upload.name, upload.mimeType, upload.size, actor.id]);
    if (saved) {
      await audit(client, actor, courseId, 'material.added');
      return saved;
    }
    const { rows: [existing] } = await client.query(
      `SELECT ${materialFields} FROM academy.materials WHERE id=$1 AND drive_file_id=$2`, [upload.id, driveId]);
    if (!existing) throw new AcademyError(409, 'This upload was already used.');
    return existing;
  });
}

export function registerMaterials(router, database, handle, drive = driveStorage) {
  const path = '/courses/:courseId/lessons/:lessonId/materials';
  router.get(path, handle(async (req, res) => {
    const { courseId, lessonId } = req.params;
    const db = database();
    const materials = await transaction(db, async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      await requireCourse(client, req.academyActor, courseId);
      await requireLesson(client, courseId, lessonId);
      const { rows } = await client.query(
        `SELECT ${materialFields} FROM academy.materials WHERE lesson_id=$1 ORDER BY created_at,id`, [lessonId]);
      return rows;
    });
    res.json({ materials });
  }));
  router.post(path + '/upload', handle(async (req, res) => {
    const { courseId, lessonId } = req.params;
    res.json(await startUpload(database(), drive, req.academyActor, courseId, lessonId, req.body, req.get('origin')));
  }));
  router.post(path + '/complete', handle(async (req, res) => {
    const { courseId, lessonId } = req.params;
    res.status(201).json(await finishUpload(database(), drive, req.academyActor, courseId, lessonId, req.body));
  }));
  router.get(path + '/:materialId/download', handle(async (req, res) => {
    const { courseId, lessonId, materialId } = req.params;
    const file = await transaction(database(), async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      await requireCourse(client, req.academyActor, courseId);
      await requireLesson(client, courseId, lessonId);
      const { rows: [file] } = await client.query(
        'SELECT drive_file_id,name FROM academy.materials WHERE id=$1 AND lesson_id=$2',
        [childId(materialId), lessonId]);
      if (!file) throw new AcademyError(404, 'File not found.');
      return file;
    });
    res.attachment(file.name).type('application/octet-stream');
    if (req.method === 'HEAD') return res.end();
    const stream = await drive.download(file.drive_file_id);
    await pipeline(stream, res);
  }));
}
