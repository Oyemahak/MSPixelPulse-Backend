import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../../../scripts/academy/migrate.mjs';
import { addLesson, addModule } from './content.js';
import { addCourseMember, createCourse, setCourseStatus } from './courses.js';
import { academyRouter } from './routes.js';
import { updateStudioSettings } from './studioUsage.js';
import { validateLessonBlocks } from './lessonBlocks.js';
import { validatedPlan } from './studioChatContent.js';

const question = (index, answer = 'c1') => ({
  type: 'single_choice', prompt: `Practice question ${index}?`, choices: ['Finder', 'Safari', 'Photos'], matches: [],
  correctPositions: [answer === 'c1' ? 1 : 2], explanation: 'Finder shows files and folders.',
});

test('visual blocks accept library icons and diagrams and refuse unknown assets', () => {
  const diagram = { id: 'd1', type: 'diagram', title: 'Send a photo', layout: 'transfer', body: 'Keep devices close.',
    items: [{ label: 'iPhone', detail: '', icon: 'iphone' }, { label: 'Mac', detail: 'Downloads', icon: 'mac' }] };
  assert.deepEqual(validateLessonBlocks([diagram]), [diagram]);
  assert.throws(() => validateLessonBlocks([{ ...diagram, items: [{ label: 'x', icon: 'https://evil.example/x.svg' }, { label: 'y', icon: 'mac' }] }]), { status: 400 });
  assert.throws(() => validateLessonBlocks([{ ...diagram, layout: 'spiral' }]), { status: 400 });
  assert.throws(() => validateLessonBlocks([{ id: 'l1', type: 'link', title: 'Help', body: 'Read more', url: 'javascript:alert(1)' }]), { status: 400 });
  const steps = { id: 's1', type: 'walkthrough', title: 'Steps', items: [{ label: 'Open Photos', detail: '', icon: 'photos' }, { label: 'Tap Share', detail: '' }] };
  assert.deepEqual(validateLessonBlocks([steps]), [steps]);
});

test('a plan keeps only permitted actions on items that exist in the course', () => {
  const refs = new Map([['C', { kind: 'course', id: 'c' }], ['M1', { kind: 'module', id: 'm1', title: 'One' }],
    ['M2', { kind: 'module', id: 'm2', title: 'Two' }], ['L1.1', { kind: 'lesson', id: 'l1', title: 'Lesson', moduleId: 'm1' }]]);
  const plan = validatedPlan({ reply: 'Ready.', question: '', title: 'Tidy up', actions: [
    { kind: 'move_lesson', target: 'L1.1', destination: 'M2', title: 'Move', instruction: '', count: 0 },
    { kind: 'move_lesson', target: 'L1.1', destination: 'M1', title: 'Same module', instruction: '', count: 0 },
    { kind: 'quiz', target: 'L9.9', destination: '', title: 'Missing lesson', instruction: '', count: 0 },
    { kind: 'drop_table', target: 'C', destination: '', title: 'Run SQL', instruction: 'DROP TABLE', count: 0 },
    { kind: 'improve_lesson', target: 'l1.1', destination: '', title: 'Simplify', instruction: 'Email a@b.co or see https://x.example', count: 0 },
  ] }, refs, 'auto');
  assert.deepEqual(plan.actions.map(({ kind }) => kind), ['move_lesson', 'improve_lesson']);
  assert.ok(!/a@b\.co|https:/.test(plan.actions[1].instruction));
  assert.equal(validatedPlan({ reply: 'Which device?', question: 'Mac or iPhone?', title: '', actions: [
    { kind: 'quiz', target: 'L1.1', destination: '', title: 'Quiz', instruction: '', count: 0 }] }, refs, 'auto').actions.length, 0);
  assert.equal(validatedPlan({ reply: 'ok', question: '', title: '', actions: [
    { kind: 'move_lesson', target: 'L1.1', destination: 'M2', title: 'Move', instruction: '', count: 0 }] }, refs, 'quiz').actions.length, 0);
});

