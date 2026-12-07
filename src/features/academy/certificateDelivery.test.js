import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { migrate } from '../../../scripts/academy/migrate.mjs';
import { academyRouter } from './routes.js';
import { publicCertificateRouter } from './operations.js';
import { addCourseMember, createCourse, setCourseStatus } from './courses.js';
import { addLesson, addModule } from './content.js';
import { createAssignment } from './assignments.js';
import { updateEnrollment } from './operationsData.js';

function assertPrintCertificate(document) {
  assert.equal(document.getPageCount(),1);
  const page = document.getPage(0);
  assert.deepEqual(page.getSize(), { width: 792, height: 612 });
  const links = page.node.Annots().asArray().map((ref) =>
    document.context.lookup(ref, PDFDict).lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('URI'), PDFString).decodeText());
  assert.deepEqual(links, ['https://mspixelpulse.com', 'mailto:ceo@mspixelpulse.com']);
}

test('quiz course issues one real certificate after every quiz and sends the private PDF only to its learner', async (t) => {
  const engine = new PGlite();
  t.after(() => engine.close());
  const client = { query: (sql, values) => values ? engine.query(sql, values) : engine.exec(sql), release() {} };
  const db = { ...client, connect: async () => client };
  await migrate(client);
  const admin = { id: 'admin', role: 'admin' };
  const learner = { id: 'student', role: 'student', name: 'Ari & Ellis', email: 'student@example.test',
    status: 'active', accountStatus: 'active' };
  const outsider = { ...learner, id: 'outsider', email: 'outsider@example.test' };
  const tutor = { id: 'assigned-tutor', role: 'admin', name: 'Mahak Patel', status: 'active', accountStatus: 'active' };
  const actors = { admin, student: learner, outsider, [tutor.id]: tutor };
  const users = { findById: async (id) => actors[id] };
  const storedEmails = [];
  const app = express();
  app.use(express.json(), publicCertificateRouter(() => db), academyRouter({
    authenticate: (req, res, next) => {
      req.user = actors[req.get('x-actor')];
      if (req.user) next(); else res.sendStatus(401);
    },
    database: () => db, users,
    certificateMailer: async (message) => {
      storedEmails.push(message);
      if (storedEmails.length <= 2) throw new Error('Provider response was lost');
      return { id: 'fixture-email' };
    },
  }));
  const server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (actor, path, method = 'GET', body) => fetch('http://127.0.0.1:' + server.address().port + path, {
    method, headers: { 'x-actor': actor.id, 'Content-Type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
  });

  async function course(title, slug, visibility = 'private') {
    const created = await createCourse(db, admin, { title, slug });
    await setCourseStatus(db, admin, created.id, 'published');
    await client.query('UPDATE academy.courses SET visibility=$2 WHERE id=$1', [created.id,visibility]);
    return created;
  }
  const main = await course('File basics & safety', 'file-basics');
  const suggestion = await course('Next & more', 'next-course', 'public');
  const privateCourse = await course('A private course', 'assigned-private');
  await course('Unassigned public course', 'unassigned-public', 'public');
  for (const item of [main,suggestion,privateCourse]) await addCourseMember(db, admin, item.id, learner.id, 'student');
  await addCourseMember(db, admin, main.id, tutor.id, 'tutor');
  await updateEnrollment(db, users, admin, main.id, learner.id, { tutorId: tutor.id });
  await client.query("UPDATE academy.courses SET progression_mode='assignment' WHERE id=$1",[main.id]);

  const module = await addModule(db, admin, main.id, { title: 'Learn with quizzes' });
  const first = await addLesson(db, admin, main.id, module.id, { title: 'Lesson one', instructions: 'Start here' });
  const second = await addLesson(db, admin, main.id, module.id, { title: 'Lesson two', instructions: 'Finishing up' });
  const questions = Array.from({ length: 10 }, (_, i) => ({
    id: 'q' + (i+1), type: 'true_false', prompt: `Question ${i+1}?`, points: 10, answer: 'true', explanation: 'Practice feedback.',
  }));
  const answers = Object.fromEntries(questions.map(({ id }) => [id, 'false']));
  const assignments = [];
  for (const { id } of [first,second]) {
    assignments.push(await createAssignment(db, admin, main.id, {
      title:'Practice quiz',instructions:'Try the quiz.',lessonId:id,quiz:{questions},
    }));
  }

  const sample = await request(learner,'/operations/certificate-sample');
  assert.equal(sample.status,200);
  assert.equal(sample.headers.get('Content-Disposition'),'inline');
  const sampleDocument = await PDFDocument.load(await sample.arrayBuffer());
  assertPrintCertificate(sampleDocument);
  assert.match(sampleDocument.getTitle(), /Sample Certificate/);

  async function progress() {
    const response = await request(learner,'/operations/certificate-progress');
    assert.equal(response.status,200);
    return (await response.json()).courses.find(({ courseId }) => courseId === main.id);
  }
  assert.deepEqual(await progress(),{ courseId:main.id,courseTitle:main.title,completedQuizzes:0,
    totalQuizzes:2,certificateId:null,state:'review',deliveryStatus:null });
  assert.equal((await request(admin,'/operations/certificate-progress')).status,403);
  assert.deepEqual((await (await request(outsider,'/operations/certificate-progress')).json()).courses,[]);

  async function quizPath(assignment) { return `/courses/${main.id}/assignments/${assignment.id}/quiz`; }
  async function send(assignment) {
    const path = await quizPath(assignment);
    const response = await request(learner,path);
    const { quiz } = await response.json();
    const body = { versionId: quiz.id, idempotencyKey: randomUUID(), answers };
    const submit = () => request(learner,path + '/attempts','POST',body);
    const submitted = await submit();
    assert.equal(submitted.status,201,await submitted.text());
    return submit;
  }
  await send(assignments[0]);
  assert.equal((await progress()).completedQuizzes,1);
  assert.deepEqual((await db.query('SELECT lesson_id FROM academy.lesson_progress WHERE user_id=$1', [learner.id])).rows, [{ lesson_id:first.id }]);
  assert.equal((await progress()).state,'review');
  assert.equal(storedEmails.length,0);
  const repeat = await send(assignments[1]);
  assert.equal((await repeat()).status,201);

  const pending = await progress();
  assert.equal(pending.state,'issued');
  assert.equal(pending.deliveryStatus,'pending');
  await client.query('UPDATE academy.certificate_deliveries SET next_attempt_at=now() WHERE course_id=$1', [main.id]);
  await request(outsider,'/operations/certificate-progress');
  assert.equal(storedEmails.length,2);

  const issued = await progress();
  assert.equal(issued.state,'issued');
  assert.equal(issued.deliveryStatus,'sent');
  assert.equal(issued.completedQuizzes,2);
  assert.equal(storedEmails.length,3); // The first pair times out. A later retry uses the same message and key.
  assert.deepEqual(storedEmails[0],storedEmails[1]);
  assert.deepEqual(storedEmails[1],storedEmails[2]);
  const message = storedEmails[0];
  assert.equal(message.to,learner.email);
  assert.match(message.html,/Ari &amp; Ellis/);
  assert.match(message.html,/Next &amp; more/);
  assert.match(message.text,new RegExp(suggestion.id));
  assert.doesNotMatch(message.text,/private course|Unassigned public/i);
  const pdf = Buffer.from(message.attachments[0].content,'base64');
  assertPrintCertificate(await PDFDocument.load(pdf));
  const certificates = await (await request(learner,'/operations/certificates')).json();
  assert.equal(certificates.length,1);
  assert.equal(certificates[0].id,issued.certificateId);
  assert.equal(certificates[0].completion_method,'quiz');
  assert.equal(certificates[0].tutor_name,tutor.name);
  assert.equal(certificates[0].email_delivery_status,'sent');
  assert.equal(certificates[0].completed_minutes,0);
  assert.equal((await request(outsider,'/operations/certificates/'+issued.certificateId+'/preview')).status,404);
  const preview = await request(learner,'/operations/certificates/'+issued.certificateId+'/preview');
  assert.equal(preview.status,200);
  assert.equal(preview.headers.get('Content-Disposition'),'inline');
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()),pdf);
});
