import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../../../scripts/academy/migrate.mjs';
import { registerStudentProfile } from './studentProfile.js';

test('staff profile joins the selected student’s results and keeps finance admin-only', async (t) => {
  const db = new PGlite();
  const query = (statement, values) => values ? db.query(statement, values) : db.exec(statement);
  t.after(() => db.close());
  await migrate({ query });
  await db.exec(`
    INSERT INTO academy.courses(id,title,slug,status,created_by,hourly_rate_cents)
      VALUES ('00000000-0000-4000-8000-000000000001','MacBook foundations','foundations','published','tutor',3000),
        ('00000000-0000-4000-8000-000000000002','Other course','other-course','published','admin',NULL);
    INSERT INTO academy.course_tutors(course_id,user_id)
      VALUES ('00000000-0000-4000-8000-000000000001','other-tutor');
    INSERT INTO academy.enrollments(course_id,user_id,assigned_tutor_id)
      VALUES ('00000000-0000-4000-8000-000000000001','selected','tutor'),
        ('00000000-0000-4000-8000-000000000001','classmate','other-tutor'),
        ('00000000-0000-4000-8000-000000000002','selected',NULL);
    INSERT INTO academy.modules(id,course_id,position,title)
      VALUES ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001',1,'Day 1');
    INSERT INTO academy.lessons(id,module_id,position,title) VALUES
      ('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000003',1,'Finder'),
      ('00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000003',2,'Photos');
    INSERT INTO academy.lesson_progress(lesson_id,user_id) VALUES
      ('00000000-0000-4000-8000-000000000004','selected'),
      ('00000000-0000-4000-8000-000000000005','classmate');
    INSERT INTO academy.assignments(id,course_id,title,instructions,max_marks) VALUES
      ('00000000-0000-4000-8000-000000000006','00000000-0000-4000-8000-000000000001','Practical work','Practise',20),
      ('00000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000001','Knowledge check','Practise',100),
      ('00000000-0000-4000-8000-000000000015','00000000-0000-4000-8000-000000000001','Photos quiz','Practise',100);
    INSERT INTO academy.assignment_attempts(id,course_id,assignment_id,student_id,attempt,answer,status,reviewer_id,reviewed_at) VALUES
      ('00000000-0000-4000-8000-000000000008','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000006','selected',1,'First try','needs_revision','tutor',now()),
      ('00000000-0000-4000-8000-000000000009','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000006','selected',2,'Another try','submitted',NULL,NULL),
      ('00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000007','classmate',1,'Classmate private answer','submitted',NULL,NULL);
    INSERT INTO academy.assignment_attempts(id,course_id,assignment_id,student_id,attempt,answer,status,score,reviewer_id,reviewed_at)
      VALUES ('00000000-0000-4000-8000-000000000016','00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000015','selected',1,'Quiz submitted','graded',90,'academy.quiz',now());
    INSERT INTO academy.assignment_quiz_versions(id,course_id,assignment_id,version,questions,created_by)
      SELECT '00000000-0000-4000-8000-000000000017','00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000015',1,
        jsonb_agg(jsonb_build_object('id','q' || n,'prompt','Practice question ' || n)),'tutor'
      FROM generate_series(1,10) n;
    INSERT INTO academy.assignment_quiz_attempts(attempt_id,assignment_id,student_id,version_id,request_key,answers,feedback)
      SELECT '00000000-0000-4000-8000-000000000016','00000000-0000-4000-8000-000000000015','selected',
        '00000000-0000-4000-8000-000000000017','00000000-0000-4000-8000-000000000018','{}'::jsonb,
        jsonb_agg(jsonb_build_object('questionId','q' || n,'correct',n<>2))
      FROM generate_series(1,10) n;
    INSERT INTO academy.assignment_files(id,course_id,assignment_id,student_id,attempt_id,drive_file_id,name,mime_type,size_bytes)
      VALUES ('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000006',
      'selected','00000000-0000-4000-8000-000000000009','private-file-id','practice.png','image/png',24);
    INSERT INTO academy.sessions(id,course_id,tutor_id,starts_at,scheduled_minutes,delivery)
      VALUES ('00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000001','tutor',now(),60,'in_person');
    INSERT INTO academy.session_attendees(session_id,course_id,student_id,attendance,actual_minutes,confirmed_at,confirmed_by)
      VALUES ('00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000001','selected','present',60,now(),'tutor'),
        ('00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000001','classmate','present',60,now(),'tutor');
    INSERT INTO academy.payments(id,course_id,student_id,amount_cents,paid_at,method,recorded_by)
      VALUES ('00000000-0000-4000-8000-000000000013','00000000-0000-4000-8000-000000000001','selected',1000,CURRENT_DATE,'cash','admin'),
        ('00000000-0000-4000-8000-000000000014','00000000-0000-4000-8000-000000000001','classmate',3000,CURRENT_DATE,'cash','admin');
    INSERT INTO academy.course_questions(course_id,student_id,lesson_id,question)
      VALUES ('00000000-0000-4000-8000-000000000001','selected','00000000-0000-4000-8000-000000000004','Where are my downloads?'),
        ('00000000-0000-4000-8000-000000000001','classmate',NULL,'Classmate private question');
  `);

  const app = express();
  app.use((req, _res, next) => {
    const role = req.get('x-role');
    req.academyActor = { role, id: req.get('x-user') || role };
    next();
  });
  const handle = (operation) => (req, res, next) => operation(req, res).catch(next);
  const users = { findById: async (id) => ['selected', 'classmate'].includes(id) ? { name: 'Fixture student', role: 'student' } : null };
  registerStudentProfile(app, () => ({ query }), handle, users);
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ message: error.message }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  async function profile(role, userId, studentId = 'selected') {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/operations/students/' + studentId + '/profile', {
      headers: { 'x-role': role, 'x-user': userId || role },
    });
    return { status: response.status, data: await response.json() };
  }

  const admin = await profile('admin');
  assert.equal(admin.status, 200, admin.data.message);
  assert.equal(admin.data.courses.length, 2);
  assert.deepEqual(admin.data.lessons.map((lesson) => Boolean(lesson.completed_at)), [true, false]);
  const practical = admin.data.assessments.find((item) => item.title === 'Practical work');
  assert.equal(practical.status, 'submitted');
  assert.equal(practical.attempts, 2);
  assert.equal(practical.attachment_count, 1);
  const check = admin.data.assessments.find((item) => item.title === 'Knowledge check');
  assert.equal(check.status, null);
  assert.equal(check.score, null);
  const quiz = admin.data.assessments.find((item) => item.title === 'Photos quiz');
  assert.equal(quiz.quiz, true);
  assert.equal(quiz.score, 90);
  assert.deepEqual(quiz.practice_prompts, ['Practice question 2']);
  assert.equal(admin.data.sessions[0].attendees.length, 1);
  assert.equal(admin.data.sessions[0].attendees[0].actualMinutes, 60);
  assert.equal(admin.data.payments.length, 1);
  assert.equal(admin.data.payments[0].amount_cents, 1000);
  assert.equal(admin.data.questions[0].lesson_title, 'Finder');
  assert.equal(admin.data.questions[0].status, 'waiting');
  assert.doesNotMatch(JSON.stringify(admin.data), /private-file-id|Classmate private answer|Classmate private question/);

  const tutor = await profile('tutor');
  assert.equal(tutor.status, 200, tutor.data.message);
  assert.deepEqual(tutor.data.courses.map((course) => course.title), ['MacBook foundations']);
  assert.equal(tutor.data.payments, null);
  assert.equal(tutor.data.courses[0].paid_cents, undefined);
  assert.equal((await profile('tutor', 'other-tutor')).status, 404);
  assert.equal((await profile('tutor', null, 'classmate')).status, 404);
  assert.equal((await profile('student')).status, 403);
});
