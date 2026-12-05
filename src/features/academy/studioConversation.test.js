import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../../../scripts/academy/migrate.mjs';
import { addLesson, addModule } from './content.js';
import { addCourseMember, createCourse, setCourseStatus } from './courses.js';
import { academyRouter } from './routes.js';
import { updateStudioSettings } from './studioUsage.js';

test('Studio clarification and visual review share budgets, respect ownership, and only publish on approval', async (t) => {
  const engine = new PGlite();
  t.after(() => engine.close());
  const client = { query: (sql, values) => values || !sql.includes(';') ? engine.query(sql, values ?? []) : engine.exec(sql), release() {} };
  const db = { ...client, connect: async () => client };
  await migrate(client);

  const admin = { id: 'admin', role: 'admin' };
  const tutor = { id: 'tutor', role: 'tutor' };
  const student = { id: 'student', role: 'student' };
  const actors = { admin, tutor, student };
  const calls = [];
  const provider = (kind, result) => async (message) => {
    calls.push([kind, message]);
    return { usage: { input_tokens: 35, output_tokens: 45 }, content: [{ type: 'text', text: JSON.stringify(result) }] };
  };
  const generator = {
    ready: () => true,
    studioBrief: provider('brief', { questions: ['Which device will the learner use?'] }),
    studioVisual: provider('visual', { title: 'Find a download', blocks: [{
      type: 'walkthrough', title: 'Find the file', body: '', items: [{ label: 'Open Downloads', detail: 'Look for the file name.' }],
    }] }),
    studioDraft: provider('studio', { title: 'Downloads on a Mac', description: '', modules: [{ title: 'Downloads', lesson: 'Open Finder.' }] }),
  };
  const app = express();
  app.use(express.json(), academyRouter({
    authenticate(req, _res, next) { req.user = actors[req.get('authorization')]; next(); },
    database: () => db, generator,
  }));
  const server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (actor, path, method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method, headers: { authorization: actor.id, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });

  const course = await createCourse(db, tutor, { title: 'Lesson previews', slug: 'lesson-previews' });
  const otherCourse = await createCourse(db, admin, { title: 'Other course', slug: 'other-course' });
  const module = await addModule(db, tutor, course.id, { title: 'Apple basics' });
  const otherModule = await addModule(db, admin, otherCourse.id, { title: 'Other module' });
  const lesson = await addLesson(db, tutor, course.id, module.id, {
    title: 'Find a file', instructions: 'Try opening Finder. Omit guest@example.test or https://example.test/private.',
  });
  const otherLesson = await addLesson(db, admin, otherCourse.id, otherModule.id, { title: 'Course boundary', instructions: 'Other material.' });
  await addCourseMember(db, admin, course.id, student.id, 'student');
  await setCourseStatus(db, tutor, course.id, 'published');
  await updateStudioSettings(db, admin, { enabled: true, model: 'claude-haiku-5-5', dailyCents: 100, monthlyCents: 1000, hourlyLimit: 4 });

  const scope = { courseId: course.id, context: { kind: 'lesson', id: lesson.id }, prompt: 'Make a walkthrough for finding a download.', mode: 'visual' };
  const blocksPath = `/courses/${course.id}/lessons/${lesson.id}/blocks`;
  const readBlocks = async () => (await request(student, blocksPath)).json();
  const existing = { id: 'starter', type: 'tip', title: 'Keep this tip', body: 'Use the Finder sidebar.' };
  assert.equal((await request(tutor, blocksPath, 'PUT', { blocks: [existing], version: 0 })).status, 200);
  assert.equal((await request(student, '/studio/brief', 'POST', scope)).status, 403);
  assert.equal((await request(tutor, '/studio/brief', 'POST', { ...scope, context: { kind: 'lesson', id: otherLesson.id } })).status, 404);
  assert.equal(calls.length, 0);
  const briefRequest = { ...scope, requestKey: randomUUID() };
  const brief = await (await request(tutor, '/studio/brief', 'POST', briefRequest)).json();
  assert.deepEqual(brief.result.questions, ['Which device will the learner use?']);
  assert.equal((await (await request(tutor, '/studio/brief', 'POST', briefRequest)).json()).cached, true);
  assert.equal(calls[0][1].max_tokens, 220);
  const source = JSON.parse(calls[0][1].messages[0].content).context.source;
  assert.match(source, /opening Finder/);
  assert.doesNotMatch(source, /guest@example|example\.test/);

  const draft = await (await request(tutor, '/studio/visuals', 'POST', { ...scope, prompt: 'Use the Mac Finder.' })).json();
  const draftPath = '/studio/visuals/' + draft.id;
  const attachment = { courseId: course.id, lessonId: lesson.id, confirm: true, replaceBlockId: existing.id, version: 1 };
  assert.equal((await request(student, draftPath)).status, 403);
  assert.equal((await request(admin, draftPath)).status, 404);
  assert.deepEqual((await readBlocks()).blocks, [existing]);
  assert.equal((await request(tutor, draftPath + '/attach', 'POST', { ...attachment, confirm: false })).status, 400);
  assert.equal((await request(tutor, draftPath + '/attach', 'POST', { ...attachment, version: 0 })).status, 409);
  const written = await (await request(tutor, draftPath + '/attach', 'POST', attachment)).json();
  assert.equal(written.blocks[0].type, 'walkthrough');
  assert.equal(written.version, 2);
  assert.deepEqual(await readBlocks(), written);
  assert.deepEqual((await (await request(tutor, draftPath + '/attach', 'POST', attachment)).json()), written);
  const restored = await (await request(tutor, draftPath + '/restore', 'POST', attachment)).json();
  assert.deepEqual(restored, { blocks: [existing], version: 3 });
  assert.equal((await request(tutor, draftPath + '/attach', 'POST', attachment)).status, 409);

  const disposable = await (await request(tutor, '/studio/visuals', 'POST', scope)).json();
  assert.equal((await request(tutor, `/studio/visuals/${disposable.id}/discard`, 'POST', { confirm: true })).status, 204);
  assert.equal((await request(tutor, `/studio/visuals/${disposable.id}/attach`, 'POST', attachment)).status, 404);
  const generated = await request(tutor, '/studio/generate', 'POST', { ...scope, mode: 'improve', materials: ['lesson'] });
  assert.equal(generated.status, 200);
  assert.equal((await generated.json()).result.modules[0].lesson, 'Open Finder.');
  assert.equal((await request(tutor, '/studio/brief', 'POST', { ...scope, prompt: 'Find a different topic.' })).status, 429);
  assert.equal(calls.length, 4);
  const { drafts } = await (await request(tutor, '/studio/history')).json();
  assert.deepEqual(drafts.map(({ kind }) => kind), ['studio', 'visual']);
  const { rows } = await db.query("SELECT action FROM academy.audit_events WHERE action LIKE 'ai.visual.%' ORDER BY action");
  assert.deepEqual(rows.map(({ action }) => action), ['ai.visual.attached', 'ai.visual.discarded', 'ai.visual.restored']);
});
