import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../../../scripts/academy/migrate.mjs';
import { createCourse, addCourseMember, setCourseStatus } from './courses.js';
import { academyRichField } from './richText.js';
import { generateStudioDraft, updateStudioSettings, studioUsage } from './studioUsage.js';
import { studioInput } from './studioContent.js';
import { studioFile } from './studioDocuments.js';
import { createCertificatePdf, sampleCertificate } from './certificatePdf.js';
import { createSession, recordAttendance, recordPayment, enrollments, updateEnrollment, payments } from './operationsData.js';

test('rich HTML preserves formatting and rejects active or private embedded media', () => {
  const result = academyRichField({ instructionsHtml: '<h2>Practice</h2><p><strong>Open a file</strong></p><script>bad()</script><a href="javascript:void(0)">link</a><img src="data:image/png;base64,AAAA" onerror="bad()"><iframe src="https://example.test"></iframe>' }, 'instructions', 1000);
  assert.match(result.html, /<strong>Open a file<\/strong>/);
  assert.doesNotMatch(result.html, /script|bad\(|onerror|iframe|data:/i);
  assert.equal(academyRichField({ answerHtml: '<img src="https://example.test/img.png">' }, 'answer', 100, { required: false, images: false }).html, null);
});

test('Studio budgets, exports and tutoring operations preserve the data boundaries', async (t) => {
  const engine = new PGlite();
  t.after(() => engine.close());
  const client = { query: (sql, params) => params || !sql.includes(';') ? engine.query(sql, params ?? []) : engine.exec(sql), release() {} };
  await migrate(client);
  const db = { ...client, connect: async () => client };
  const admin = { id: 'admin', role: 'admin' };
  const tutor = { id: 'tutor', role: 'tutor' };
  const student = { id: 'student', role: 'student' };
  const model = 'claude-haiku-5-5';
  await updateStudioSettings(db, admin, { enabled: true, model, dailyCents: 100, monthlyCents: 1000 });
  const input = studioInput({ topic: 'Folders for test@example.test', materials: ['slides','handout'] });
  const response = { title: 'Organize files', description: 'A practical lesson.', modules: [{
    title: 'File organization', objectives: ['Name a folder'], lesson: 'Open Finder.',
    slides: [{ title: 'Find a file', points: ['Open Finder.', 'Choose Downloads.'] }],
    handout: 'Open Finder and select your practice folder.',
  }] };
  let requests = 0;
  const provider = { ready: () => true, generate: async (message) => {
    requests += 1;
    assert.doesNotMatch(message.messages[0].content, /test@example.test/);
    return { usage: { input_tokens: 400, output_tokens: 600 }, content: [{ type: 'text', text: JSON.stringify(response) }] };
  } };
  await assert.rejects(generateStudioDraft(db, student, input, {}, provider), { status: 403 });
  const requestKey = randomUUID();
  const generated = await generateStudioDraft(db, tutor, input, { requestKey }, provider);
  assert.equal((await generateStudioDraft(db, tutor, input, { requestKey }, provider)).cached, true);
  assert.equal((await generateStudioDraft(db, tutor, input, {}, provider)).cached, true);
  assert.equal(requests, 1);
  assert.equal((await studioUsage(db, admin)).outputTokens, 600);
  assert.equal((await studioFile(generated.result, 0, 'pptx')).buffer.subarray(0, 2).toString(), 'PK');
  assert.equal((await studioFile(generated.result, 0, 'pdf')).buffer.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await createCertificatePdf(sampleCertificate)).subarray(0, 5).toString(), '%PDF-');
  await updateStudioSettings(db, admin, { enabled: false, model, dailyCents: 100, monthlyCents: 1000 });
  await assert.rejects(generateStudioDraft(db, tutor, input, {}, provider), { status: 503 });

  const course = await createCourse(db, tutor, { title: 'Test class', slug: 'test-class' });
  await setCourseStatus(db, tutor, course.id, 'published');
  await addCourseMember(db, admin, course.id, student.id, 'student');
  const users = { findById: async (id) => ({ id, role: id, status: 'active', accountStatus: 'active' }) };
  await updateEnrollment(db, users, admin, course.id, student.id,
    { tutorId: tutor.id, hourlyRateCents: 3000, plannedMinutes: 120 });
  const session = await createSession(db, users, admin, { courseId: course.id, tutorId: tutor.id, studentIds: [student.id],
    startsAt: '2025-10-01T17:00:00-04:00', scheduledMinutes: 120, delivery: 'online', location: 'https://example.test/academy' });
  await recordAttendance(db, tutor, session.id, student.id, { attendance: 'present', actualMinutes: 120 });
  const payment = { id: randomUUID(), courseId: course.id, studentId: student.id, amountCents: 1500, paidAt: '2025-10-01', method: 'e_transfer' };
  await recordPayment(db, admin, payment);
  await recordPayment(db, admin, payment);
  const account = (await enrollments(db, student))[0];
  assert.equal(account.completed_minutes, 120);
  assert.equal(account.billed_cents, 6000);
  assert.equal(account.outstanding_cents, 4500);
  assert.equal((await payments(db, student)).length, 1);
  assert.deepEqual(await payments(db, { ...student, id: 'another-student' }), []);
  await assert.rejects(payments(db, tutor), { status: 403 });
});
