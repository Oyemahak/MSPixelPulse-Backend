import { randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { AcademyError, academyDatabase, transaction } from './database.js';
import { requireCourse } from './courses.js';
import { requireLesson } from './content.js';
import { createCertificatePdf, sampleCertificate } from './certificatePdf.js';
import { certificateProgress } from './certificateDelivery.js';
import { sessionPayments, updateSessionPayment } from './sessionPayments.js';
import { changeRecurrence, createRecurrence, listRecurrences, refreshRecurringClasses } from './recurrences.js';
import { calendarStatus, syncCalendarSession } from './academyCalendar.js';
import {
  audit, boundedText, changeSession, createSession, directory, enrollStudent, enrollments, payments, recordAttendance,
  recordPayment, requireAdmin, requireEnrollment, saveTutorProfile, sessions, updateEnrollment, uuid, voidPayment,
} from './operationsData.js';

const publicCertificateFields = 'number,course_title,completed_minutes,completed_at,revoked_at,completion_method';

export function publicCertificateRouter(database = academyDatabase) {
  const router = Router();
  router.get('/certificates/verify/:code', async (req, res, next) => {
    if (!/^[\da-f]{32}$/.test(req.params.code)) return res.status(404).json({ message: 'Certificate not found.' });
    try {
      const { rows: [certificate] } = await database().query(
        'SELECT ' + publicCertificateFields + ' FROM academy.certificates WHERE verification_code=$1', [req.params.code]);
      res.set('Cache-Control', 'private, no-store').set('X-Robots-Tag', 'noindex');
      if (!certificate) return res.status(404).json({ message: 'Certificate not found.' });
      return res.json({ certificate });
    } catch (error) {
      return next(error);
    }
  });
  return router;
}

async function overview(db, users, actor) {
  const all = await enrollments(db, actor);
  const calendar = await sessions(db, actor);
  const upcoming = calendar.filter((item) => item.state !== 'cancelled' && new Date(item.starts_at) > new Date());
  const view = { enrollments: all, upcoming: upcoming.slice(0, 6) };
  if (actor.role !== 'admin') return view;
  const [students, tutors, counts] = await Promise.all([
    directory(db, users, actor, 'student'), directory(db, users, actor, 'tutor'),
    db.query(`SELECT
      (SELECT count(*)::int FROM academy.courses WHERE status='published') AS courses,
      (SELECT count(*)::int FROM academy.assignment_attempts WHERE status='submitted') AS reviews,
      (SELECT count(*)::int FROM academy.certificates WHERE revoked_at IS NULL) AS certificates`),
  ]);
  return { ...view, totals: {
    students: students.length, activeStudents: students.filter((user) => user.active).length,
    tutors: tutors.filter((user) => user.role === 'tutor' || user.biography || user.specialties).length,
    enrollments: all.filter((item) => item.status !== 'withdrawn').length, upcoming: upcoming.length,
    hours: Math.round(all.reduce((sum, item) => sum + item.completed_minutes, 0) / 60 * 100) / 100,
    received: all.reduce((sum, item) => sum + item.paid_cents, 0),
    outstanding: all.reduce((sum, item) => sum + item.outstanding_cents, 0), ...counts.rows[0],
  } };
}

async function certificates(db, actor) {
  const { rows } = await db.query(
    `SELECT id,recipient_name,tutor_name,issued_at,course_id,${publicCertificateFields},
       (SELECT d.status FROM academy.certificate_deliveries d WHERE d.certificate_id=c.id) AS email_delivery_status
     FROM academy.certificates c WHERE ${actor.role === 'admin' ? 'TRUE' : 'student_id=$1 AND revoked_at IS NULL'} ORDER BY issued_at DESC`,
    actor.role === 'admin' ? [] : [actor.id]);
  return rows;
}

async function saveTemplate(db, actor, input) {
  requireAdmin(actor);
  const name = boundedText(input?.signerName, 120, 'signer name', { required: true });
  const title = boundedText(input?.signerTitle, 80, 'signer title', { required: true });
  if (typeof input?.signature !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(input.signature) || input.signature.length > 333360) {
    throw new AcademyError(400, 'Choose a PNG signature up to 250 KB.');
  }
  const png = Buffer.from(input.signature.split(',')[1], 'base64');
  if (png.length > 250000 || png.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' ||
      png.length < 24 || png.readUInt32BE(16) > 1400 || png.readUInt32BE(20) > 600) {
    throw new AcademyError(400, 'Choose a PNG signature no larger than 1400 × 600 pixels and 250 KB.');
  }
  try { await createCertificatePdf(sampleCertificate, { signerName: name, signerTitle: title, signaturePng: png }); }
  catch { throw new AcademyError(400, 'The signature PNG could not be opened.'); }
  await transaction(db, async (client) => {
    await client.query(
      `INSERT INTO academy.certificate_template(signer_name,signer_title,signature_png,updated_by) VALUES($1,$2,$3,$4)
       ON CONFLICT(singleton) DO UPDATE SET signer_name=excluded.signer_name,signer_title=excluded.signer_title,
       signature_png=excluded.signature_png,updated_at=now(),updated_by=excluded.updated_by`, [name, title, png, actor.id]);
    await audit(client, actor, 'certificate.template_updated', null);
  });
}

async function issueCertificate(db, users, actor, body) {
  requireAdmin(actor);
  const { courseId, studentId } = body ?? {};
  const student = await users.findById(studentId, { fresh: true });
  if (!student || student.role !== 'student') throw new AcademyError(404, 'Student account not found.');
  return transaction(db, async (client) => {
    const course = await requireCourse(client, actor, courseId, { edit: true, lock: true });
    const enrollment = await requireEnrollment(client, courseId, studentId, { lock: true });
    if (!course.certificateEnabled) throw new AcademyError(409, 'Certificates are disabled for this course.');
    if (enrollment.status === 'withdrawn') throw new AcademyError(409, 'The enrollment has ended.');
    const { rows: [prior] } = await client.query(
      'SELECT id FROM academy.certificates WHERE course_id=$1 AND student_id=$2 ORDER BY issued_at DESC LIMIT 1', [courseId, studentId]);
    const { rows: [requirements] } = await client.query(`SELECT
      coalesce(e.planned_minutes,c.estimated_minutes) AS planned,
      EXISTS(SELECT 1 FROM academy.assignments a WHERE a.course_id=$1 AND EXISTS (
        SELECT 1 FROM academy.assignment_quiz_versions q WHERE q.assignment_id=a.id)) AS has_quizzes,
      coalesce((SELECT sum(a.actual_minutes)::int FROM academy.session_attendees a JOIN academy.sessions s ON s.id=a.session_id
      WHERE a.course_id=$1 AND a.student_id=$2 AND a.attendance='present' AND s.state<>'cancelled'),0) AS delivered,
      (SELECT count(*)::int FROM academy.lessons l JOIN academy.modules m ON m.id=l.module_id WHERE m.course_id=$1) AS lessons,
      (SELECT count(*)::int FROM academy.lessons l JOIN academy.modules m ON m.id=l.module_id WHERE m.course_id=$1 AND NOT EXISTS (
        SELECT 1 FROM academy.lesson_progress p WHERE p.lesson_id=l.id AND p.user_id=$2)) AS lessons_missing,
      (SELECT count(*)::int FROM academy.assignments a WHERE a.course_id=$1 AND NOT EXISTS (
        SELECT 1 FROM academy.assignment_attempts p WHERE p.assignment_id=a.id AND p.student_id=$2 AND p.status IN ('graded','completed'))) AS work_missing,
      (SELECT max(a.confirmed_at)::date::text FROM academy.session_attendees a WHERE a.course_id=$1 AND a.student_id=$2 AND a.attendance='present') AS finished
      FROM academy.enrollments e JOIN academy.courses c ON c.id=e.course_id WHERE e.course_id=$1 AND e.user_id=$2`, [courseId,studentId]);
    if (requirements.has_quizzes && !prior) {
      throw new AcademyError(409, 'This course issues its first certificate automatically after the student finishes.');
    }
    if (!requirements.planned || requirements.delivered < requirements.planned || requirements.lessons < 1 ||
      (course.requireAllLessons && requirements.lessons_missing) || (course.requireAllAssignments && requirements.work_missing) || !requirements.finished) {
      throw new AcademyError(409, 'Record the required training hours, lesson progress and practical work before issuing a certificate.');
    }
    const { rows: [template] } = await client.query('SELECT * FROM academy.certificate_template WHERE singleton=true');
    if (!template) throw new AcademyError(409, 'Set an authorized signature in Academy settings.');
    const tutor = await users.findById(enrollment.assigned_tutor_id || actor.id);
    const id = randomUUID();
    const code = randomBytes(16).toString('hex');
    const number = 'MSPA-' + id.slice(0, 13).replace('-', '').toUpperCase();
    const certificate = { recipientName: student.name, courseTitle: course.title, tutorName: tutor?.name || 'MSPixelPulse Academy',
      completedMinutes: requirements.delivered, completedAt: requirements.finished, number,
      verificationUrl: 'https://mspixelpulse.com/academy/verify?code=' + code };
    const bytes = await createCertificatePdf(certificate, {
      signerName: template.signer_name, signerTitle: template.signer_title, signaturePng: template.signature_png,
    }).catch(() => { throw new AcademyError(422, 'The certificate contains text the PDF font cannot print.'); });
    await client.query(`INSERT INTO academy.certificates(id,number,verification_code,course_id,student_id,recipient_name,course_title,
      tutor_name,completed_minutes,completed_at,issued_by,pdf,replaced_certificate_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [id, number, code, courseId, studentId, student.name, course.title, certificate.tutorName,
      certificate.completedMinutes, certificate.completedAt, actor.id, bytes, prior?.id ?? null]);
    await audit(client, actor, 'certificate.issued', courseId, studentId);
    return { id, number };
  });
}

export function registerOperations(router, database, handle, users, delivery) {
  const read = (path, fn) => router.get('/operations' + path, handle(async (req, res) => {
    res.json(await fn(database(), req.academyActor, req));
  }));
  const write = (method, path, fn, status = 200) => router[method]('/operations' + path, handle(async (req, res) => {
    res.status(status).json((await fn(database(), req.academyActor, req)) ?? { ok: true });
  }));
  read('/overview', (db, actor) => overview(db, users, actor));
  read('/directory/:role', (db, actor, req) => directory(db, users, actor, req.params.role));
  write('put', '/tutors/:id', (db, actor, req) => saveTutorProfile(db, users, actor, req.params.id, req.body));
  read('/enrollments', async (db,actor) => {
    const rows = await enrollments(db,actor);
    if (actor.role !== 'tutor') return rows;
    const ids = [...new Set(rows.map(({user_id}) => user_id))];
    const people = new Map(await Promise.all(ids.map(async (id) => {
      const user = await users.findById(id);
      return [id,user?.name || 'Student'];
    })));
    return rows.map((row) => ({ ...row,student_name:people.get(row.user_id) }));
  });
  write('post', '/enrollments', (db,actor,req) => enrollStudent(db,users,actor,req.body),201);
  write('put', '/enrollments/:courseId/:studentId', (db, actor, req) => updateEnrollment(db, users, actor, req.params.courseId, req.params.studentId, req.body));
  read('/sessions', async (db, actor) => {
    await refreshRecurringClasses(db, actor);
    return sessions(db, actor);
  });
  read('/recurrences', listRecurrences);
  read('/calendar-status', calendarStatus);
  write('post', '/recurrences', (db, actor, req) => createRecurrence(db,users,actor,req.body), 201);
  write('patch', '/recurrences/:id', (db, actor, req) => changeRecurrence(db,actor,req.params.id,req.body));
  write('post', '/sessions/:id/calendar-sync', (db,actor,req) => syncCalendarSession(db,actor,req.params.id));
  write('post', '/sessions', (db, actor, req) => createSession(db, users, actor, req.body), 201);
  write('patch', '/sessions/:id', (db, actor, req) => changeSession(db, actor, req.params.id, req.body));
  write('put', '/sessions/:id/attendance/:studentId', (db, actor, req) => recordAttendance(db, actor, req.params.id, req.params.studentId, req.body));
  read('/questions', async (db, actor) => {
    const admin = actor.role === 'admin';
    const scope = admin ? 'TRUE' : actor.role === 'student' ? 'q.student_id=$1' :
      `(c.created_by=$1 OR EXISTS(SELECT 1 FROM academy.course_tutors t WHERE t.course_id=c.id AND t.user_id=$1))
       AND (e.assigned_tutor_id IS NULL OR e.assigned_tutor_id=$1)`;
    return (await db.query(`SELECT q.*,c.title FROM academy.course_questions q JOIN academy.courses c ON c.id=q.course_id
       JOIN academy.enrollments e ON e.course_id=q.course_id AND e.user_id=q.student_id
       WHERE ${scope} ORDER BY q.asked_at DESC LIMIT 250`, admin ? [] : [actor.id])).rows;
  });
  write('post', '/questions', async (db, actor, req) => {
    if (actor.role !== 'student') throw new AcademyError(403,'Student access required.');
    const courseId = req.body?.courseId;
    const text = boundedText(req.body?.question,2000,'your question',{ required:true });
    return transaction(db, async (client) => {
      await requireCourse(client,actor,courseId,{ lock:true });
      const { rows: [saved] } = await client.query(
        'INSERT INTO academy.course_questions(course_id,student_id,question) VALUES($1,$2,$3) RETURNING id', [courseId,actor.id,text]);
      return saved;
    });
  }, 201);
  write('put', '/questions/:id', async (db, actor, req) => {
    if (actor.role === 'student') throw new AcademyError(403,'Tutor access required.');
    const id = uuid(req.params.id,'Question');
    const answer = boundedText(req.body?.answer,3000,'your reply',{ required:true });
    return transaction(db, async (client) => {
      const { rows: [question] } = await client.query(
        'SELECT q.course_id,q.student_id,e.assigned_tutor_id FROM academy.course_questions q JOIN academy.enrollments e ON e.course_id=q.course_id AND e.user_id=q.student_id WHERE q.id=$1',
        [id]);
      if (!question || (actor.role === 'tutor' && question.assigned_tutor_id && question.assigned_tutor_id !== actor.id)) {
        throw new AcademyError(404,'Question not found.');
      }
      await requireCourse(client,actor,question.course_id,{ edit:true,lock:true });
      await client.query('UPDATE academy.course_questions SET answer=$2,answered_at=now(),answered_by=$3 WHERE id=$1',[id,answer,actor.id]);
    });
  });
  read('/payments', payments);
  read('/session-payments', sessionPayments);
  write('put', '/session-payments/:sessionId/:studentId',
    (db, actor, req) => updateSessionPayment(db, actor, req.params.sessionId, req.params.studentId, req.body));
  write('post', '/payments', (db, actor, req) => recordPayment(db, actor, req.body), 201);
  write('patch', '/payments/:id/void', (db, actor, req) => voidPayment(db, actor, req.params.id, req.body));
  read('/certificates', certificates);
  read('/certificate-progress', async (db, actor) => {
    if (actor.role === 'student') await delivery.retryStudent(db, actor.id);
    return certificateProgress(db, actor);
  });
  write('post', '/certificates', (db, actor, req) => issueCertificate(db, users, actor, req.body), 201);
  write('patch', '/certificates/:id/revoke', (db, actor, req) => {
    requireAdmin(actor);
    const id = uuid(req.params.id, 'Certificate');
    const reason = boundedText(req.body?.reason, 500, 'revocation reason', { required: true });
    return transaction(db, async (client) => {
      const { rows: [certificate] } = await client.query(
        `UPDATE academy.certificates SET revoked_at=now(),revoked_by=$2,revoke_reason=$3
         WHERE id=$1 AND revoked_at IS NULL RETURNING course_id,student_id`, [id, actor.id, reason]);
      if (!certificate) throw new AcademyError(404, 'Active certificate not found.');
      await audit(client, actor, 'certificate.revoked', certificate.course_id, certificate.student_id);
    });
  });
  write('put', '/certificate-template', (db, actor, req) => saveTemplate(db, actor, req.body));
  router.get('/operations/certificate-sample', handle(async (req, res) => {
    const actor = req.academyActor;
    if (!['student','admin'].includes(actor.role)) throw new AcademyError(403, 'Certificate access required.');
    res.type('application/pdf').set('Content-Disposition','inline').send(await createCertificatePdf(sampleCertificate));
  }));
  for (const mode of ['preview','download']) router.get('/operations/certificates/:id/' + mode, handle(async (req, res) => {
    const actor = req.academyActor;
    const id = uuid(req.params.id, 'Certificate');
    const staff = actor.role === 'admin';
    const { rows: [certificate] } = await database().query(
      'SELECT number,pdf FROM academy.certificates WHERE id=$1' + (staff ? '' : ' AND student_id=$2 AND revoked_at IS NULL'),
      staff ? [id] : [id, actor.id]);
    if (!certificate) throw new AcademyError(404, 'Certificate not found.');
    res.type('application/pdf').set('Content-Disposition', mode === 'download' ? 'attachment' : 'inline').send(Buffer.from(certificate.pdf));
  }));
  router.get('/courses/:courseId/lessons/:lessonId/teaching-notes', handle(async (req, res) => {
    const db = database();
    const { courseId, lessonId } = req.params;
    await requireCourse(db, req.academyActor, courseId, { edit: true });
    await requireLesson(db, courseId, lessonId);
    const { rows: [notes] } = await db.query('SELECT notes,criteria,quiz,revision_script FROM academy.lesson_teaching_notes WHERE lesson_id=$1', [lessonId]);
    res.json({ notes: notes ?? null });
  }));
}
