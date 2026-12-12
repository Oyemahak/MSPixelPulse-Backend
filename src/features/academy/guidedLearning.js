// Guided Learning support: lesson release, the student's place in the slides, optional lesson feedback,
// and the private pictures of the visual library.
import { AcademyError, transaction } from './database.js';
import { audit, requireLesson } from './content.js';
import { requireCourse } from './courses.js';
import { requireLessonProgression } from './progression.js';
import { isVisualAsset } from './visualAssets.js';

const feelings = ['loved', 'helpful', 'practice'];
const nextSessions = ['excited', 'looking_forward', 'question'];
// "Which way did you enjoy learning?" is kept as a plain sentence in the feedback note, so the tutor reads it naturally.
const methodNotes = { video: 'Enjoyed learning by watching the video.', slides: 'Enjoyed learning by reading the slides.', both: 'Enjoyed both the video and the slides.' };
const methodOf = (note) => Object.keys(methodNotes).find((key) => methodNotes[key] === note) ?? null;
const feedbackView = (row) => row ? { ...row, method: methodOf(row.note) } : null;
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function choice(value, allowed, label) {
  if (value === undefined || value === null || value === '') return null;
  if (!allowed.includes(value)) throw new AcademyError(400, 'Choose one of the ' + label + ' answers.');
  return value;
}

// Private pictures for the visual library, as PNG buffers by key. Used by decks built on the server.
export async function assetImages(db) {
  const { rows } = await db.query('SELECT key,data FROM academy.asset_images');
  return new Map(rows.map(({ key, data }) => [key, Buffer.from(data)]));
}

