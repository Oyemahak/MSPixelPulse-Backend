import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { academyRouter } from './routes.js';
import { migrate } from '../../../scripts/academy/migrate.mjs';

test('Academy course lifecycle uses PostgreSQL and scopes every role', async t => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'academy-http-fixture-signing-key';
  t.after(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  const sql = new PGlite();
  t.after(() => sql.close());
  const client = { query: (statement, values) => values ? sql.query(statement, values) : sql.exec(statement), release() {} };
  await migrate(client);
  let driveFile;
  const router = academyRouter({
    authenticate: (req, res, next) => {
      const id = req.get('x-fixture-user');
      if (!id) return res.status(401).json({ message: 'Sign in required.' });
      req.user = { id, role: id.replace(/^other-/, '') };
      next();
    },
    database: () => ({ ...client, connect: async () => client }),
    drive: {
      folder: async () => 'private-academy-folder',
      async start({ name, parentId, mimeType, size, appProperties }) {
        driveFile = { name, parents: [parentId], mimeType, size, appProperties: { ...appProperties, mspixelpulseManaged: 'true' } };
        return { uploadUrl: 'https://drive.example.test/upload' };
      },
      metadata: async (id) => ['uploaded-fixture','replacement-fixture','assignment-fixture',
        'day-one-presentation','day-one-video-source','staff-deck'].includes(id) ? driveFile : { ...driveFile, parents: ['another-folder'] },
      download: async () => Readable.from(['fixture-body']),
    },
    generator: {
      ready: () => true,
      draft: async (topic) => 'Practice with ' + topic,
    },
    users: { async findById(id, options) {
      assert.equal(options.fresh, true);
      return ['student', 'other-student', 'other-tutor'].includes(id)
        ? { role: id.replace(/^other-/, ''), status: 'active', accountStatus: 'active' } : null;
    } },
  });
  const app = express();
  app.use('/api/academy', express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/academy';
  async function request(role, method, path, body) {
    const response = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(role ? { 'x-fixture-user': role } : {}) },
      body: JSON.stringify(body),
    });
    const json = response.headers.get('content-type')?.includes('application/json');
    return { code: response.status, data: response.status === 204 ? null : json ? await response.json() : await response.text() };
  }

  const details = { title: 'Disposable course', slug: 'digital-life-mastery' };
  assert.equal((await request(null, 'GET', '/courses')).code, 401);
  assert.equal((await request('client', 'GET', '/courses')).code, 403);
  assert.equal((await request('student', 'POST', '/courses', details)).code, 403);
  assert.equal((await request('tutor', 'POST', '/courses', { ...details, slug: 'invalid slug' })).code, 400);
  const created = await request('tutor', 'POST', '/courses', details);
  assert.equal(created.code, 201);
  assert.equal(created.data.course.status, 'draft');
  const id = created.data.course.id;
  assert.equal((await request('tutor', 'POST', '/courses', details)).code, 409);
  const course = '/courses/' + id;
  const ids = async role => (await request(role, 'GET', '/courses')).data.courses.map(c => c.id);
  assert.deepEqual(await ids('other-tutor'), []);
  assert.deepEqual(await ids('tutor'), [id]);
  assert.deepEqual(await ids('admin'), [id]);
  assert.deepEqual(await ids('student'), []);
  assert.equal((await request('other-tutor', 'PATCH', course + '/status', { status: 'published' })).code, 404);
  assert.equal((await request('tutor', 'PUT', course + '/enrollments', { userId: 'student' })).code, 403);
  assert.equal((await request('admin', 'PUT', course + '/enrollments', { userId: 'missing' })).code, 400);
  assert.equal((await request('admin', 'PUT', course + '/enrollments', { userId: 'student' })).code, 204);
  assert.equal((await request('admin', 'PUT', course + '/enrollments', { userId: 'student' })).code, 204);
  assert.deepEqual(await ids('student'), []);
  const createdModule = await request('tutor', 'POST', course + '/modules', { title: 'Practice' });
  assert.equal(createdModule.code, 201);
  const lesson = await request('tutor', 'POST', course + '/modules/' + createdModule.data.id + '/lessons',
    { title: 'First lesson', instructions: 'Read the guide and practice.' });
  assert.equal(lesson.code, 201);
  const lessonPath = course + '/lessons/' + lesson.data.id;
  const materialsPath = lessonPath + '/materials';
  // Lesson videos may be larger than other files; captions are accepted as text.
  const megabyte = 1024 * 1024;
  assert.equal((await request('tutor', 'POST', materialsPath + '/upload', { name: 'notes.pdf', size: 51 * megabyte })).code, 413);
  assert.equal((await request('tutor', 'POST', materialsPath + '/upload', { name: 'lesson-video.mp4', size: 280 * megabyte })).code, 200);
  assert.equal((await request('tutor', 'POST', materialsPath + '/upload', { name: 'lesson-video.mp4', size: 301 * megabyte })).code, 413);
  assert.equal((await request('tutor', 'POST', materialsPath + '/upload', { name: 'lesson-captions.vtt', size: 900 })).data.mimeType, 'text/vtt');
  const upload = await request('tutor', 'POST', materialsPath + '/upload', { name: 'notes.pdf', size: 12 });
  assert.equal(upload.code, 200);
  assert.equal(upload.data.mimeType, 'application/pdf');
  const finish = { token: upload.data.token, driveId: 'uploaded-fixture' };
  assert.equal((await request('admin', 'POST', materialsPath + '/complete', finish)).code, 403);
  assert.equal((await request('tutor', 'POST', materialsPath + '/complete', { ...finish, driveId: 'wrong-fixture' })).code, 400);
  const material = await request('tutor', 'POST', materialsPath + '/complete', finish);
  assert.equal(material.code, 201);
  assert.equal((await request('tutor', 'POST', materialsPath + '/complete', finish)).data.id, material.data.id);
  assert.deepEqual(Object.keys(material.data).sort(), ['id', 'mimeType', 'name', 'size']);
  assert.equal((await request('student', 'GET', materialsPath)).code, 404);
  assert.equal((await request('other-tutor', 'POST', materialsPath + '/upload', { name: 'notes.pdf', size: 12 })).code, 404);
  assert.equal((await request('tutor', 'POST', materialsPath + '/upload', { name: 'notes.html', size: 12 })).code, 415);
  const generatePath = course + '/generate-lesson';
  await client.query('UPDATE academy.ai_settings SET hourly_request_limit=8');
  assert.equal((await request('student', 'POST', generatePath, { topic: 'Passwords' })).code, 403);
  for (let count = 0; count < 8; count += 1) {
    assert.deepEqual((await request('tutor', 'POST', generatePath, { topic: 'Folders' })).data, { instructions: 'Practice with Folders' });
  }
  assert.equal((await request('tutor', 'POST', generatePath, { topic: 'Folders' })).code, 429);
  assert.equal((await request('student', 'GET', course + '/outline')).code, 404);
  assert.equal((await request('admin', 'PUT', course + '/tutors', { userId: 'other-tutor' })).code, 204);
  assert.equal((await request('other-tutor', 'PATCH', course + '/status', { status: 'published' })).code, 200);
  assert.deepEqual(await ids('other-tutor'), [id]);
  assert.deepEqual(await ids('student'), [id]);
  assert.deepEqual(await ids('other-student'), []);
  assert.equal((await request('tutor', 'PUT', lessonPath, { title: 'Updated lesson', instructions: 'Read the updated guide.' })).code, 200);
  assert.equal((await request('student', 'PUT', lessonPath + '/completion', {})).code, 204);
  const outline = await request('student', 'GET', course + '/outline');
  assert.ok(outline.data.modules[0].lessons[0].completedAt);
  assert.equal(outline.data.modules[0].lessons[0].title, 'Updated lesson');
  assert.deepEqual((await request('student', 'GET', materialsPath)).data.materials, [material.data]);
  const downloadPath = materialsPath + '/' + material.data.id + '/download';
  assert.equal((await request('student', 'GET', downloadPath)).data, 'fixture-body');
  assert.equal((await request('other-student', 'GET', downloadPath)).code, 404);

  const replacement = await request('tutor','POST',materialsPath+'/upload',{
    name:'better-notes.pdf',size:12,replaceId:material.data.id,
  });
  assert.equal(replacement.code,200);
  const updated = await request('tutor','POST',materialsPath+'/complete',{
    token:replacement.data.token,driveId:'replacement-fixture',
  });
  assert.equal(updated.code,201);
  assert.deepEqual((await request('student','GET',materialsPath)).data.materials.map(({ id }) => id),[updated.data.id]);
  assert.equal((await request('student','GET',downloadPath)).code,404);
  assert.equal((await request('student','GET',materialsPath+'/archive')).code,403);
  const archived = await request('tutor','GET',materialsPath+'/archive');
  assert.deepEqual(archived.data.materials.map(({ id }) => id),[material.data.id]);
  assert.equal((await request('student','POST',materialsPath+'/'+material.data.id+'/restore')).code,403);
  assert.equal((await request('tutor','POST',materialsPath+'/'+material.data.id+'/restore')).code,204);
  assert.equal((await request('student','GET',downloadPath)).code,200);
  assert.equal((await request('student','GET',materialsPath+'/'+updated.data.id+'/download')).code,404);

  const dayOne = await request('tutor', 'POST', course + '/modules/' + createdModule.data.id + '/lessons', {
    title: 'Day 1 — Getting Comfortable with Your MacBook', instructions: 'Practise finding your files.',
  });
  assert.equal(dayOne.code, 201);
  const dayOneMaterials = course + '/lessons/' + dayOne.data.id + '/materials';
  for (const [driveId, name, studentCanDownload] of [
    ['day-one-presentation', 'Day 1 — Getting Comfortable with Your MacBook.pptx', false],
    ['day-one-video-source', 'Day 1 — NotebookLM source and video instructions.docx', false],
    ['staff-deck', 'Staff-only presentation.pptx', false],
  ]) {
    const { data: start } = await request('tutor', 'POST', dayOneMaterials + '/upload', { name, size: 12 });
    const uploaded = await request('tutor', 'POST', dayOneMaterials + '/complete', { token: start.token, driveId });
    assert.equal(uploaded.code, 201);
    const filePath = dayOneMaterials + '/' + uploaded.data.id;
    const studentFiles = await request('student', 'GET', dayOneMaterials);
    assert.equal(studentFiles.data.materials.some((file) => file.id === uploaded.data.id), studentCanDownload);
    assert.equal((await request('student', 'GET', filePath + '/download')).code, studentCanDownload ? 200 : 404);
    assert.equal((await request('other-student', 'GET', filePath + '/download')).code, 404);
    assert.equal((await request('student', 'GET', filePath + '/preview')).code, 404);
  }

  const assignmentPath = course + '/assignments';
  const assignmentFields = { title: 'Practice task', instructions: 'Describe what you learned.', maxMarks: 10 };
  assert.equal((await request('student', 'POST', assignmentPath, assignmentFields)).code, 403);
  assert.equal((await request('tutor', 'POST', assignmentPath, { ...assignmentFields, maxMarks: 0 })).code, 400);
  const practical = await request('tutor', 'POST', assignmentPath, assignmentFields);
  assert.equal(practical.code, 201);
  assert.equal(practical.data.hasQuiz, false);
  const assignment = assignmentPath + '/' + practical.data.id;
  assert.equal((await request('other-student', 'GET', assignment)).code, 404);
  const uploadPractice = await request('student', 'POST', assignment + '/files/upload', { name: 'practice.mov', size: 12 });
  assert.equal(uploadPractice.code, 200);
  assert.equal(uploadPractice.data.mimeType, 'video/quicktime');
  const practiceFile = await request('student', 'POST', assignment + '/files/complete', {
    token: uploadPractice.data.token, driveId: 'assignment-fixture',
  });
  assert.equal(practiceFile.code, 201);
  const privatePractice = assignment + '/files/' + practiceFile.data.id + '/download';
  assert.equal((await request('student', 'GET', privatePractice)).code, 200);
  assert.equal((await request('tutor', 'GET', privatePractice)).code, 404);
  const answer = { answer: 'First answer', previousAttempt: null, revision: null };
  const draft = await request('student', 'PUT', assignment + '/draft', answer);
  assert.equal(draft.code, 200);
  assert.equal((await request('student', 'GET', assignment)).data.draft.draft_text, answer.answer);
  assert.equal((await request('tutor', 'GET', assignment)).data.draft, null);
  assert.equal((await request('student', 'PUT', assignment + '/submit', answer)).code, 409);
  const first = await request('student', 'PUT', assignment + '/submit', { ...answer, revision: draft.data.revision });
  assert.equal(first.code, 200);
  assert.equal((await request('tutor', 'GET', privatePractice)).code, 200);
  assert.equal((await request('other-student', 'GET', privatePractice)).code, 404);
  assert.equal((await request('student', 'GET', assignment)).data.draft, null);
  const firstReview = assignment + '/attempts/' + first.data.id;
  assert.equal((await request('student', 'PATCH', firstReview, { status: 'graded', score: 8, feedback: '' })).code, 403);
  assert.equal((await request('tutor', 'PATCH', firstReview, { status: 'needs_revision', feedback: 'Add an example.' })).code, 200);
  const revised = await request('student', 'PUT', assignment + '/submit', {
    answer: 'Revised answer with an example.', previousAttempt: first.data.id, revision: null,
  });
  assert.equal(revised.code, 200);
  const finalReview = assignment + '/attempts/' + revised.data.id;
  assert.equal((await request('tutor', 'PATCH', finalReview, { status: 'graded', score: 11, feedback: '' })).code, 400);
  assert.equal((await request('tutor', 'PATCH', finalReview, { status: 'graded', score: 9, feedback: 'Good example.' })).code, 200);
  const history = (await request('student', 'GET', assignment)).data.attempts;
  assert.deepEqual(history.map(attempt => [attempt.attempt, attempt.status, attempt.score]), [
    [2, 'graded', 9], [1, 'needs_revision', null],
  ]);
  assert.equal((await request('admin', 'PUT', course + '/enrollments', { userId: 'other-student' })).code, 204);
  assert.deepEqual((await request('other-student', 'GET', assignment)).data.attempts, []);
  assert.equal((await request('admin', 'DELETE', course + '/enrollments', { userId: 'other-student' })).code, 204);
  assert.equal((await request('other-student', 'GET', assignment)).code, 404);

  assert.equal((await request('admin', 'PATCH', course + '/status', { status: 'archived' })).code, 200);
  assert.deepEqual(await ids('student'), []);
  const { rows } = await sql.query('SELECT action,subject_user_id FROM academy.audit_events WHERE course_id = $1', [id]);
  assert.deepEqual(rows.map(r => r.action).sort(), [
    'assignment.created', 'assignment.graded', 'assignment.needs_revision', 'assignment.submitted', 'assignment.submitted',
    'course.archived', 'course.created', 'course.published', 'lesson.created', 'lesson.created', 'lesson.updated',
    'material.added', 'material.added', 'material.added', 'material.added', 'material.replaced', 'material.restored', 'module.created',
    'student.assigned', 'student.assigned', 'student.removed', 'tutor.assigned',
  ]);
  assert.deepEqual(rows.filter(row => row.action === 'student.assigned').map(row => row.subject_user_id).sort(),
    ['other-student', 'student']);
  // A failed audit write must roll back the associated course write as well.
  await sql.exec('ALTER TABLE academy.audit_events RENAME TO unavailable_audit');
  assert.equal((await request('tutor', 'POST', '/courses', { ...details, slug: 'rollback' })).code, 503);
  assert.deepEqual(await ids('admin'), [id]);
});
