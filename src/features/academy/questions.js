import { pipeline } from 'node:stream/promises';
import { requireLesson } from './content.js';
import { requireCourse } from './courses.js';
import { AcademyError, transaction } from './database.js';
import { academyDriveStorage, confirmAcademyUpload, initiateAcademyUpload } from './materials.js';
import { audit, boundedText, enrolledTutor, identifier, usersInRole, uuid } from './operationsData.js';
import { requireLessonProgression } from './progression.js';

const uploadScope = 'academy-tutor-question';
const maxImageBytes = 12 * 1024 * 1024;
const joins = `FROM academy.course_questions q
  JOIN academy.courses c ON c.id=q.course_id
  JOIN academy.enrollments e ON e.course_id=q.course_id AND e.user_id=q.student_id`;

function questionScope(actor) {
  if (actor.role === 'admin') return { where: 'TRUE', values: [] };
  return { where: actor.role === 'student' ? 'q.student_id=$1' : enrolledTutor, values: [actor.id] };
}

export async function listTutorQuestions(db, actor, { studentId, courseId } = {}) {
  const { where, values } = questionScope(actor);
  const filters = [`(${where})`];
  if (studentId) filters.push(`q.student_id=$${values.push(identifier(studentId, 'student'))}`);
  if (courseId) filters.push(`q.course_id=$${values.push(uuid(courseId, 'Course'))}`);
  const { rows } = await db.query(`SELECT q.id,q.course_id,q.student_id,q.lesson_id,q.question,q.asked_at,q.answered_at,q.resolved_at,
    c.title,l.title AS lesson_title,coalesce(replies.items,'[]'::jsonb) AS replies,coalesce(files.items,'[]'::jsonb) AS files,
    CASE WHEN q.resolved_at IS NOT NULL THEN 'resolved'
      WHEN coalesce(replies.latest_role, CASE WHEN q.answer IS NOT NULL THEN 'tutor' END) = 'tutor' THEN 'answered'
      ELSE 'waiting' END AS status,
    q.answer AS legacy_answer
    ${joins}
    LEFT JOIN academy.lessons l ON l.id=q.lesson_id
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('id',id,'role',author_role,'text',message,'at',posted_at) ORDER BY position) AS items,
        (array_agg(author_role ORDER BY position DESC))[1] AS latest_role,max(posted_at) AS activity
      FROM academy.course_question_replies r WHERE r.question_id=q.id
    ) replies ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('id',id,'replyId',reply_id,'name',name,'mimeType',mime_type) ORDER BY id) AS items
      FROM academy.course_question_files f WHERE f.question_id=q.id
    ) files ON true
    WHERE ${filters.join(' AND ')}
    ORDER BY (q.resolved_at IS NOT NULL),greatest(replies.activity,q.asked_at,q.answered_at) DESC,q.id
    LIMIT 250`, values);
  return rows.map(({ legacy_answer, replies, ...row }) => ({
    ...row,
    answer: replies.findLast((reply) => reply.role === 'tutor')?.text ?? legacy_answer,
    replies: legacy_answer
      ? [{ id: 'original-answer', role: 'tutor', text: legacy_answer, at: row.answered_at }, ...replies]
      : replies,
  }));
}

async function findQuestion(db, actor, questionId, lock = false) {
  const { where, values } = questionScope(actor);
  const key = values.push(uuid(questionId, 'Question'));
  const { rows: [question] } = await db.query(`SELECT q.id,q.course_id,q.lesson_id,q.student_id
    ${joins} WHERE (${where}) AND q.id=$${key}${lock ? ' FOR UPDATE OF q' : ''}`, values);
  if (!question) throw new AcademyError(404, 'Question not found.');
  return question;
}

async function authorizeNewQuestion(db, actor, { courseId, lessonId } = {}, lock = false) {
  if (actor.role !== 'student') throw new AcademyError(403, 'Student access required.');
  const course = await requireCourse(db, actor, courseId, { lock });
  if (lessonId) {
    await requireLesson(db, courseId, lessonId);
    await requireLessonProgression(db, actor, course, lessonId);
  }
  return { actorId: actor.id, courseId, lessonId: lessonId ?? null, questionId: null };
}

async function authorizeReply(db, actor, questionId, lock = false) {
  const question = await findQuestion(db, actor, questionId, lock);
  await requireCourse(db, actor, question.course_id, { edit: actor.role !== 'student' });
  return { actorId: actor.id, courseId: question.course_id, lessonId: question.lesson_id,
    questionId: question.id, studentId: question.student_id };
}

function validateImage(file) {
  if (typeof file?.name !== 'string' || !/\.(png|jpe?g|webp|gif|heic|heif)$/i.test(file.name)) {
    throw new AcademyError(415, 'Choose a screenshot or a supported image file.');
  }
  if (!Number.isInteger(file.size) || file.size < 1 || file.size > maxImageBytes) {
    throw new AcademyError(413, 'Choose an image up to 12 MB.');
  }
}

async function readAttachment(drive, body, owner) {
  if (body?.attachment == null) return null;
  const image = await confirmAcademyUpload(drive, body.attachment, uploadScope, owner);
  validateImage(image.upload);
  return image;
}