export function registerGuidedLearning(router, database, handle, users) {
  const lessonPath = '/courses/:courseId/lessons/:lessonId';

  async function studentLesson(client, req) {
    const { courseId, lessonId } = req.params;
    if (req.academyActor.role !== 'student') throw new AcademyError(403, 'Only students keep a place in a lesson.');
    const course = await requireCourse(client, req.academyActor, courseId);
    const lesson = await requireLesson(client, courseId, lessonId);
    await requireLessonProgression(client, req.academyActor, course, lesson.id);
    return { course, lesson };
  }

  router.put(lessonPath + '/release', handle(async (req, res) => {
    const { courseId, lessonId } = req.params;
    const released = req.body?.released;
    if (typeof released !== 'boolean') throw new AcademyError(400, 'Choose whether the lesson is released.');
    const lesson = await transaction(database(), async (client) => {
      const course = await requireCourse(client, req.academyActor, courseId, { edit: true, lock: true });
      if (course.status === 'archived') throw new AcademyError(409, 'Reopen this course before changing a lesson.');
      const { id } = await requireLesson(client, courseId, lessonId);
      const { rows: [saved] } = await client.query('UPDATE academy.lessons SET released=$2 WHERE id=$1 RETURNING id,title,released', [id, released]);
      await audit(client, req.academyActor, courseId, released ? 'lesson.released' : 'lesson.held');
      return saved;
    });
    res.json({ lesson });
  }));

  router.get(lessonPath + '/position', handle(async (req, res) => {
    const slide = await transaction(database(), async (client) => {
      const { lesson } = await studentLesson(client, req);
      const { rows: [row] } = await client.query('SELECT slide FROM academy.lesson_positions WHERE lesson_id=$1 AND student_id=$2', [lesson.id, req.academyActor.id]);
      return row?.slide ?? 1;
    });
    res.json({ slide });
  }));

  router.put(lessonPath + '/position', handle(async (req, res) => {
    const slide = req.body?.slide;
    if (!Number.isInteger(slide) || slide < 1 || slide > 500) throw new AcademyError(400, 'Choose a slide number.');
    await transaction(database(), async (client) => {
      const { lesson } = await studentLesson(client, req);
      await client.query(`INSERT INTO academy.lesson_positions(lesson_id,student_id,slide) VALUES ($1,$2,$3)
        ON CONFLICT (lesson_id,student_id) DO UPDATE SET slide=excluded.slide,updated_at=now()`, [lesson.id, req.academyActor.id, slide]);
    });
    res.status(204).end();
  }));

  router.get(lessonPath + '/feedback', handle(async (req, res) => {
    const feedback = await transaction(database(), async (client) => {
      const { lesson } = await studentLesson(client, req);
      const { rows: [row] } = await client.query(
        'SELECT feeling,next_session AS "nextSession",note FROM academy.lesson_feedback WHERE lesson_id=$1 AND student_id=$2', [lesson.id, req.academyActor.id]);
      return feedbackView(row);
    });
    res.json({ feedback });
  }));

  // Feedback is optional and never affects completion or what unlocks next.
  router.put(lessonPath + '/feedback', handle(async (req, res) => {
    const feeling = choice(req.body?.feeling, feelings, 'lesson');
    const nextSession = choice(req.body?.nextSession, nextSessions, 'next session');
    const method = choice(req.body?.method, Object.keys(methodNotes), 'learning');
    const note = method ? methodNotes[method]
      : typeof req.body?.note === 'string' ? req.body.note.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim() : '';
    if (note.length > 500) throw new AcademyError(400, 'Keep your note under 500 characters.');
    if (!feeling && !nextSession && !note) throw new AcademyError(400, 'Choose an answer or write a short note.');
    const feedback = await transaction(database(), async (client) => {
      const { course, lesson } = await studentLesson(client, req);
      const { rows: [saved] } = await client.query(`INSERT INTO academy.lesson_feedback(lesson_id,student_id,course_id,feeling,next_session,note)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (lesson_id,student_id) DO UPDATE SET
          feeling=coalesce(excluded.feeling,academy.lesson_feedback.feeling),
          next_session=coalesce(excluded.next_session,academy.lesson_feedback.next_session),
          note=CASE WHEN excluded.note='' THEN academy.lesson_feedback.note ELSE excluded.note END,updated_at=now()
        RETURNING feeling,next_session AS "nextSession",note`, [lesson.id, req.academyActor.id, course.id, feeling, nextSession, note]);
      return feedbackView(saved);
    });
    res.json({ feedback });
  }));

  // Tutors and admins read the feedback for a course they teach.
  router.get('/courses/:courseId/feedback', handle(async (req, res) => {
    const rows = await transaction(database(), async (client) => {
      await requireCourse(client, req.academyActor, req.params.courseId, { edit: true });
      const { rows } = await client.query(`SELECT f.lesson_id AS "lessonId",l.title AS "lessonTitle",f.student_id AS "studentId",f.feeling,
          f.next_session AS "nextSession",f.note,f.updated_at AS "updatedAt"
        FROM academy.lesson_feedback f JOIN academy.lessons l ON l.id=f.lesson_id
        WHERE f.course_id=$1 ORDER BY f.updated_at DESC LIMIT 200`, [req.params.courseId]);
      return rows;
    });
    const names = new Map(await Promise.all([...new Set(rows.map(({ studentId }) => studentId))].map(async (id) => [id, (await users.findById(id))?.name || 'Student'])));
    res.json({ feedback: rows.map((row) => ({ ...row, method: methodOf(row.note), studentName: names.get(row.studentId) })) });
  }));

  // The slide plan and narration of a lesson that Studio prepared, for building its revision video on the tutor's computer.
  router.get(lessonPath + '/media-plan', handle(async (req, res) => {
    const { courseId, lessonId } = req.params;
    const plan = await transaction(database(), async (client) => {
      await requireCourse(client, req.academyActor, courseId, { edit: true });
      const lesson = await requireLesson(client, courseId, lessonId);
      const { rows: [action] } = await client.query(
        `SELECT payload FROM academy.ai_actions WHERE course_id=$1 AND kind='guided_lesson' AND state='applied' AND outcome->>'lessonId'=$2
         ORDER BY applied_at DESC LIMIT 1`, [courseId, lesson.id]);
      if (!action?.payload?.deck) throw new AcademyError(404, 'This lesson has no Studio slide plan. Build its video from a local plan instead.');
      const { rows: files } = await client.query(
        `SELECT id,name,mime_type AS "mimeType",size_bytes AS "size" FROM academy.materials WHERE lesson_id=$1 AND archived_at IS NULL ORDER BY created_at`, [lesson.id]);
      return { lessonId: lesson.id, title: action.payload.title, deck: action.payload.deck,
        narration: action.payload.deck.slides.map((slide) => slide.notes || ''), materials: files };
    });
    res.json(plan);
  }));

  router.get('/assets/images', handle(async (_req, res) => {
    const { rows } = await database().query('SELECT key,thumb FROM academy.asset_images WHERE thumb IS NOT NULL ORDER BY key');
    res.set('Cache-Control', 'private, max-age=600');
    // Lessons and quizzes show the small copy of visual library pictures; full pictures stay on the server for slides.
    res.json({ images: Object.fromEntries(rows.filter(({ key }) => isVisualAsset(key)).map(({ key, thumb }) => [key, 'data:image/png;base64,' + Buffer.from(thumb).toString('base64')])) });
  }));

  router.put('/assets/images/:key', handle(async (req, res) => {
    if (req.academyActor.role !== 'admin') throw new AcademyError(403, 'Only an administrator can change library pictures.');
    const { key } = req.params;
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(key)) throw new AcademyError(400, 'Use a short lowercase name for the picture.');
    const png = (value, limit) => {
      const data = typeof value === 'string' ? Buffer.from(value, 'base64') : null;
      return data && data.length >= 8 && data.length <= limit && data.subarray(0, 8).equals(pngSignature) ? data : null;
    };
    const data = png(req.body?.png, 262144);
    if (!data) throw new AcademyError(400, 'Upload a PNG picture up to 256 KB.');
    const thumb = req.body?.thumb == null ? null : png(req.body.thumb, 65536);
    if (req.body?.thumb != null && !thumb) throw new AcademyError(400, 'Upload a small PNG copy up to 64 KB.');
    await transaction(database(), async (client) => {
      await client.query(`INSERT INTO academy.asset_images(key,data,thumb) VALUES ($1,$2,$3)
        ON CONFLICT (key) DO UPDATE SET data=excluded.data,thumb=excluded.thumb,updated_at=now()`, [key, data, thumb]);
      await audit(client, req.academyActor, null, 'asset.image_saved');
    });
    res.status(204).end();
  }));

  router.delete('/assets/images/:key', handle(async (req, res) => {
    if (req.academyActor.role !== 'admin') throw new AcademyError(403, 'Only an administrator can change library pictures.');
    await transaction(database(), async (client) => {
      await client.query('DELETE FROM academy.asset_images WHERE key=$1', [req.params.key]);
      await audit(client, req.academyActor, null, 'asset.image_removed');
    });
    res.status(204).end();
  }));
}
