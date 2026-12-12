import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../../../scripts/academy/migrate.mjs';
import { addLesson, addModule } from './content.js';
import { addCourseMember, createCourse, setCourseStatus, updateCourse } from './courses.js';
import { createAssignment } from './assignments.js';
import { academyRouter } from './routes.js';

test('a short completion-only quiz unlocks the next lesson while optional and archived homework never gate or show marks', async (t) => {
  const engine = new PGlite();
  t.after(() => engine.close());
  const client = { query: (sql, values) => values || !sql.includes(';') ? engine.query(sql, values ?? []) : engine.exec(sql), release() {} };
  const db = { ...client, connect: async () => client };
  await migrate(client);
  const tutor = { id: 'tutor', role: 'tutor' };
  const student = { id: 'student', role: 'student' };
  const actors = { tutor, student, admin: { id: 'admin', role: 'admin' } };
  const app = express();
  app.use(express.json(), academyRouter({
    authenticate(req, _res, next) { req.user = actors[req.get('authorization')]; next(); }, database: () => db,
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

  const course = await createCourse(db, tutor, { title: 'Revision course', slug: 'revision-course' });
  const module = await addModule(db, tutor, course.id, { title: 'Getting started' });
  const first = await addLesson(db, tutor, course.id, module.id, { title: 'Day 1', instructions: 'Finder and screenshots.' });
  const next = await addLesson(db, tutor, course.id, module.id, { title: 'Day 2', instructions: 'Documents.' });
  await updateCourse(db, tutor, course.id, { title: 'Revision course', slug: 'revision-course', visibility: 'private',
    progressionMode: 'assignment', quizFeedback: 'completion' });
  await assert.rejects(updateCourse(db, tutor, course.id, { title: 'Revision course', slug: 'revision-course', visibility: 'private', quizFeedback: 'secret' }), { status: 400 });
  const points = [17, 17, 17, 17, 16, 16];
  const questions = points.map((value, index) => ({
    id: 'q' + (index + 1), type: 'single_choice', prompt: `Which app is number ${index + 1}?`, points: value,
    options: [{ id: 'a', label: 'Finder', icon: 'folder' }, { id: 'b', label: 'Safari' }], answer: 'a', explanation: 'Finder shows your files and folders.',
  }));
  await assert.rejects(createAssignment(db, tutor, course.id, { title: 'Too short', instructions: 'x', lessonId: first.id, quiz: { questions: questions.slice(0, 4) } }), { status: 400 });
  const quiz = await createAssignment(db, tutor, course.id, { title: 'Day 1 check', instructions: 'A short check.', lessonId: first.id, quiz: { questions } });
  const written = await createAssignment(db, tutor, course.id, { title: 'Written homework', instructions: 'Write it up.', lessonId: first.id, maxMarks: 20 });
  const outdated = await createAssignment(db, tutor, course.id, { title: 'Old task', instructions: 'Old.', lessonId: first.id, maxMarks: 10 });
  await addCourseMember(db, actors.admin, course.id, student.id, 'student');
  await setCourseStatus(db, tutor, course.id, 'published');
  const base = `/courses/${course.id}`;

  // Only staff change requirements. The written task becomes optional practice and the old one is archived.
  assert.equal((await call(student, `${base}/assignments/${written.id}/requirement`, 'PUT', { optional: true })).status, 403);
  assert.equal((await call(tutor, `${base}/assignments/${written.id}/requirement`, 'PUT', {})).status, 400);
  assert.equal((await call(tutor, `${base}/assignments/${written.id}/requirement`, 'PUT', { optional: true })).body.optional, true);
  assert.ok((await call(tutor, `${base}/assignments/${outdated.id}/requirement`, 'PUT', { archived: true })).body.archivedAt);
  const visible = await call(student, `${base}/assignments`);
  assert.deepEqual(visible.body.assignments.map(({ id }) => id), [quiz.id, written.id]);
  assert.equal((await call(student, `${base}/assignments/${outdated.id}`)).status, 404);
  assert.equal((await call(tutor, `${base}/assignments`)).body.assignments.length, 3);

  // The next lesson stays locked on every route until the quiz is submitted.
  let outline = (await call(student, `${base}/outline`)).body.modules[0].lessons;
  assert.equal(outline[1].locked, true);
  assert.equal(outline[1].lockReason, 'Complete the quiz to unlock the next lesson.');
  assert.equal(outline[1].instructions, undefined);
  assert.equal(outline[0].homework.find(({ id }) => id === quiz.id).summary, '6 questions');
  for (const path of [`/lessons/${next.id}/blocks`, `/lessons/${next.id}/materials`]) {
    assert.equal((await call(student, base + path)).status, 403);
  }

  // The learner checks an answer, then submits. Feedback explains each answer without marks.
  const sheet = await call(student, `${base}/assignments/${quiz.id}/quiz`);
  assert.equal(sheet.body.quiz.completionOnly, true);
  assert.ok(sheet.body.quiz.questions.every((item) => item.points === undefined && item.answer === undefined && item.explanation === undefined));
  const checked = await call(student, `${base}/assignments/${quiz.id}/quiz/check`, 'POST', { versionId: sheet.body.quiz.id, questionId: 'q1', answer: 'b' });
  assert.equal(checked.body.feedback.correct, false);
  assert.equal(checked.body.feedback.correctAnswerLabel, 'Finder');
  assert.equal(checked.body.feedback.points, undefined);
  const answers = Object.fromEntries(questions.map(({ id }, index) => [id, index ? 'a' : 'b']));
  const sent = await call(student, `${base}/assignments/${quiz.id}/quiz/attempts`, 'POST', { versionId: sheet.body.quiz.id, idempotencyKey: crypto.randomUUID(), answers });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.attempt.score, undefined);
  assert.equal(sent.body.attempt.totalPoints, undefined);
  assert.deepEqual([sent.body.attempt.correctCount, sent.body.attempt.questionCount], [5, 6]);
  assert.ok(sent.body.attempt.feedback.every((item) => item.explanation && item.earnedPoints === undefined));
  assert.equal((await call(tutor, `${base}/assignments/${quiz.id}/quiz`)).body.attempts[0].score, 83, 'staff keep the stored score');

  // No passing score, tutor grading or written work is needed to continue.
  outline = (await call(student, `${base}/outline`)).body.modules[0].lessons;
  assert.equal(outline[1].locked, false);
  assert.ok(outline[0].completedAt);
  assert.equal((await call(student, `${base}/lessons/${next.id}/blocks`)).status, 200);

  // Restoring archived homework brings it back with nothing lost.
  assert.equal((await call(tutor, `${base}/assignments/${outdated.id}/requirement`, 'PUT', { archived: false })).body.archivedAt, null);
});
