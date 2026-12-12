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
const pptxType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const fileTypes = new Map([
  ['pdf', 'application/pdf'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
  ['png', 'image/png'], ['webp', 'image/webp'], ['mp4', 'video/mp4'],
  ['gif', 'image/gif'], ['heic', 'image/heic'], ['heif', 'image/heif'],
  ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4'], ['wav', 'audio/wav'],
  ['pptx', pptxType], ['vtt', 'text/vtt'],
  ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
]);
const materialFields = 'id, name, mime_type AS "mimeType", size_bytes AS "size"';
const presentationFields = materialFields + ', presentation_id AS "presentationFor"';
const previewType = /^(application\/pdf|image\/(jpeg|png|webp|gif)|video\/mp4|audio\/(mpeg|mp4|wav)|text\/vtt)$/;
// A lesson's revision video is recognised by file name, like the slide preview: "<lesson>-video.mp4" (wide),
// "-video-tall.mp4" (for phones held upright), "-captions.vtt", "-chapters.vtt" and "-poster.jpg" / "-poster-tall.jpg".
const mediaRoles = [
  ['video', 'video/mp4', /-video\.mp4$/i], ['video-tall', 'video/mp4', /-video-tall\.mp4$/i],
  ['captions', 'text/vtt', /-captions\.vtt$/i], ['chapters', 'text/vtt', /-chapters\.vtt$/i], ['poster', 'image/jpeg', /-poster\.jpe?g$/i], ['poster-tall', 'image/jpeg', /-poster-tall\.jpe?g$/i],
];
export function mediaRole(file) {
  return mediaRoles.find(([, mimeType, name]) => (file.mimeType ?? file.mime_type) === mimeType && name.test(file.name ?? ''))?.[0] ?? null;
}
const streamType = /^(video\/mp4|audio\/(mpeg|mp4|wav))$/;
const mediaChunk = 2 * 1024 * 1024;
const isPresentation = (file) => file.mimeType === 'application/pdf' && (file.presentationFor || /-slides\.pdf$/i.test(file.name));
function fileView({ presentationFor, ...file }, student = false) {
  return {
    ...file,
    ...(isPresentation({ ...file, presentationFor }) ? { presentation: true } : {}),
    ...(mediaRole(file) ? { role: mediaRole(file) } : {}),
    ...(!student && presentationFor ? { presentationFor } : {}),
  };
}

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
  downloadRange: (id, start, end) => googleDrive.downloadRange(id, start, end),
};

async function authorizeUpload(db, actor, courseId, lessonId, lock = false) {
  const course = await requireCourse(db, actor, courseId, { edit: true, lock });
  if (course.status === 'archived') throw new AcademyError(409, 'Reopen this course to add files.');
  await requireLesson(db, courseId, lessonId);
}

function uploadFields(body, scope) {
  const name = String(body?.name ?? '').replace(/[\u0000-\u001f\u007f/\\]/g, '').trim();
  const extension = name.split('.').at(-1).toLowerCase();
  const mimeType = scope === 'academy-assignment' && extension === 'mov' ? 'video/quicktime' : fileTypes.get(extension);
  const size = body?.size;
  if (!name.includes('.') || !mimeType || name.length > 180) {
    throw new AcademyError(415, 'Choose a PDF, PowerPoint, Word document, supported image, audio or MP4 file.');
  }
  // Lesson videos go straight from the browser to Drive and are streamed back in small pieces, so they may be larger.
  const video = scope === 'academy-material' && mimeType === 'video/mp4';
  if (!Number.isInteger(size) || size < 1 || size > (video ? 300 : 50) * 1024 * 1024) {
    throw new AcademyError(413, video ? 'Choose a video up to 300 MB.' : 'Choose a file up to 50 MB.');
  }
  return { name, size, mimeType };
}