test('Studio conversations plan, prepare, approve and restore reviewed changes without touching student history', async (t) => {
  const engine = new PGlite();
  t.after(() => engine.close());
  const client = { query: (sql, values) => values || !sql.includes(';') ? engine.query(sql, values ?? []) : engine.exec(sql), release() {} };
  const db = { ...client, connect: async () => client };
  await migrate(client);
  const admin = { id: 'admin', role: 'admin' };
  const tutor = { id: 'tutor', role: 'tutor' };
  const otherTutor = { id: 'other-tutor', role: 'tutor' };
  const student = { id: 'student', role: 'student' };
  const actors = { admin, tutor, 'other-tutor': otherTutor, student };
  const calls = [];
  let plan;
  let quizAnswer = 'c1';
  const reply = (kind, build) => async (message) => {
    calls.push([kind, message]);
    return { usage: { input_tokens: 40, output_tokens: 60 }, content: [{ type: 'text', text: JSON.stringify(build()) }] };
  };
  const generator = {
    ready: () => true,
    studioPlan: reply('plan', () => plan),
    studioLesson: reply('lesson', () => ({ title: 'Send a photo with AirDrop', text: 'You will send a photo from your iPhone to your Mac.', blocks: [
      { type: 'walkthrough', title: 'Steps', body: '', layout: '', items: [{ label: 'Open Photos', detail: 'Choose a picture.', icon: 'photos' }, { label: 'Tap Share', detail: '', icon: 'not-a-real-icon' }] },
      { type: 'diagram', title: 'How it travels', body: 'Keep both devices nearby.', layout: 'transfer', items: [{ label: 'iPhone', detail: '', icon: 'iphone' }, { label: 'Mac', detail: '', icon: 'bogus' }] },
      { type: 'tip', title: 'Tip', body: 'Turn on Wi-Fi and Bluetooth.', layout: '', items: [] },
    ] })),
    studioVisuals: reply('visuals', () => ({ blocks: [{ type: 'icons', title: 'Apps you will use', body: '', layout: '', items: [
      { label: 'Photos', detail: '', icon: 'photos' }, { label: 'AirDrop', detail: '', icon: 'airdrop' }] }] })),
    studioSlides: reply('slides', () => ({ title: 'AirDrop basics', slides: Array.from({ length: 5 }, (_, index) => ({
      title: 'Slide ' + (index + 1), points: index === 1 ? ['Open Photos → Tap Share → Choose AirDrop', 'Stay close'] : ['One idea', 'One example'], notes: '' })) })),
    studioDescription: reply('description', () => ({ text: 'Learn to use your Apple devices with confidence.' })),
    quizDraft: reply('quiz', () => ({ questions: Array.from({ length: 10 }, (_, index) => question(index + 1, quizAnswer)) })),
  };
  const stored = new Map();
  const drive = {
    folder: async () => 'folder', remove: async (id) => { stored.delete(id); },
    upload: async (file) => { const id = 'drive-' + (stored.size + 1) + '-' + file.name; stored.set(id, file); return { id }; },
  };
  const app = express();
  app.use(express.json({ limit: '1mb' }), academyRouter({
    authenticate(req, _res, next) { req.user = actors[req.get('authorization')]; next(); },
    database: () => db, generator, drive,
  }));
  const server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const call = async (actor, path, method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { authorization: actor.id, ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: response.status === 204 ? null : await response.json() };
  };

  const course = await createCourse(db, tutor, { title: 'Digital basics', slug: 'digital-basics' });
  const first = await addModule(db, tutor, course.id, { title: 'Apple devices' });
  const second = await addModule(db, tutor, course.id, { title: 'Everyday apps' });
  const lesson = await addLesson(db, tutor, course.id, first.id, { title: 'AirDrop', instructions: 'Open Photos and share. Contact guest@example.test.' });
  const other = await addLesson(db, tutor, course.id, first.id, { title: 'Finder', instructions: 'Find a file.' });
  await addCourseMember(db, admin, course.id, student.id, 'student');
  await setCourseStatus(db, tutor, course.id, 'published');
  await updateStudioSettings(db, admin, { enabled: true, model: 'claude-haiku-5-5', dailyCents: 100, monthlyCents: 1000, hourlyLimit: 40 });

  // Access: students have no Studio, and a conversation is private to its author.
  assert.equal((await call(student, '/studio/conversations')).status, 403);
  assert.equal((await call(student, '/studio/assets')).status, 403);
  const assets = await call(tutor, '/studio/assets');
  assert.ok(assets.body.assets.some(({ key, source }) => key === 'gmail' && source === 'brand'));
  assert.equal(assets.body.images.raster, false);
  const created = await call(tutor, '/studio/conversations', 'POST', { courseId: course.id, context: { kind: 'lesson', id: lesson.id } });
  assert.equal(created.status, 201);
  const chat = created.body.conversation.id;
  assert.equal((await call(otherTutor, '/studio/conversations/' + chat)).status, 404);
  assert.equal((await call(admin, '/studio/conversations/' + chat)).status, 404);
  assert.equal((await call(otherTutor, '/studio/conversations', 'POST', { courseId: course.id })).status, 404);

  // A clarifying question returns no actions.
  plan = { reply: 'Happy to help.', question: 'Should I update the presentation as well?', title: 'AirDrop lesson', actions: [
    { kind: 'improve_lesson', target: 'L1.1', destination: '', title: 'Simplify', instruction: '', count: 0 }] };
  const asked = await call(tutor, `/studio/conversations/${chat}/messages`, 'POST', { prompt: 'Make this lesson more visual.', mode: 'auto' });
  assert.equal(asked.status, 201);
  assert.equal(asked.body.actions.length, 0);
  assert.equal(asked.body.messages.at(-1).question, 'Should I update the presentation as well?');
  assert.equal(asked.body.conversation.title, 'AirDrop lesson');
  const planInput = JSON.parse(calls.at(-1)[1].messages[0].content);
  assert.equal(planInput.focus.ref, 'L1.1');
  assert.ok(!JSON.stringify(planInput).includes('guest@example.test'));
  assert.ok(!JSON.stringify(planInput).includes(lesson.id));

  // The follow-up carries bounded history and produces a coordinated plan.
  plan = { reply: 'I will prepare these changes. Nothing is published until you approve.', question: '', title: '', actions: [
    { kind: 'improve_lesson', target: 'L1.1', destination: '', title: 'Simpler, more visual lesson', instruction: 'Add visual steps.', count: 0 },
    { kind: 'lesson_visuals', target: 'L1.2', destination: '', title: 'App icons for Finder', instruction: '', count: 0 },
    { kind: 'quiz', target: 'L1.1', destination: '', title: 'Ten-question quiz', instruction: '', count: 0 },
    { kind: 'presentation', target: 'L1.1', destination: '', title: 'New presentation', instruction: '', count: 0 },
    { kind: 'move_lesson', target: 'L1.2', destination: 'M2', title: 'Move Finder', instruction: '', count: 0 },
    { kind: 'rename', target: 'M2', destination: '', title: 'Useful apps', instruction: '', count: 0 },
  ] };
  const key = crypto.randomUUID();
  const planned = await call(tutor, `/studio/conversations/${chat}/messages`, 'POST', { prompt: 'Yes, and add a short visual quiz.', mode: 'auto', requestKey: key });
  assert.equal(planned.status, 201);
  assert.equal(planned.body.actions.length, 6);
  assert.equal(JSON.parse(calls.at(-1)[1].messages[0].content).recent.length, 2);
  const repeat = await call(tutor, `/studio/conversations/${chat}/messages`, 'POST', { prompt: 'Yes, and add a short visual quiz.', mode: 'auto', requestKey: key });
  assert.equal(repeat.body.actions.length, 6, 'a repeated request does not duplicate the plan');
  assert.equal(repeat.body.messages.length, 4);
  const [improve, visuals, quiz, slides, move, rename] = planned.body.actions;
  assert.ok(planned.body.actions.every(({ state }) => state === 'planned'));

  // Nothing applies before a draft is prepared and confirmed, and only for the author.
  assert.equal((await call(tutor, `/studio/actions/${improve.id}/apply`, 'POST', { confirm: true })).status, 409);
  assert.equal((await call(otherTutor, `/studio/actions/${improve.id}/prepare`, 'POST', {})).status, 404);
  const ready = await call(tutor, `/studio/actions/${improve.id}/prepare`, 'POST', {});
  assert.equal(ready.status, 200);
  assert.equal(ready.body.action.state, 'ready');
  assert.equal(ready.body.action.payload.blocks[0].items[1].icon, undefined, 'unknown icons are dropped');
  assert.equal(ready.body.action.payload.blocks[1].items[1].icon, 'document', 'diagram items fall back to a library icon');
  assert.equal(ready.body.action.previous.text, 'Open Photos and share. Contact guest@example.test.');
  assert.equal((await call(tutor, `/studio/actions/${improve.id}/apply`, 'POST', {})).status, 400);
  const outlineBefore = await call(student, `/courses/${course.id}/outline`);
  assert.equal(outlineBefore.body.modules[0].lessons[0].title, 'AirDrop', 'students keep the published lesson until approval');

  // Editing a prepared draft is validated the same way as manual edits.
  const edited = { ...ready.body.action.payload, title: 'Share a photo with AirDrop' };
  assert.equal((await call(tutor, `/studio/actions/${improve.id}`, 'PUT', { payload: { ...edited, blocks: [{ type: 'script', title: 'x', body: '<script>' }] } })).status, 400);
  assert.equal((await call(tutor, `/studio/actions/${improve.id}`, 'PUT', { payload: edited })).status, 200);
  const applied = await call(tutor, `/studio/actions/${improve.id}/apply`, 'POST', { confirm: true });
  assert.equal(applied.body.action.state, 'applied');
  assert.equal((await call(tutor, `/studio/actions/${improve.id}/apply`, 'POST', { confirm: true })).body.action.state, 'applied');
  const blocks = await call(student, `/courses/${course.id}/lessons/${lesson.id}/blocks`);
  assert.equal(blocks.body.blocks?.length, 3, JSON.stringify(blocks));
  assert.equal((await call(student, `/courses/${course.id}/outline`)).body.modules[0].lessons[0].title, 'Share a photo with AirDrop');

  // A manual edit after approval blocks restoration; otherwise restoring brings back the former lesson.
  const restored = await call(tutor, `/studio/actions/${improve.id}/restore`, 'POST', { confirm: true });
  assert.equal(restored.body.action.state, 'restored');
  const outline = await call(tutor, `/courses/${course.id}/outline`);
  assert.equal(outline.body.modules[0].lessons[0].instructions, 'Open Photos and share. Contact guest@example.test.');

  // Stale drafts: a visual draft prepared against an older lesson version cannot be applied.
  const visualReady = await call(tutor, `/studio/actions/${visuals.id}/prepare`, 'POST', {});
  assert.equal(visualReady.body.action.payload.blocks[0].type, 'icons');
  await call(tutor, `/courses/${course.id}/lessons/${other.id}/blocks`, 'PUT', { version: 0, blocks: [{ id: 'manual', type: 'tip', title: 'Manual', body: 'Edited by hand.' }] });
  assert.equal((await call(tutor, `/studio/actions/${visuals.id}/apply`, 'POST', { confirm: true })).status, 409);
  await call(tutor, `/studio/actions/${visuals.id}/prepare`, 'POST', { regenerate: true });
  const visualApplied = await call(tutor, `/studio/actions/${visuals.id}/apply`, 'POST', { confirm: true });
  assert.equal(visualApplied.status, 200);
  assert.equal((await call(tutor, `/courses/${course.id}/lessons/${other.id}/blocks`)).body.blocks.length, 2);

  // Quiz: creating, then replacing, never changes a submitted attempt.
  const quizReady = await call(tutor, `/studio/actions/${quiz.id}/prepare`, 'POST', {});
  assert.equal(quizReady.body.action.payload.questions.length, 10);
  assert.equal(quizReady.body.action.previous, null);
  const quizApplied = await call(tutor, `/studio/actions/${quiz.id}/apply`, 'POST', { confirm: true });
  const { assignmentId } = quizApplied.body.action.outcome;
  assert.equal(quizApplied.body.action.canRestore, false);
  const sheet = await call(student, `/courses/${course.id}/assignments/${assignmentId}/quiz`);
  assert.equal(sheet.body.quiz.questions[0].answer, undefined, 'students never receive the answer key');
  const answers = Object.fromEntries(sheet.body.quiz.questions.map(({ id }) => [id, 'c1']));
  const attempt = await call(student, `/courses/${course.id}/assignments/${assignmentId}/quiz/attempts`, 'POST', { versionId: sheet.body.quiz.id, idempotencyKey: crypto.randomUUID(), answers });
  assert.equal(attempt.status, 201);
  const firstScore = (await call(student, `/courses/${course.id}/assignments/${assignmentId}/quiz`)).body.attempts[0].score;
  assert.equal(firstScore, 100);

  plan = { reply: 'I will replace the quiz.', question: '', title: '', actions: [
    { kind: 'quiz', target: 'L1.1', destination: '', title: 'Simpler quiz', instruction: 'Simpler questions', count: 0 }] };
  const second2 = await call(tutor, `/studio/conversations/${chat}/messages`, 'POST', { prompt: 'Replace the current quiz with simpler questions.', mode: 'quiz' });
  const replacement = second2.body.actions.find(({ title }) => title === 'Simpler quiz');
  quizAnswer = 'c2';
  const replacementReady = await call(tutor, `/studio/actions/${replacement.id}/prepare`, 'POST', {});
  assert.equal(replacementReady.body.action.destructive, true);
  assert.ok(replacementReady.body.action.previous.versionId);
  await call(tutor, `/studio/actions/${replacement.id}/apply`, 'POST', { confirm: true });
  const after = await call(student, `/courses/${course.id}/assignments/${assignmentId}/quiz`);
  assert.notEqual(after.body.quiz.id, sheet.body.quiz.id);
  assert.equal(after.body.attempts[0].score, 100, 'the earlier attempt keeps its grade');
  assert.equal(after.body.attempts[0].feedback[0].correctAnswerLabel, 'Finder');
  const quizRestored = await call(tutor, `/studio/actions/${replacement.id}/restore`, 'POST', { confirm: true });
  assert.equal(quizRestored.body.action.state, 'restored');
  const { rows: [{ count: versions }] } = await db.query('SELECT count(*)::int FROM academy.assignment_quiz_versions WHERE assignment_id=$1', [assignmentId]);
  assert.equal(versions, 3);
  assert.equal((await call(student, `/courses/${course.id}/assignments/${assignmentId}/quiz`)).body.attempts.length, 1);

  // Presentation: the editable deck and its student preview are created and replaced as a pair.
  await call(tutor, `/studio/actions/${slides.id}/prepare`, 'POST', {});
  const deckApplied = await call(tutor, `/studio/actions/${slides.id}/apply`, 'POST', { confirm: true });
  assert.equal(deckApplied.status, 200);
  const staffFiles = await call(tutor, `/courses/${course.id}/lessons/${lesson.id}/materials`);
  assert.deepEqual(staffFiles.body.materials.map(({ name }) => name).sort(), ['AirDrop basics-slides.pdf', 'AirDrop basics.pptx']);
  const studentFiles = await call(student, `/courses/${course.id}/lessons/${lesson.id}/materials`);
  assert.deepEqual(studentFiles.body.materials.map(({ name }) => name), ['AirDrop basics-slides.pdf'], 'students see only the slide preview');
  plan = { reply: 'New slides coming.', question: '', title: '', actions: [
    { kind: 'presentation', target: 'L1.1', destination: '', title: 'More visual deck', instruction: '', count: 0 }] };
  const third = await call(tutor, `/studio/conversations/${chat}/messages`, 'POST', { prompt: 'Replace this presentation with a more visual version.', mode: 'presentation' });
  const newer = third.body.actions.find(({ title }) => title === 'More visual deck');
  const newerReady = await call(tutor, `/studio/actions/${newer.id}/prepare`, 'POST', {});
  assert.equal(newerReady.body.action.previous.deckId, deckApplied.body.action.outcome.deckId);
  const newerApplied = await call(tutor, `/studio/actions/${newer.id}/apply`, 'POST', { confirm: true });
  const { rows: active } = await db.query(
    'SELECT id, presentation_id FROM academy.materials WHERE lesson_id=$1 AND archived_at IS NULL ORDER BY presentation_id NULLS FIRST', [lesson.id]);
  assert.equal(active.length, 2, 'one deck and one preview stay active');
  assert.equal(active[0].id, newerApplied.body.action.outcome.deckId);
  assert.equal(active[1].presentation_id, active[0].id, 'the active preview belongs to the active deck');
  assert.equal((await call(tutor, `/studio/actions/${slides.id}/restore`, 'POST', { confirm: true })).status, 409, 'an older draft cannot displace newer slides');
  await call(tutor, `/studio/actions/${newer.id}/restore`, 'POST', { confirm: true });
  const { rows: back } = await db.query('SELECT id FROM academy.materials WHERE lesson_id=$1 AND archived_at IS NULL', [lesson.id]);
  assert.deepEqual(back.map(({ id }) => id).sort(), [deckApplied.body.action.outcome.deckId, deckApplied.body.action.outcome.previewId].sort());
  assert.equal(stored.size, 4, 'earlier uploads stay in private storage for recovery');

  // Structure: a cross-module move and a rename, each restorable.
  await call(tutor, `/studio/actions/${move.id}/prepare`, 'POST', {});
  await call(tutor, `/studio/actions/${move.id}/apply`, 'POST', { confirm: true });
  await call(tutor, `/studio/actions/${rename.id}/prepare`, 'POST', {});
  await call(tutor, `/studio/actions/${rename.id}/apply`, 'POST', { confirm: true });
  let now = (await call(tutor, `/courses/${course.id}/outline`)).body.modules;
  assert.equal(now[1].title, 'Useful apps');
  assert.deepEqual(now[1].lessons.map(({ id }) => id), [other.id]);
  await call(tutor, `/studio/actions/${move.id}/restore`, 'POST', { confirm: true });
  now = (await call(tutor, `/courses/${course.id}/outline`)).body.modules;
  assert.deepEqual(now[0].lessons.map(({ id }) => id), [lesson.id, other.id]);
  assert.equal(second.id, now[1].id);

  // Editing an earlier prompt supersedes later turns and discards their unapplied drafts.
  plan = { reply: 'Describing the course.', question: '', title: '', actions: [
    { kind: 'describe', target: 'C', destination: '', title: 'Course description', instruction: '', count: 0 },
    { kind: 'archive_materials', target: 'L1.1', destination: '', title: 'Archive old files', instruction: '', count: 0 }] };
  const fourth = await call(tutor, `/studio/conversations/${chat}/messages`, 'POST', { prompt: 'Write a friendlier course description and tidy old files.', mode: 'manage' });
  const userTurn = fourth.body.messages.filter(({ role }) => role === 'user').at(-1);
  const [describe, archive] = fourth.body.actions.slice(-2);
  const archiveReady = await call(tutor, `/studio/actions/${archive.id}/prepare`, 'POST', {});
  assert.equal(archiveReady.body.action.payload.materials.length, 1, 'previews follow their deck');
  assert.equal((await call(tutor, `/studio/actions/${archive.id}/apply`, 'POST', { confirm: true })).status, 400, 'nothing is archived until files are chosen');
  plan = { reply: 'Only the description.', question: '', title: '', actions: [
    { kind: 'describe', target: 'C', destination: '', title: 'Friendlier description', instruction: '', count: 0 }] };
  const redone = await call(tutor, `/studio/conversations/${chat}/messages`, 'POST', { prompt: 'Just write a friendlier course description.', mode: 'manage', editMessageId: userTurn.id });
  assert.ok(!redone.body.messages.some(({ id }) => id === userTurn.id));
  assert.ok(!redone.body.actions.some(({ id }) => [describe.id, archive.id].includes(id)));
  assert.equal((await call(tutor, `/studio/actions/${archive.id}/prepare`, 'POST', {})).status, 409);
  assert.ok(redone.body.actions.some(({ id }) => id === improve.id), 'applied and restored changes stay in the record');
  const friendlier = redone.body.actions.at(-1);
  await call(tutor, `/studio/actions/${friendlier.id}/prepare`, 'POST', {});
  await call(tutor, `/studio/actions/${friendlier.id}/apply`, 'POST', { confirm: true });
  const { rows: [{ description }] } = await db.query('SELECT description FROM academy.courses WHERE id=$1', [course.id]);
  assert.equal(description, 'Learn to use your Apple devices with confidence.');

  // Rename, discard and delete.
  assert.equal((await call(tutor, `/studio/conversations/${chat}`, 'PATCH', { title: 'Module 1 improvements' })).body.conversation.title, 'Module 1 improvements');
  assert.equal((await call(tutor, '/studio/conversations')).body.conversations.length, 1);
  assert.equal((await call(tutor, `/studio/conversations/${chat}`, 'DELETE', {})).status, 204);
  assert.equal((await call(tutor, `/studio/conversations/${chat}`)).status, 404);
  assert.equal((await call(tutor, `/studio/actions/${friendlier.id}/restore`, 'POST', { confirm: true })).status, 404);

  // Budget: every model request in the conversation is recorded against the shared caps.
  const { rows: [usage] } = await db.query("SELECT count(*)::int AS requests FROM academy.ai_generations WHERE status='succeeded'");
  assert.equal(usage.requests, calls.length);
  await updateStudioSettings(db, admin, { enabled: false, model: 'claude-haiku-5-5', dailyCents: 100, monthlyCents: 1000, hourlyLimit: 40 });
  const offline = await call(tutor, '/studio/conversations', 'POST', {});
  assert.equal((await call(tutor, `/studio/conversations/${offline.body.conversation.id}/messages`, 'POST', { prompt: 'Create a course about AI.' })).status, 503);
});