async function saveAttachment(db, questionId, replyId, image) {
  if (!image) return;
  const { upload, driveId } = image;
  const { rowCount } = await db.query(`INSERT INTO academy.course_question_files
    (id,question_id,reply_id,drive_file_id,name,mime_type) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
  [upload.id, questionId, replyId, driveId, upload.name, upload.mimeType]);
  if (!rowCount) throw new AcademyError(409, 'This image is already attached. Choose it again for another message.');
}

export function registerTutorQuestions(router, database, handle, users, drive = academyDriveStorage) {
  const base = '/operations/questions';
  const write = (method, suffix, fn, status = 200) => router[method](base + suffix, handle(async (req, res) => {
    res.status(status).json(await fn(database(), req.academyActor, req));
  }));

  router.get(base, handle(async (req, res) => {
    const actor = req.academyActor;
    const rows = await listTutorQuestions(database(), actor, { studentId: req.query.student, courseId: req.query.course });
    if (actor.role === 'student' || !rows.length) return res.json(rows);
    const names = new Map((await usersInRole(users, 'student')).map((student) => [String(student._id || student.id), student.name]));
    return res.json(rows.map((row) => ({ ...row, student_name: names.get(row.student_id) || 'Student' })));
  }));

  for (const suffix of ['/files/upload', '/:id/files/upload']) write('post', suffix, async (db, actor, req) => {
    if (actor.role !== 'student') throw new AcademyError(403, 'Student access required.');
    const owner = req.params.id
      ? await authorizeReply(db, actor, req.params.id)
      : await authorizeNewQuestion(db, actor, req.body);
    validateImage(req.body);
    return initiateAcademyUpload(drive, req.body, req.get('origin'), uploadScope, owner);
  });

  write('post', '', async (db, actor, req) => {
    const text = boundedText(req.body?.question, 2000, 'your question', { required: true });
    const owner = await authorizeNewQuestion(db, actor, req.body);
    const image = await readAttachment(drive, req.body, owner);
    return transaction(db, async (client) => {
      await authorizeNewQuestion(client, actor, req.body, true);
      const { rows: [saved] } = await client.query(`INSERT INTO academy.course_questions(course_id,student_id,question,lesson_id)
        VALUES($1,$2,$3,$4) RETURNING id`, [owner.courseId, actor.id, text, owner.lessonId]);
      await saveAttachment(client, saved.id, null, image);
      await audit(client, actor, 'question.asked', owner.courseId, actor.id);
      return saved;
    });
  }, 201);

  async function reply(db, actor, req) {
    const role = actor.role === 'student' ? 'student' : 'tutor';
    const text = boundedText(req.body?.message ?? req.body?.answer, role === 'student' ? 2000 : 3000,
      'your reply', { required: true });
    if (role !== 'student' && req.body?.attachment != null) throw new AcademyError(403, 'Only students can attach images.');
    const owner = await authorizeReply(db, actor, req.params.id);
    const image = await readAttachment(drive, req.body, owner);
    return transaction(db, async (client) => {
      const current = await authorizeReply(client, actor, req.params.id, true);
      const { rows: [saved] } = await client.query(`INSERT INTO academy.course_question_replies(question_id,author_role,message,position)
        SELECT $1,$2,$3,coalesce(max(position),0)+1 FROM academy.course_question_replies WHERE question_id=$1 RETURNING id`,
      [current.questionId, role, text]);
      await saveAttachment(client, current.questionId, saved.id, image);
      await client.query('UPDATE academy.course_questions SET resolved_at=NULL WHERE id=$1', [current.questionId]);
      await audit(client, actor, role === 'student' ? 'question.followed_up' : 'question.answered', current.courseId, current.studentId);
      return saved;
    });
  }
  write('post', '/:id/replies', reply, 201);
  write('put', '/:id', (db, actor, req) => {
    if (actor.role === 'student') throw new AcademyError(403, 'Tutor access required.');
    return reply(db, actor, req);
  });

  write('patch', '/:id', (db, actor, req) => {
    if (actor.role === 'student') throw new AcademyError(403, 'Tutor access required.');
    if (typeof req.body?.resolved !== 'boolean') throw new AcademyError(400, 'Choose whether the question is resolved.');
    return transaction(db, async (client) => {
      const current = await authorizeReply(client, actor, req.params.id, true);
      await client.query('UPDATE academy.course_questions SET resolved_at=CASE WHEN $2 THEN coalesce(resolved_at,now()) END WHERE id=$1',
        [current.questionId, req.body.resolved]);
      await audit(client, actor, req.body.resolved ? 'question.resolved' : 'question.reopened', current.courseId, current.studentId);
      return { id: current.questionId };
    });
  });

  router.get(base + '/:id/files/:fileId/download', handle(async (req, res) => {
    const db = database();
    const question = await findQuestion(db, req.academyActor, req.params.id);
    const { rows: [file] } = await db.query(`SELECT drive_file_id,name FROM academy.course_question_files
      WHERE question_id=$1 AND id=$2`, [question.id, uuid(req.params.fileId, 'Attachment')]);
    if (!file) throw new AcademyError(404, 'Attachment not found.');
    const stream = await drive.download(file.drive_file_id);
    res.attachment(file.name).type('application/octet-stream').set('X-Content-Type-Options', 'nosniff');
    await pipeline(stream, res);
  }));
}
