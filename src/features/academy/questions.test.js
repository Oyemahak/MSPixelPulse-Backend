import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../../../scripts/academy/migrate.mjs';
import { academyRouter } from './routes.js';
import { addLesson, addModule } from './content.js';
import { addCourseMember, createCourse, setCourseStatus } from './courses.js';

test('lesson questions, private screenshots and replies stay scoped and preserve previous questions', async (t) => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'academy-question-fixture-signing-key';
  t.after(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  const sql = new PGlite();
  t.after(() => sql.close());
  const client = { query: (statement, values) => values ? sql.query(statement, values) : sql.exec(statement), release() {} };
  const db = { ...client, connect: async () => client };
  await migrate(client);
  const tutor = { id: 'tutor', role: 'tutor' };
  const otherTutor = { id: 'other-tutor', role: 'tutor' };
  const admin = { id: 'admin', role: 'admin' };
  const student = { id: 'student', role: 'student', name: 'Practice student' };
  const peer = { id: 'peer', role: 'student', name: 'Another student' };
  const course = await createCourse(db, tutor, { title: 'Practice course', slug: 'practice-course' });
  const module = await addModule(db, tutor, course.id, { title: 'Practice' });
  const lesson = await addLesson(db, tutor, course.id, module.id, { title: 'Find Downloads', instructions: 'Open Downloads.' });
  const second = await addLesson(db, tutor, course.id, module.id, { title: 'Next lesson', instructions: 'Try this after Downloads.' });
  const otherCourse = await createCourse(db, tutor, { title: 'Other course', slug: 'other-course' });
  const otherModule = await addModule(db, tutor, otherCourse.id, { title: 'Other module' });
  const otherLesson = await addLesson(db, tutor, otherCourse.id, otherModule.id, { title: 'Other lesson', instructions: 'Other content.' });
  for (const member of [student, peer, otherTutor]) await addCourseMember(db, admin, course.id, member.id, member.role);
  await setCourseStatus(db, admin, course.id, 'published');
  await client.query("UPDATE academy.courses SET progression_mode='lesson' WHERE id=$1", [course.id]);
  await client.query('UPDATE academy.enrollments SET assigned_tutor_id=$1 WHERE user_id=$2 AND course_id=$3', [tutor.id, student.id, course.id]);
  await client.query(`INSERT INTO academy.course_questions(course_id,student_id,question,answer,answered_at,answered_by)
    VALUES($1,$2,'Earlier question','Earlier answer',now(),$3)`, [course.id, student.id, tutor.id]);
  const actors = new Map([tutor, otherTutor, admin, student, peer].map((actor) => [actor.id, actor]));
  let uploaded;
  const app = express();
  app.use(express.json(), academyRouter({
    authenticate: (req, res, next) => {
      req.user = actors.get(req.get('x-fixture-actor'));
      return req.user ? next() : res.status(401).json({ message: 'Unauthorized' });
    },
    database: () => db,
    users: { async list() { return { items: [student, peer], total: 2 }; } },
    drive: {
      folder: async () => 'academy-private',
      async start({ parentId, size, mimeType, appProperties }) {
        uploaded = { parents: [parentId], size, mimeType, appProperties: { ...appProperties, mspixelpulseManaged: 'true' } };
        return { uploadUrl: 'https://example.test/upload' };
      },
      async metadata(id) { return id === 'fixture-image' ? uploaded : { ...uploaded, parents: ['different-folder'] }; },
      download: async () => Readable.from('private fixture image'),
    },
  }), (error, _req, res, _next) => res.status(error.status || 500).json({ message: error.message }));
  const server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = '/operations/questions';
  async function request(actor, method, path, body) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + base + path, {
      method, headers: { 'x-fixture-actor': actor?.id || '', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { code: response.status, cache: response.headers.get('cache-control'),
      data: response.headers.get('content-type').startsWith('application/json') ? await response.json() : await response.text() };
  }
  const input = { courseId: course.id, lessonId: lesson.id, question: 'Where did my photo go?' };
  assert.equal((await request(admin, 'POST', '', input)).code, 403);
  assert.equal((await request(student, 'POST', '', { ...input, lessonId: otherLesson.id })).code, 404);
  assert.equal((await request(student, 'POST', '', { ...input, lessonId: second.id })).code, 403);
  const image = { courseId: course.id, lessonId: lesson.id, name: 'Screenshot.png', size: 1024 };
  assert.equal((await request(student, 'POST', '/files/upload', { ...image, name: 'document.pdf' })).code, 415);
  const { code, data: upload } = await request(student, 'POST', '/files/upload', image);
  assert.equal(code, 200);
  const attachment = { token: upload.token, driveId: 'fixture-image' };
  assert.equal((await request(peer, 'POST', '', { ...input, attachment })).code, 403);
  assert.equal((await request(student, 'POST', '', { ...input, attachment: { ...attachment, driveId: 'outside' } })).code, 400);
  const created = await request(student, 'POST', '', { ...input, attachment });
  assert.equal(created.code, 201);
  const id = created.data.id;
  const status = async () => {
    const result = await request(student, 'GET', '');
    assert.equal(result.code, 200);
    return result.data.find((item) => item.id === id);
  };
  const first = await status();
  assert.equal(first.status, 'waiting');
  assert.equal(first.lesson_title, 'Find Downloads');
  assert.deepEqual(first.files.map(({ name, replyId }) => [name, replyId]), [['Screenshot.png', null]]);
  assert.ok(!JSON.stringify(first).includes('fixture-image'));
  assert.equal((await request(tutor, 'GET', '?student=student&course=' + course.id)).data[0].student_name, student.name);
  assert.deepEqual((await request(otherTutor, 'GET', '')).data, []);
  assert.deepEqual((await request(peer, 'GET', '?student=student')).data, []);
  const download = '/' + id + '/files/' + first.files[0].id + '/download';
  assert.equal((await request(null, 'GET', download)).code, 401);
  assert.equal((await request(peer, 'GET', download)).code, 404);
  assert.equal((await request(otherTutor, 'GET', download)).code, 404);
  const privateFile = await request(tutor, 'GET', download);
  assert.equal(privateFile.cache, 'private, no-store');
  assert.equal(privateFile.data, 'private fixture image');
  const reply = '/' + id + '/replies';
  assert.equal((await request(otherTutor, 'POST', reply, { message: 'I cannot reply.' })).code, 404);
  assert.equal((await request(tutor, 'POST', reply, { message: 'Open Finder and check Downloads.' })).code, 201);
  assert.equal((await status()).status, 'answered');
  assert.equal((await request(student, 'PATCH', '/' + id, { resolved: true })).code, 403);
  assert.equal((await request(tutor, 'PATCH', '/' + id, { resolved: true })).code, 200);
  assert.equal((await status()).status, 'resolved');
  const staged = await request(student, 'POST', '/' + id + '/files/upload', image);
  assert.equal(staged.code, 200);
  assert.equal((await request(student, 'POST', reply, { message: 'I found it. What about the next file?',
    attachment: { token: staged.data.token, driveId: 'fixture-image' } })).code, 201);
  const reopened = await status();
  assert.equal(reopened.status, 'waiting');
  assert.deepEqual(reopened.replies.map(({ role }) => role), ['tutor', 'student']);
  assert.ok(reopened.files.some(({ replyId }) => replyId === reopened.replies[1].id));
  await request(admin, 'PUT', '/' + id, { answer: 'Choose the folder you saved it in.' });
  assert.equal((await status()).status, 'answered');
  const all = (await request(student, 'GET', '')).data;
  assert.equal(all.find(({ question }) => question === 'Earlier question').replies[0].text, 'Earlier answer');
});