export async function initiateAcademyUpload(drive, body, origin, scope, owner) {
  const file = uploadFields(body, scope);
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

async function findPowerPoint(db, lessonId, presentationFor) {
  const deck = await findMaterial(db, lessonId, presentationFor);
  if (deck.mime_type !== pptxType) throw new AcademyError(400, 'Choose a PowerPoint to preview.');
  return deck;
}

async function startUpload(db, drive, actor, courseId, lessonId, body, origin) {
  await authorizeUpload(db, actor, courseId, lessonId);
  const replaceId = body?.replaceId ?? null;
  const replacing = replaceId ? await findMaterial(db, lessonId, replaceId) : null;
  if (replacing && !replacing.drive_file_id) throw new AcademyError(400, 'A file can only replace another file.');
  const presentationFor = body?.presentationFor ?? replacing?.presentation_id ?? null;
  if (presentationFor) {
    await findPowerPoint(db, lessonId, presentationFor);
    if (uploadFields(body).mimeType !== 'application/pdf' ||
        (replacing && replacing.presentation_id !== presentationFor)) {
      throw new AcademyError(400, 'Choose a PDF exported from this PowerPoint.');
    }
  }
  return initiateAcademyUpload(drive, body, origin, scope, { courseId, lessonId, actorId: actor.id, replaceId, presentationFor });
}

async function finishUpload(db, drive, actor, courseId, lessonId, body) {
  await authorizeUpload(db, actor, courseId, lessonId);
  const { upload, driveId } = await confirmAcademyUpload(drive, body, scope, { courseId, lessonId, actorId: actor.id });
  return transaction(db, async (client) => {
    await authorizeUpload(client, actor, courseId, lessonId, true);
    const { rows: [existing] } = await client.query(
      `SELECT ${presentationFields},drive_file_id,archived_at FROM academy.materials WHERE id=$1 AND lesson_id=$2`, [upload.id, lessonId]);
    if (existing) {
      if (existing.drive_file_id !== driveId) throw new AcademyError(409, 'This upload was already used.');
      if (existing.archived_at) throw new AcademyError(409, 'This upload is in the material archive.');
      delete existing.drive_file_id;
      delete existing.archived_at;
      return fileView(existing);
    }
    const replacing = upload.replaceId ? await findMaterial(client, lessonId, upload.replaceId) : null;
    const presentationFor = upload.presentationFor ?? replacing?.presentation_id ?? null;
    if (presentationFor) {
      await findPowerPoint(client, lessonId, presentationFor);
      if (upload.mimeType !== 'application/pdf' || (replacing && replacing.presentation_id !== presentationFor)) {
        throw new AcademyError(400, 'Choose a PDF exported from this PowerPoint.');
      }
      const { rows: [activePreview] } = await client.query(
        'SELECT id FROM academy.materials WHERE presentation_id=$1 AND archived_at IS NULL', [presentationFor]);
      if (activePreview && activePreview.id !== replacing?.id) throw new AcademyError(409, 'This PowerPoint already has a preview. Replace it from the file menu.');
    }
    if (replacing) await client.query('UPDATE academy.materials SET archived_at=now() WHERE id=$1', [replacing.id]);
    const { rows: [saved] } = await client.query(
      `INSERT INTO academy.materials(id, lesson_id, drive_file_id, name, mime_type, size_bytes,
          uploaded_by, position, created_at, version_group_id, presentation_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9,now()),$10,$11) RETURNING ${presentationFields}`,
      [upload.id, lessonId, driveId, upload.name, upload.mimeType, upload.size, actor.id,
        replacing?.position ?? null, replacing?.created_at ?? null, replacing?.version_group_id ?? replacing?.id ?? null,
        presentationFor]);
    await audit(client, actor, courseId, replacing ? 'material.replaced' : 'material.added');
    return fileView(saved);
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
      const lesson = await requireLesson(client, courseId, lessonId);
      await requireLessonProgression(client, req.academyActor, course, lessonId);
      const { rows } = await client.query(
        `SELECT ${presentationFields}, url FROM academy.materials WHERE lesson_id=$1 AND archived_at IS NULL
         ORDER BY position NULLS LAST,created_at,id`, [lessonId]);
      const student = req.academyActor.role === 'student';
      const activeDecks = new Set(rows.filter((file) => file.mimeType === pptxType).map((file) => file.id));
      const available = student ? rows.filter((file) => !file.presentationFor || activeDecks.has(file.presentationFor)) : rows;
      const presentation = student && available.find(isPresentation);
      // Guided courses give students the slide preview and the lesson's revision video (with its captions and poster).
      // Editable decks, notes and source files stay with staff.
      const guided = course.learningMode === 'guided';
      const media = new Map();
      for (const file of available) if (mediaRole(file) && !media.has(mediaRole(file))) media.set(mediaRole(file), file.id);
      const lessonMedia = new Set(media.values());
      return available.filter((file) => !student || (guided ? file.id === presentation?.id || lessonMedia.has(file.id)
        : file.url || (presentation ? file.id === presentation.id : previewType.test(file.mimeType))))
        .map(({ url, ...file }) => url ? { ...fileView(file, student), url } : fileView(file, student));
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
        coalesce(version_group_id,id) AS group_id,presentation_id FROM academy.materials WHERE id=$1 AND lesson_id=$2`,
        [childId(materialId),lessonId]);
      if (!original) throw new AcademyError(404,'Material not found.');
      if (!original.archived_at) return;
      if (original.presentation_id) {
        await findPowerPoint(client, lessonId, original.presentation_id);
        const { rows: [preview] } = await client.query(
          `SELECT id FROM academy.materials WHERE presentation_id=$1 AND archived_at IS NULL
           AND coalesce(version_group_id,id)<>$2`, [original.presentation_id, original.group_id]);
        if (preview) throw new AcademyError(409, 'Archive the current slide preview before restoring this one.');
      }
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
      const lesson = await requireLesson(client, courseId, lessonId);
      await requireLessonProgression(client, req.academyActor, course, lessonId);
      const { rows: [file] } = await client.query(
        `SELECT material.drive_file_id,material.name,material.mime_type,material.presentation_id
         FROM academy.materials material WHERE material.id=$1 AND material.lesson_id=$2 AND material.archived_at IS NULL
         AND ($3 <> 'student' OR material.presentation_id IS NULL OR EXISTS (
           SELECT 1 FROM academy.materials deck WHERE deck.id=material.presentation_id AND deck.archived_at IS NULL
         ))`, [childId(materialId), lessonId, req.academyActor.role]);
      if (!file?.drive_file_id) throw new AcademyError(404, 'File not found.');
      if (req.academyActor.role === 'student') {
        const slides = file.mime_type === 'application/pdf' && (file.presentation_id || /-slides\.pdf$/i.test(file.name));
        // Guided lessons: slides, captions, chapters and posters open inline; the video itself is delivered through its stream link.
        const allowed = course.learningMode === 'guided'
          ? mode === 'preview' && (slides || ['captions', 'chapters', 'poster', 'poster-tall'].includes(mediaRole(file)))
          : previewType.test(file.mime_type);
        if (!allowed) throw new AcademyError(404, 'File not found.');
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

  // A video or audio file plays from a short-lived private address, because a media player cannot send the sign-in header.
  router.post(path + '/:materialId/stream', handle(async (req, res) => {
    const { courseId, lessonId, materialId } = req.params;
    const actor = req.academyActor;
    const file = await transaction(database(), async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const course = await requireCourse(client, actor, courseId);
      await requireLesson(client, courseId, lessonId);
      await requireLessonProgression(client, actor, course, lessonId);
      const { rows: [file] } = await client.query(
        'SELECT id,drive_file_id,name,mime_type FROM academy.materials WHERE id=$1 AND lesson_id=$2 AND archived_at IS NULL', [childId(materialId), lessonId]);
      if (!file?.drive_file_id || !streamType.test(file.mime_type)) throw new AcademyError(404, 'File not found.');
      if (actor.role === 'student' && course.learningMode === 'guided' && !['video', 'video-tall'].includes(mediaRole(file))) {
        throw new AcademyError(404, 'File not found.');
      }
      return file;
    });
    const seconds = 6 * 60 * 60;
    const token = signDriveUploadCompletion({ materialId: file.id, userId: actor.id, staff: actor.role !== 'student' }, seconds, 'academy-media');
    res.json({ path: '/academy/media/' + token, expiresAt: new Date(Date.now() + seconds * 1000).toISOString() });
  }));
}

// Delivers a video or audio file in small byte ranges to the holder of a stream link. Each request checks that the
// file is still available to that person; the file's storage address is never sent to the browser.
export function registerMediaStream(router, database, handle, drive = academyDriveStorage) {
  router.get('/media/:token', handle(async (req, res) => {
    const grant = verifyDriveUploadCompletion(req.params.token, 'academy-media');
    if (!grant) throw new AcademyError(404, 'File not found.');
    const { rows: [file] } = await database().query(
      `SELECT material.drive_file_id,material.mime_type,material.size_bytes FROM academy.materials material
       JOIN academy.lessons lesson ON lesson.id=material.lesson_id JOIN academy.modules module ON module.id=lesson.module_id
       WHERE material.id=$1 AND material.archived_at IS NULL AND ($2 OR (lesson.released AND EXISTS (
         SELECT 1 FROM academy.enrollments enrollment
         WHERE enrollment.course_id=module.course_id AND enrollment.user_id=$3 AND enrollment.status='active')))`,
      [grant.materialId, grant.staff === true, grant.userId]);
    const total = Number(file?.size_bytes);
    if (!file?.drive_file_id || !streamType.test(file.mime_type) || !(total > 0)) throw new AcademyError(404, 'File not found.');
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.get('range') ?? '');
    const wanted = Boolean(range && (range[1] || range[2]));
    let start = 0, end = total - 1;
    if (wanted && !range[1]) start = Math.max(0, total - Number(range[2]));
    else if (wanted) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); }
    res.set({ 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff' });
    if (start > end || start >= total) return res.status(416).set('Content-Range', `bytes */${total}`).end();
    // A range request receives at most one small piece; the player asks for the next piece by itself.
    if (wanted) end = Math.min(end, start + mediaChunk - 1);
    res.type(file.mime_type).set('Content-Length', String(end - start + 1));
    if (wanted) res.status(206).set('Content-Range', `bytes ${start}-${end}/${total}`);
    if (req.method === 'HEAD') return res.end();
    const stream = wanted ? await drive.downloadRange(file.drive_file_id, start, end) : await drive.download(file.drive_file_id);
    await pipeline(stream, res);
  }));
}
