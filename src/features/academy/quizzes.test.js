import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../../../scripts/academy/migrate.mjs';
import { academyRouter } from './routes.js';
import { addCourseMember, createCourse, setCourseStatus } from './courses.js';
import { addLesson, addModule } from './content.js';
import { validateQuizQuestions } from './quizQuestions.js';

const options = [{ id: 'a', label: 'Practice' }, { id: 'b', label: 'Review' }, { id: 'c', label: 'Check' }];
const matches = [{ id: 'x', label: 'Try it' }, { id: 'y', label: 'Think it through' }, { id: 'z', label: 'Confirm' }];
const questionFormats = [
  { type: 'single_choice', options, answer: 'a' },
  { type: 'multiple_choice', options, answer: ['a', 'c'] },
  { type: 'true_false', answer: 'false' },
  { type: 'image_choice', options: [{ ...options[0], icon: 'share' }, { ...options[1], icon: 'folder' }, options[2]],
    imageUrl: 'https://example.test/share.png', imageAlt: 'Example share controls', answer: 'a' },
  { type: 'order', options, answer: ['b','a','c'] },
  { type: 'matching', options, matches, answer: { a: 'x', b: 'y', c: 'z' } },
  { type: 'short_answer', answer: ['PDF', 'portable document format'] },
  { type: 'single_choice', options, answer: 'b' },
  { type: 'true_false', answer: 'true' },
  { type: 'single_choice', options, answer: 'c' },
];
const questions = questionFormats.map((format, index) => ({ ...format, id: `q${index + 1}`, prompt: `Question ${index + 1}?`,
  explanation: `Explanation ${index + 1}.`, points: index === 0 ? 5 : index === 1 ? 15 : 10 }));
const answers = Object.fromEntries(questions.map(({ id, answer }) => [id, answer]));
answers.q2 = ['c', 'a'];
answers.q7 = ' portable   Document  format ';

const admin = { id: 'admin', role: 'admin' };
const tutor = { id: 'tutor', role: 'tutor' };
const assistantTutor = { id: 'assistant-tutor', role: 'tutor' };
const outsider = { id: 'outsider', role: 'tutor' };
const learner = { id: 'learner', role: 'student' };
const peer = { id: 'peer', role: 'student' };
const actors = Object.fromEntries([admin, tutor, assistantTutor, outsider, learner, peer].map((actor) => [actor.id, actor]));

test('quiz author validation rejects incorrect totals, inaccessible images, and malformed options', () => {
  assert.equal(validateQuizQuestions(questions).length, 10);
  const replaceFirst = (changes) => [{ ...questions[0], ...changes }, ...questions.slice(1)];
  for (const invalid of [questions.slice(1), replaceFirst({ points: 4 }), replaceFirst({ options: [null, options[1]] }),
    replaceFirst({ imageUrl: 'javascript:alert(1)', imageAlt: 'Text' }), replaceFirst({ imageUrl: 'https://example.test/quiz.png' }),
    replaceFirst({ answer: 'missing' }), replaceFirst({ id: 'q2' }), replaceFirst({ explanation: '' })]) {
    assert.throws(() => validateQuizQuestions(invalid), { status: 400 });
  }
});

