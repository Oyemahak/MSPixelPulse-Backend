import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../../../scripts/academy/migrate.mjs';
import { addLesson, addModule } from './content.js';
import { addCourseMember, createCourse, setCourseStatus, updateCourse } from './courses.js';
import { createAssignment } from './assignments.js';
import { academyRouter } from './routes.js';
import { guidedDeckPair } from './guidedDeck.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('a guided course gives students one slide preview, hides drafts, remembers the slide and collects optional feedback', async (t) => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'academy-guided-fixture-signing-key';
  t.after(() => { if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });
  const engine = new PGlite();
  t.after(() => engine.close());
  const client = { query: (sql, values) => values || !sql.includes(';') ? engine.query(sql, values ?? []) : engine.exec(sql), release() {} };
  const db = { ...client, connect: async () => client };
  await migrate(client);
  const tutor = { id: 'tutor', role: 'tutor' }, student = { id: 'student', role: 'student' }, admin = { id: 'admin', role: 'admin' };
  const actors = { tutor, student, admin };
  const app = express();
  app.use(express.json(), academyRouter({
    authenticate(req, _res, next) { req.user = actors[req.get('authorization')]; next(); }, database: () => db,
    users: { findById: async (id) => ({ id, name: id === 'student' ? 'Sam Sample' : 'Staff' }) },
    drive: { download: async () => Readable.from([Buffer.from('%PDF-1.4 fixture')]),
      downloadRange: async (id, start, end) => { ranges.push([id, start, end]); return Readable.from([Buffer.alloc(end - start + 1, 7)]); } },
  }));
  const ranges = [];
  const server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const call = async (actor, path, method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { authorization: actor.id, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let data = null; try { data = JSON.parse(text); } catch { /* file responses */ }
    return { status: response.status, body: data };
  };

  const course = await createCourse(db, tutor, { title: 'Guided course', slug: 'guided-course' });
  const details = { title: 'Guided course', slug: 'guided-course', visibility: 'private', progressionMode: 'assignment', quizFeedback: 'completion' };
  await assert.rejects(updateCourse(db, tutor, course.id, { ...details, learningMode: 'simple' }), { status: 400 });
  assert.equal((await updateCourse(db, tutor, course.id, { ...details, learningMode: 'guided' })).learningMode, 'guided');
  const module = await addModule(db, tutor, course.id, { title: 'Day 1' });
  const later = await addModule(db, tutor, course.id, { title: 'Prepared topic' });
  const first = await addLesson(db, tutor, course.id, module.id, { title: 'Day 1', instructions: 'Finder.' });
  const draft = await addLesson(db, tutor, course.id, later.id, { title: 'Day 2', instructions: 'Not taught yet.' });
  // New lessons in a guided course start as drafts until the tutor releases them.
  assert.equal(first.released, false);
  const base = `/courses/${course.id}`;
  assert.equal((await call(student, `${base}/lessons/${first.id}/release`, 'PUT', { released: true })).status, 403);
  assert.equal((await call(tutor, `${base}/lessons/${first.id}/release`, 'PUT', {})).status, 400);
  assert.equal((await call(tutor, `${base}/lessons/${first.id}/release`, 'PUT', { released: true })).body.lesson.released, true);

  const questions = [17, 17, 17, 17, 16, 16].map((points, index) => ({
    id: 'q' + (index + 1), type: 'image_choice', prompt: `Question ${index + 1}?`, points,
    options: [{ id: 'a', label: 'Finder', icon: 'finder' }, { id: 'b', label: 'Photos', icon: 'photos' }], answer: 'a', explanation: 'Finder shows your files.',
  }));
  const quiz = await createAssignment(db, tutor, course.id, { title: 'Day 1 check', instructions: 'A short check.', lessonId: first.id, quiz: { questions } });
  await createAssignment(db, tutor, course.id, { title: 'Written practice', instructions: 'Write.', lessonId: first.id, maxMarks: 20 });
  const draftQuiz = await createAssignment(db, tutor, course.id, { title: 'Day 2 check', instructions: 'Later.', lessonId: draft.id, quiz: { questions } });
  const file = async (lessonId, name, mimeType, presentationId = null) => {
    const id = randomUUID();
    await db.query(`INSERT INTO academy.materials(id,lesson_id,drive_file_id,name,mime_type,size_bytes,uploaded_by,presentation_id)
      VALUES ($1,$2,$3,$4,$5,10,'tutor',$6)`, [id, lessonId, 'drive-' + id, name, mimeType, presentationId]);
    return id;
  };
  const pptx = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  const deck = await file(first.id, 'Day 1.pptx', pptx);
  const preview = await file(first.id, 'Day 1-slides.pdf', 'application/pdf', deck);
  const notes = await file(first.id, 'Day 1 — Visual Revision Notes.pdf', 'application/pdf');
  const source = await file(first.id, 'Day 1 — NotebookLM source and video instructions.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  await addCourseMember(db, admin, course.id, student.id, 'student');
  await setCourseStatus(db, tutor, course.id, 'published');

  // The student sees one lesson, one slide preview and one quiz. Staff still see everything.
  // The tutor may write the line a student sees on finishing; the student learns only that more is coming.
  assert.equal((await call(tutor, `${base}/lessons/${first.id}`, 'PUT', { title: 'Day 1', instructions: 'Finder.', completionMessage: 'x'.repeat(201) })).status, 400);
  assert.equal((await call(tutor, `${base}/lessons/${first.id}`, 'PUT', { title: 'Day 1', instructions: 'Finder.', completionMessage: 'You finished your first lesson.' })).body.completionMessage, 'You finished your first lesson.');
  assert.equal((await call(tutor, `${base}/lessons/${first.id}`, 'PUT', { title: 'Day 1', instructions: 'Finder.' })).body.completionMessage, 'You finished your first lesson.');
  const studentOutline = (await call(student, `${base}/outline`)).body;
  assert.equal(studentOutline.upcoming, true);
  const outline = studentOutline.modules;
  assert.deepEqual(outline.map(({ title }) => title), ['Day 1']);
  assert.equal(outline[0].lessons[0].completionMessage, 'You finished your first lesson.');
  assert.deepEqual(outline[0].lessons[0].homework.map(({ id }) => id), [quiz.id]);
  assert.equal((await call(tutor, `${base}/outline`)).body.modules[1].lessons[0].released, false);
  const materials = `${base}/lessons/${first.id}/materials`;
  assert.deepEqual((await call(student, materials)).body.materials.map(({ id }) => id), [preview]);
  assert.equal((await call(tutor, materials)).body.materials.length, 4);
  assert.equal((await call(student, `${materials}/${preview}/preview`)).status, 200);
  for (const [id, mode] of [[preview, 'download'], [deck, 'download'], [deck, 'preview'], [notes, 'preview'], [notes, 'download'], [source, 'download']]) {
    assert.equal((await call(student, `${materials}/${id}/${mode}`)).status, 404, `${mode} must be refused`);
  }
  assert.equal((await call(tutor, `${materials}/${deck}/download`)).status, 200);
  assert.deepEqual((await call(student, `${base}/assignments`)).body.assignments.map(({ id }) => id), [quiz.id]);

  // The lesson's revision video, captions and poster reach the student; the video only through a private stream link.
  const video = await file(first.id, 'Day 1-video.mp4', 'video/mp4'), tall = await file(first.id, 'Day 1-video-tall.mp4', 'video/mp4');
  const captions = await file(first.id, 'Day 1-captions.vtt', 'text/vtt'), poster = await file(first.id, 'Day 1-poster.jpg', 'image/jpeg');
  const chapters = await file(first.id, 'Day 1-chapters.vtt', 'text/vtt');
  const clip = await file(first.id, 'Class recording.mp4', 'video/mp4');
  await db.query('UPDATE academy.materials SET size_bytes=5000000 WHERE id=$1', [video]);
  const roles = Object.fromEntries((await call(student, materials)).body.materials.map(({ id, role, presentation }) => [role ?? (presentation ? 'slides' : 'other'), id]));
  assert.deepEqual(roles, { slides: preview, video, 'video-tall': tall, captions, chapters, poster });
  assert.equal((await call(student, `${materials}/${captions}/preview`)).status, 200);
  assert.equal((await call(student, `${materials}/${chapters}/preview`)).status, 200);
  assert.equal((await call(student, `${materials}/${poster}/preview`)).status, 200);
  for (const [id, mode] of [[video, 'download'], [video, 'preview'], [captions, 'download'], [chapters, 'download'], [clip, 'preview']]) {
    assert.equal((await call(student, `${materials}/${id}/${mode}`)).status, 404, `${mode} must be refused`);
  }
  for (const id of [deck, notes, clip, captions, chapters]) assert.equal((await call(student, `${materials}/${id}/stream`, 'POST', {})).status, 404);
  assert.equal((await call(tutor, `${materials}/${clip}/stream`, 'POST', {})).status, 200);
  const link = (await call(student, `${materials}/${video}/stream`, 'POST', {})).body;
  assert.match(link.path, /^\/academy\/media\/[\w.-]+$/);
  const media = (range) => fetch(`http://127.0.0.1:${server.address().port}${link.path.replace('/academy', '')}`, { headers: range ? { range } : {} });
  const piece = await media('bytes=0-');
  assert.equal(piece.status, 206);
  assert.equal(piece.headers.get('content-range'), 'bytes 0-2097151/5000000');
  assert.equal(piece.headers.get('content-type'), 'video/mp4');
  assert.equal((await piece.arrayBuffer()).byteLength, 2097152);
  const last = await media('bytes=4999000-');
  assert.equal(last.headers.get('content-range'), 'bytes 4999000-4999999/5000000');
  assert.equal((await last.arrayBuffer()).byteLength, 1000);
  assert.equal((await media('bytes=-500')).headers.get('content-range'), 'bytes 4999500-4999999/5000000');
  assert.equal((await media('bytes=5000000-')).status, 416);
  assert.deepEqual(ranges.at(-1), ['drive-' + video, 4999500, 4999999]);
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/media/not-a-grant`)).status, 404);
  // The link stops working when the lesson is held back or the file is archived.
  await call(tutor, `${base}/lessons/${first.id}/release`, 'PUT', { released: false });
  assert.equal((await media('bytes=0-')).status, 404);
  await call(tutor, `${base}/lessons/${first.id}/release`, 'PUT', { released: true });
  assert.equal((await media('bytes=0-99')).status, 206);
  await db.query('UPDATE academy.materials SET archived_at=now() WHERE id=ANY($1)', [[video, tall, captions, chapters, poster, clip]]);
  assert.equal((await media('bytes=0-99')).status, 404);
  assert.equal((await call(tutor, `${base}/lessons/${first.id}/media-plan`)).status, 404);
  assert.equal((await call(student, `${base}/lessons/${first.id}/media-plan`)).status, 403);

  // Draft lessons are refused on every direct route.
  for (const path of [`/lessons/${draft.id}/materials`, `/lessons/${draft.id}/blocks`, `/lessons/${draft.id}/position`, `/assignments/${draftQuiz.id}/quiz`]) {
    assert.equal((await call(student, base + path)).status, 404, path);
  }

  // The student's place in the slides is remembered.
  assert.equal((await call(student, `${base}/lessons/${first.id}/position`)).body.slide, 1);
  assert.equal((await call(student, `${base}/lessons/${first.id}/position`, 'PUT', { slide: 0 })).status, 400);
  assert.equal((await call(student, `${base}/lessons/${first.id}/position`, 'PUT', { slide: 7 })).status, 204);
  assert.equal((await call(student, `${base}/lessons/${first.id}/position`)).body.slide, 7);
  assert.equal((await call(tutor, `${base}/lessons/${first.id}/position`)).status, 403);

  // Finishing the quiz completes the lesson. With nothing else released, there is simply no next lesson yet.
  const sheet = (await call(student, `${base}/assignments/${quiz.id}/quiz`)).body.quiz;
  assert.equal(sheet.questions[0].options[0].icon, 'finder');
  const attempt = await call(student, `${base}/assignments/${quiz.id}/quiz/attempts`, 'POST', {
    versionId: sheet.id, idempotencyKey: randomUUID(), answers: Object.fromEntries(sheet.questions.map(({ id }) => [id, 'b'])) });
  assert.equal(attempt.status, 201);
  let lessons = (await call(student, `${base}/outline`)).body.modules.flatMap((item) => item.lessons);
  assert.equal(lessons.length, 1);
  assert.ok(lessons[0].completedAt);

  // Feedback is optional, private to the student and their tutors, and can be added to later.
  assert.equal((await call(student, `${base}/lessons/${first.id}/feedback`, 'PUT', {})).status, 400);
  assert.equal((await call(student, `${base}/lessons/${first.id}/feedback`, 'PUT', { feeling: 'bored' })).status, 400);
  assert.equal((await call(student, `${base}/lessons/${first.id}/feedback`, 'PUT', { feeling: 'loved' })).body.feedback.feeling, 'loved');
  const saved = await call(student, `${base}/lessons/${first.id}/feedback`, 'PUT', { nextSession: 'excited', note: 'More about photos please.' });
  assert.deepEqual(saved.body.feedback, { feeling: 'loved', nextSession: 'excited', note: 'More about photos please.', method: null });
  assert.equal((await call(student, `${base}/lessons/${first.id}/feedback`, 'PUT', { method: 'audio' })).status, 400);
  assert.equal((await call(student, `${base}/lessons/${first.id}/feedback`, 'PUT', { method: 'video' })).body.feedback.method, 'video');
  assert.equal((await call(student, `${base}/lessons/${first.id}/feedback`)).body.feedback.feeling, 'loved');
  assert.equal((await call(student, `${base}/feedback`)).status, 403);
  const summary = (await call(tutor, `${base}/feedback`)).body.feedback;
  assert.equal(summary.length, 1);
  assert.equal(summary[0].studentName, 'Sam Sample');
  assert.equal(summary[0].lessonTitle, 'Day 1');
  assert.equal(summary[0].method, 'video');

  // Releasing the next lesson opens it at once, because the earlier quiz is already complete.
  assert.equal((await call(tutor, `${base}/lessons/${draft.id}/release`, 'PUT', { released: true })).status, 200);
  const opened = (await call(student, `${base}/outline`)).body;
  assert.equal(opened.upcoming, false);
  lessons = opened.modules.flatMap((item) => item.lessons);
  assert.equal(lessons[1].locked, false);
  assert.equal((await call(student, `${base}/lessons/${draft.id}/materials`)).status, 200);

  // Library pictures are private, admin-managed PNG files.
  assert.equal((await call(tutor, '/assets/images/finder', 'PUT', { png: png.toString('base64') })).status, 403);
  assert.equal((await call(admin, '/assets/images/Not%20A%20Key', 'PUT', { png: png.toString('base64') })).status, 400);
  assert.equal((await call(admin, '/assets/images/key-shift', 'PUT', { png: png.toString('base64') })).status, 204);
  assert.equal((await call(admin, '/assets/images/finder', 'PUT', { png: Buffer.from('not a picture').toString('base64') })).status, 400);
  // A picture without a small copy is kept for building slides only.
  assert.equal((await call(admin, '/assets/images/finder', 'PUT', { png: png.toString('base64') })).status, 204);
  assert.deepEqual((await call(student, '/assets/images')).body.images, {});
  assert.equal((await call(admin, '/assets/images/finder', 'PUT', { png: png.toString('base64'), thumb: 'bm90IGEgcGljdHVyZQ==' })).status, 400);
  assert.equal((await call(admin, '/assets/images/finder', 'PUT', { png: png.toString('base64'), thumb: png.toString('base64') })).status, 204);
  assert.equal((await call(admin, '/assets/images/key-shift', 'PUT', { png: png.toString('base64'), thumb: png.toString('base64') })).status, 204);
  const library = (await call(student, '/assets/images')).body.images;
  assert.match(library.finder, /^data:image\/png;base64,/);
  assert.equal(library['key-shift'], undefined);
});

test('a guided deck plan becomes a PowerPoint and a matching preview, and unknown pictures or layouts are dropped', async () => {
  const plan = { title: 'Day 2 — Photos', slides: [
    { layout: 'cover', title: 'Welcome back!', kicker: 'Day 2', subtitle: 'Photos and AirDrop.', icons: ['photos', 'missing-icon'] },
    { layout: 'places', title: 'Three apps', items: [{ icon: 'photos', label: 'Photos', detail: 'Your pictures.' }, { icon: 'nope', label: 'Files' }] },
    { layout: 'shortcut', title: 'Take a screenshot', keys: ['Shift', 'Command', '3'], art: 'capture-full', caption: 'The whole screen.' },
    { layout: 'picture', title: 'Menu', art: 'photos-export', marks: [{ at: 'file' }, { at: 'missing' }], legend: [{ label: 'Click File' }] },
    { layout: 'hologram', title: 'Dropped' },
    { layout: 'summary', title: 'Well done', items: [{ label: 'Photos' }], note: 'Ready for a quiz?' },
  ] };
  const images = new Map(['photos', 'document', 'check', 'key-shift', 'key-command', 'apple-mark', 'wifi', 'finder', 'safari', 'mail', 'calendar', 'settings', 'folder'].map((key) => [key, png]));
  const pair = await guidedDeckPair(plan, images);
  assert.equal(pair.slideCount, 5);
  assert.equal(pair.deck.name, 'Day 2 — Photos.pptx');
  assert.equal(pair.preview.name, 'Day 2 — Photos-slides.pdf');
  assert.equal(pair.deck.buffer.subarray(0, 2).toString(), 'PK');
  assert.equal(pair.preview.buffer.subarray(0, 5).toString(), '%PDF-');
  await assert.rejects(guidedDeckPair({ title: 'Too short', slides: [plan.slides[0]] }, images), /at least three slides/);
});

test('Studio turns a teaching summary into one draft lesson with slides, preview and quiz, and a retry never duplicates it', async (t) => {
  const engine = new PGlite();
  t.after(() => engine.close());
  const client = { query: (sql, values) => values || !sql.includes(';') ? engine.query(sql, values ?? []) : engine.exec(sql), release() {} };
  const db = { ...client, connect: async () => client };
  await migrate(client);
  const tutor = { id: 'tutor', role: 'tutor' }, student = { id: 'student', role: 'student' }, admin = { id: 'admin', role: 'admin' };
  const actors = { tutor, student, admin };
  const reply = (build) => async () => ({ usage: { input_tokens: 40, output_tokens: 60 }, content: [{ type: 'text', text: JSON.stringify(build()) }] });
  const taught = 'Today we organised photos into albums, sent one with AirDrop and scanned a document.';
  const empty = { subtitle: '', kicker: '', note: '', notes: '', caption: '', art: '', keys: [], icons: [], points: [], items: [] };
  const item = (label, icon) => ({ label, detail: 'A short detail.', icon, keys: [], points: [] });
  const generator = {
    ready: () => true,
    studioPlan: reply(() => ({ reply: 'I will prepare Day 2 as a private draft.', question: '', title: 'Create Day 2', actions: [
      { kind: 'guided_lesson', target: 'C', destination: '', title: 'Day 2 — Organizing Your Photos', instruction: taught, count: 0 }] })),
    studioGuidedLesson: reply(() => ({ title: 'Day 2 — Organizing Your Photos', intro: 'Welcome back! Let us look at photos again.', slides: [
      { ...empty, layout: 'cover', title: 'Welcome back!', kicker: 'Day 2 · Photos', subtitle: 'Albums, AirDrop and scanning.', icons: ['photos', 'airdrop', 'made-up'] },
      { ...empty, layout: 'places', title: 'Three things we used', items: [item('Photos', 'photos'), item('AirDrop', 'airdrop'), item('Scanner', 'scan')] },
      { ...empty, layout: 'steps', title: 'Send a photo', items: [item('Open Photos', 'photos'), item('Tap Share', 'share'), item('Choose AirDrop', 'airdrop')] },
      { ...empty, layout: 'teleport', title: 'Dropped' },
      { ...empty, layout: 'summary', title: 'Look what you learned', items: [item('Albums', 'photos'), item('AirDrop', 'airdrop')], note: 'Ready for a few questions?' },
    ], questions: Array.from({ length: 6 }, (_, index) => ({ prompt: `Which app is number ${index + 1}?`, explanation: 'Photos keeps your pictures.', answer: index % 3,
      options: [{ label: 'Photos', icon: 'photos' }, { label: 'AirDrop', icon: 'airdrop' }, { label: 'Calendar', icon: 'nonsense' }] })) })),
  };
  const stored = new Map();
  const drive = { folder: async () => 'folder', remove: async (id) => { stored.delete(id); },
    upload: async (file) => { const id = 'drive-' + (stored.size + 1); stored.set(id, file); return { id }; } };
  const app = express();
  app.use(express.json({ limit: '1mb' }), academyRouter({
    authenticate(req, _res, next) { req.user = actors[req.get('authorization')]; next(); }, database: () => db, generator, drive }));
  const server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const call = async (actor, path, method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { authorization: actor.id, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
    return { status: response.status, body: response.status === 204 ? null : await response.json() };
  };
  const course = await createCourse(db, tutor, { title: 'Guided course', slug: 'guided-course' });
  await updateCourse(db, tutor, course.id, { title: 'Guided course', slug: 'guided-course', visibility: 'private', progressionMode: 'assignment', quizFeedback: 'completion', learningMode: 'guided' });
  await db.query("UPDATE academy.ai_settings SET enabled=true, model='claude-haiku-5-5'");
  await addCourseMember(db, admin, course.id, student.id, 'student');
  await setCourseStatus(db, tutor, course.id, 'published');

  const conversation = (await call(tutor, '/studio/conversations', 'POST', { courseId: course.id })).body.conversation;
  const planned = await call(tutor, `/studio/conversations/${conversation.id}/messages`, 'POST', { prompt: taught + ' Create Day 2.', mode: 'auto', courseId: course.id, requestKey: randomUUID() });
  assert.equal(planned.status, 201);
  const [action] = planned.body.actions;
  assert.equal(action.kind, 'guided_lesson');
  const ready = await call(tutor, `/studio/actions/${action.id}/prepare`, 'POST', { requestKey: randomUUID() });
  assert.equal(ready.status, 200);
  assert.equal(ready.body.action.payload.deck.slides.length, 4);
  assert.deepEqual(ready.body.action.payload.deck.slides[0].icons, ['photos', 'airdrop']);
  assert.equal(ready.body.action.payload.questions.length, 6);
  assert.equal(ready.body.action.payload.questions.reduce((sum, { points }) => sum + points, 0), 100);
  assert.equal(ready.body.action.payload.questions[0].options[2].icon, undefined);

  const applied = await call(tutor, `/studio/actions/${action.id}/apply`, 'POST', { confirm: true });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.action.state, 'applied');
  assert.equal(applied.body.action.outcome.released, false);
  // Applying again returns the same result and creates nothing new.
  const again = await call(tutor, `/studio/actions/${action.id}/apply`, 'POST', { confirm: true });
  assert.equal(again.body.action.outcome.lessonId, applied.body.action.outcome.lessonId);
  const { rows: [counts] } = await db.query(`SELECT (SELECT count(*)::int FROM academy.lessons) AS lessons, (SELECT count(*)::int FROM academy.materials) AS files,
    (SELECT count(*)::int FROM academy.assignments) AS quizzes`);
  assert.deepEqual(counts, { lessons: 1, files: 2, quizzes: 1 });
  assert.equal(stored.size, 2);

  // The lesson is a private draft: the student sees nothing until the tutor releases it.
  const base = `/courses/${course.id}`, lessonId = applied.body.action.outcome.lessonId;
  assert.deepEqual((await call(student, `${base}/outline`)).body.modules, []);
  assert.equal((await call(student, `${base}/lessons/${lessonId}/materials`)).status, 404);
  // The slide plan and narration stay available to staff for building the revision video on the tutor's computer.
  const plan = (await call(tutor, `${base}/lessons/${lessonId}/media-plan`)).body;
  assert.equal(plan.narration.length, plan.deck.slides.length);
  assert.equal(plan.materials.length, 2);
  assert.equal((await call(student, `${base}/lessons/${lessonId}/media-plan`)).status, 403);
  assert.equal((await call(tutor, `${base}/lessons/${lessonId}/release`, 'PUT', { released: true })).status, 200);
  const lesson = (await call(student, `${base}/outline`)).body.modules[0].lessons[0];
  assert.equal(lesson.title, 'Day 2 — Organizing Your Photos');
  assert.equal(lesson.locked, false);
  assert.equal((await call(student, `${base}/lessons/${lessonId}/materials`)).body.materials.length, 1);
});