test('interactive homework grades privately, retains attempts and unlocks guided progression', async (t) => {
  const engine = new PGlite();
  t.after(() => engine.close());
  const client = { query: (sql, params) => params || !sql.includes(';') ? engine.query(sql, params ?? []) : engine.exec(sql), release() {} };
  const db = { ...client, connect: async () => client };
  await migrate(client);
  const course = await createCourse(db, tutor, { title: 'Practice quizzes', slug: 'practice-quizzes' });
  await addCourseMember(db, admin, course.id, learner.id, 'student');
  await addCourseMember(db, admin, course.id, peer.id, 'student');
  await addCourseMember(db, admin, course.id, assistantTutor.id, 'tutor');
  await setCourseStatus(db, admin, course.id, 'published');
  await client.query("UPDATE academy.courses SET progression_mode='assignment' WHERE id=$1", [course.id]);
  await client.query('UPDATE academy.enrollments SET assigned_tutor_id=$1 WHERE course_id=$2 AND user_id=$3', [tutor.id, course.id, learner.id]);
  const module = await addModule(db, tutor, course.id, { title: 'Practice' });
  const first = await addLesson(db, tutor, course.id, module.id, { title: 'First lesson', instructions: 'Get started.' });
  const second = await addLesson(db, tutor, course.id, module.id, {
    title: 'Second lesson', instructions: 'Keep going. Example tutor-only@internal.test and https://example.test/private.',
  });
  let draftRequests = 0;
  const app = express();
  app.use(express.json(), academyRouter({
    authenticate: (req, res, next) => {
      req.user = actors[req.get('x-fixture-actor')];
      if (!req.user) return res.status(401).json({ message: 'Unauthorized' });
      next();
    },
    database: () => db,
    generator: {
      ready: () => true,
      quizDraft: async (message) => {
        draftRequests += 1;
        assert.match(message.messages[0].content, /Keep going/);
        assert.doesNotMatch(message.messages[0].content, /internal\.test|example\.test/);
        const draft = { questions: Array.from({ length: 10 }, (_, index) => ({
          type: 'true_false', prompt: `Draft question ${index + 1}?`, choices: ['True', 'False'], matches: [],
          correctPositions: [1], explanation: 'Draft feedback.',
        })) };
        return { usage: { input_tokens: 300, output_tokens: 800 }, content: [{ type: 'text', text: JSON.stringify(draft) }] };
      },
    },
  }));
  const server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  async function request(actor, path, method = 'GET', body) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { 'x-fixture-actor': actor.id, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }
  const path = `/courses/${course.id}/assignments`;
  const assignmentFields = { title: 'First homework', instructions: 'Try this quiz.', lessonId: first.id };
  assert.equal((await request(tutor, path, 'POST', { ...assignmentFields, quiz: { questions: questions.slice(1) } })).status, 400);
  assert.deepEqual((await request(tutor, path)).data.assignments, []);
  assert.equal((await request(learner, path, 'POST', { ...assignmentFields, quiz: { questions } })).status, 403);
  const firstCreated = await request(tutor, path, 'POST', { ...assignmentFields, quiz: { questions } });
  assert.equal(firstCreated.status, 201);
  assert.equal(firstCreated.data.hasQuiz, true);
  const practical = await request(tutor, path, 'POST', {
    title: 'Practice using Finder', instructions: 'Attach your work.', lessonId: first.id, maxMarks: 20,
  });
  assert.equal(practical.status, 201);
  const firstPath = `${path}/${firstCreated.data.id}`;
  const quizPath = `${firstPath}/quiz`;
  const submitPath = `${quizPath}/attempts`;
  const { data: secondCreated } = await request(admin, path, 'POST', { ...assignmentFields, lessonId: second.id, quiz: { questions } });
  const secondPath = `${path}/${secondCreated.id}/quiz`;
  const draftPath = `/courses/${course.id}/draft-quiz`;
  const draftBody = { lessonId: second.id, requestKey: randomUUID() };
  assert.equal((await request(learner, draftPath, 'POST', draftBody)).status, 403);
  assert.equal((await request(outsider, draftPath, 'POST', draftBody)).status, 404);
  const draft = await request(tutor, draftPath, 'POST', draftBody);
  assert.equal(draft.status, 200);
  assert.equal(draft.data.result.questions.length, 10);
  assert.equal(draft.data.result.questions.reduce((sum, item) => sum + item.points, 0), 100);
  assert.equal((await request(tutor, draftPath, 'POST', draftBody)).data.cached, true);
  assert.equal(draftRequests, 1);
  assert.equal((await request(tutor, secondPath)).data.quiz.questions[0].prompt, questions[0].prompt);
  assert.equal((await request(tutor, secondPath)).data.quiz.version, 1);
  assert.equal((await request(learner, secondPath)).status, 403);
  assert.equal((await request(outsider, quizPath)).status, 404);
  assert.equal((await request(learner, quizPath, 'PUT', { questions })).status, 403);
  assert.equal((await request(tutor, submitPath, 'POST', {})).status, 403);
  assert.equal((await request(learner, `${firstPath}/submit`, 'PUT', {})).status, 409);
  assert.equal((await request(learner, `${firstPath}/files/upload`, 'POST', {})).status, 409);
  assert.equal((await request(tutor, `${firstPath}/confirm-practice`, 'POST', { studentId: learner.id })).status, 409);
  const { data: { quiz } } = await request(learner, quizPath);
  assert.equal(quiz.questions.length, 10);
  assert.ok(quiz.questions.every((question) => !Object.hasOwn(question, 'answer') && !Object.hasOwn(question, 'explanation')));
  assert.deepEqual((await request(tutor, quizPath)).data.quiz.questions[1].answer, ['a', 'c']);
  const checkPath = `${quizPath}/check`;
  const checkInput = { versionId: quiz.id, questionId: 'q4', answer: 'b' };
  const checked = await request(learner, checkPath, 'POST', checkInput);
  assert.equal(checked.status, 200);
  assert.deepEqual(checked.data, { feedback: {
    questionId: 'q4', prompt: 'Question 4?', points: 10, earnedPoints: 0, correct: false,
    correctAnswer: 'a', correctAnswerLabel: 'Practice', submittedAnswerLabel: 'Review',
    explanation: 'Explanation 4.', correctIcon: 'share',
  } });
  const multiple = await request(learner, checkPath, 'POST', { ...checkInput, questionId: 'q2', answer: ['c', 'a'] });
  assert.equal(multiple.data.feedback.correct, true);
  assert.equal((await request(learner, checkPath, 'POST', { ...checkInput, answer: 'absent' })).status, 400);
  assert.equal((await request(learner, checkPath, 'POST', { ...checkInput, questionId: 'unknown' })).status, 404);
  assert.equal((await request(tutor, checkPath, 'POST', checkInput)).status, 403);
  assert.equal((await request({ id: 'unauthenticated' }, checkPath, 'POST', checkInput)).status, 401);
  assert.equal((await request(learner, `${secondPath}/check`, 'POST', checkInput)).status, 403);
  assert.deepEqual((await request(learner, quizPath)).data.attempts, []);
  const invalid = { versionId: quiz.id, idempotencyKey: randomUUID(), answers: { ...answers, q6: { a: 'x', b: 'y', c: 'x' } } };
  assert.equal((await request(learner, submitPath, 'POST', invalid)).status, 400);
  const firstAttempt = { versionId: quiz.id, idempotencyKey: randomUUID(), answers: { ...answers, q1: 'b' } };
  const submitted = await request(learner, submitPath, 'POST', firstAttempt);
  assert.equal(submitted.status, 201, JSON.stringify(submitted.data));
  const { attempt } = submitted.data;
  assert.equal(attempt.score, 95);
  assert.equal(attempt.totalPoints, 100);
  assert.equal(attempt.feedback[0].correctAnswerLabel, 'Practice');
  assert.equal(attempt.feedback[0].submittedAnswerLabel, 'Review');
  assert.equal(attempt.feedback[3].imageAlt, 'Example share controls');
  assert.equal(attempt.feedback[3].correctIcon, 'share');
  assert.equal(attempt.feedback[3].submittedIcon, 'share');
  assert.equal(Object.hasOwn(attempt, 'questions'), false);
  assert.equal(attempt.feedback[6].correct, true);
  assert.equal((await request(learner, secondPath)).status, 403);
  const practicePath = `${path}/${practical.data.id}`;
  const practiceSubmission = await request(learner, `${practicePath}/submit`, 'PUT', {
    answer: 'I found my practice folder in Documents.', previousAttempt: null, revision: null,
  });
  assert.equal(practiceSubmission.status, 200);
  assert.equal((await request(learner, secondPath)).status, 200);
  const { data: outline } = await request(learner, `/courses/${course.id}/outline`);
  assert.ok(outline.modules[0].lessons[0].completedAt);
  assert.equal((await request(assistantTutor, `${practicePath}?student=${learner.id}`)).data.attempts.length, 0);
  assert.equal((await request(peer, `${quizPath}?student=${learner.id}`)).data.attempts.length, 0);
  assert.equal((await request(admin, `${quizPath}?student=${peer.id}`)).data.attempts.length, 0);
  assert.equal((await request(learner, submitPath, 'POST', firstAttempt)).data.attempt.id, attempt.id);
  assert.equal((await request(learner, submitPath, 'POST', { ...firstAttempt, answers })).status, 409);
  assert.deepEqual((await request(peer, quizPath)).data.attempts, []);
  assert.deepEqual((await request(assistantTutor, quizPath)).data.attempts, []);
  assert.deepEqual((await request(admin, quizPath)).data.attempts.map(({ studentId, score }) => [studentId, score]), [[learner.id, 95]]);
  assert.deepEqual((await request(learner, firstPath)).data.attempts, []);

  // Keep the original attempt as an older stored shape without presentation-ready labels.
  await client.query(`UPDATE academy.assignment_quiz_attempts
    SET feedback=jsonb_set(feedback,'{0}',(feedback->0)-'prompt'-'points'-'correctAnswerLabel'-'submittedAnswerLabel'-'explanation')
    WHERE attempt_id=$1`, [attempt.id]);
  const versionUpdate = [{ ...questions[0], prompt: 'Renamed question?', answer: 'b' }, ...questions.slice(1),
    ...[11,12].map((n) => ({ ...questions[2], id: 'q' + n, prompt: 'Question ' + n + '?' })),
  ].map((question, index) => ({ ...question, points: index < 4 ? 9 : 8 }));
  versionUpdate[3] = { ...versionUpdate[3], imageUrl: 'https://example.test/new-controls.png', imageAlt: 'New example controls' };
  const { data: { quiz: versionTwo } } = await request(tutor, quizPath, 'PUT', { versionId: quiz.id, questions: versionUpdate });
  assert.equal(versionTwo.version, 2);
  assert.equal((await request(learner, checkPath, 'POST', checkInput)).status, 409);
  assert.equal((await request(tutor, quizPath, 'PUT', { versionId: quiz.id, questions })).status, 409);
  assert.equal((await request(learner, submitPath, 'POST', { ...firstAttempt, idempotencyKey: randomUUID() })).status, 409);
  assert.equal((await request(learner, submitPath, 'POST', firstAttempt)).data.attempt.id, attempt.id);
  assert.equal((await request(learner, quizPath)).data.quiz.questions.length, 12);
  const secondAttempt = await request(learner, submitPath, 'POST', {
    versionId: versionTwo.id, idempotencyKey: randomUUID(), answers: { ...firstAttempt.answers, q11: 'false', q12: 'false' },
  });
  assert.equal(secondAttempt.data.attempt.score, 100);
  assert.equal(secondAttempt.data.attempt.feedback.length, 12);
  assert.equal(secondAttempt.data.attempt.attemptNumber, 2);
  const { data: { attempts } } = await request(learner, quizPath);
  assert.deepEqual(attempts.map(({ versionId, feedback }) => [versionId, feedback[0].prompt]),
    [[versionTwo.id, 'Renamed question?'], [quiz.id, 'Question 1?']]);
  assert.deepEqual(attempts.map(({ feedback }) => feedback[3].imageUrl),
    ['https://example.test/new-controls.png', 'https://example.test/share.png']);
  assert.equal(attempts[1].feedback[0].submittedAnswerLabel, 'Review');
  assert.equal(attempts[1].feedback[0].correctAnswerLabel, 'Practice');
  assert.equal(attempts[1].feedback[0].explanation, 'Explanation 1.');
  assert.equal(attempts[1].feedback[0].correct, false);
  const duplicate = await request(tutor, `/courses/${course.id}/duplicate`, 'POST', {});
  const copiedList = await request(tutor, `/courses/${duplicate.data.course.id}/assignments`);
  assert.equal(copiedList.data.assignments.length, 3);
  assert.equal(copiedList.data.assignments.filter((item) => item.hasQuiz).length, 2);
  const copiedQuiz = await request(tutor, `/courses/${duplicate.data.course.id}/assignments/${copiedList.data.assignments.find((item) => item.hasQuiz).id}/quiz`);
  assert.equal(copiedQuiz.data.quiz.version, 1);
  assert.deepEqual(copiedQuiz.data.attempts, []);
});
