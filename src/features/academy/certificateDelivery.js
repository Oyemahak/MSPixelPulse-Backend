import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { accountAccessState } from '../../lib/accountPolicy.js';
import { brandedEmail, mailerStatus, sendMail } from '../../lib/mailer.js';
import { AcademyError, transaction } from './database.js';
import { createCertificatePdf, digitalLifeTutor } from './certificatePdf.js';

const site = 'https://mspixelpulse.com';
const due = "status='pending' AND next_attempt_at<=now() AND (leased_until IS NULL OR leased_until<now())";

const metrics = `CROSS JOIN LATERAL (
  SELECT count(*) FILTER (WHERE quiz.exists)::int AS total_quizzes,
    count(*) FILTER (WHERE quiz.exists AND quiz.submitted_at IS NOT NULL)::int AS completed_quizzes,
    count(*) FILTER (WHERE NOT quiz.exists AND practice.reviewed_at IS NULL)::int AS pending_practice,
    max(greatest(quiz.submitted_at,practice.reviewed_at)) AS last_submission
  FROM academy.assignments a
  CROSS JOIN LATERAL (
    SELECT EXISTS(SELECT 1 FROM academy.assignment_quiz_versions v WHERE v.assignment_id=a.id) AS exists,
      (SELECT min(attempt.submitted_at) FROM academy.assignment_quiz_attempts qa
       JOIN academy.assignment_attempts attempt ON attempt.id=qa.attempt_id
       WHERE qa.assignment_id=a.id AND qa.student_id=e.user_id) AS submitted_at
  ) quiz
  LEFT JOIN LATERAL (
    SELECT min(p.reviewed_at) AS reviewed_at FROM academy.assignment_attempts p
    WHERE p.assignment_id=a.id AND p.student_id=e.user_id AND p.status IN ('graded','completed')
  ) practice ON NOT quiz.exists
  WHERE a.course_id=e.course_id AND a.archived_at IS NULL AND NOT a.optional
) q
CROSS JOIN LATERAL (
  SELECT count(*) FILTER (WHERE p.completed_at IS NULL)::int AS missing,
    max(p.completed_at) AS last_completion
  FROM academy.lessons l JOIN academy.modules m ON m.id=l.module_id
  LEFT JOIN academy.lesson_progress p ON p.lesson_id=l.id AND p.user_id=e.user_id
  WHERE m.course_id=e.course_id AND NOT EXISTS (
    SELECT 1 FROM academy.assignments a WHERE a.course_id=e.course_id AND a.lesson_id=l.id AND a.archived_at IS NULL AND NOT a.optional
  )
) remaining`;

const earned = 'q.total_quizzes>0 AND q.total_quizzes=q.completed_quizzes AND remaining.missing=0 AND (NOT c.require_all_assignments OR q.pending_practice=0)';

export async function queueEarnedCertificate(client, course, studentId) {
  if (!course.certificateEnabled || course.status !== 'published') return false;
  const { rows: [job] } = await client.query(`INSERT INTO academy.certificate_deliveries(course_id,student_id)
    SELECT e.course_id,e.user_id FROM academy.enrollments e JOIN academy.courses c ON c.id=e.course_id ${metrics}
    WHERE e.course_id=$1 AND e.user_id=$2 AND e.status='active' AND ${earned}
      AND NOT EXISTS(SELECT 1 FROM academy.certificates c WHERE c.course_id=e.course_id AND c.student_id=e.user_id)
    ON CONFLICT(course_id,student_id) DO UPDATE SET status='pending',queued_at=now(),next_attempt_at=now()
    WHERE academy.certificate_deliveries.status='cancelled' AND academy.certificate_deliveries.certificate_id IS NULL
    RETURNING course_id`, [course.id, studentId]);
  return Boolean(job);
}

export async function certificateProgress(db, actor) {
  if (actor.role !== 'student') throw new AcademyError(403, 'Student access required.');
  const { rows } = await db.query(`SELECT e.course_id AS "courseId", c.title AS "courseTitle",
    q.completed_quizzes AS "completedQuizzes", q.total_quizzes AS "totalQuizzes",
    issued.id AS "certificateId", delivery.status AS "deliveryStatus", CASE WHEN issued.id IS NOT NULL THEN 'issued'
      WHEN delivery.status='blocked' THEN 'delivery_review'
      WHEN delivery.status='pending' THEN 'processing' ELSE 'review' END AS state
    FROM academy.enrollments e JOIN academy.courses c ON c.id=e.course_id
    ${metrics}
    LEFT JOIN academy.certificates issued ON issued.course_id=e.course_id AND issued.student_id=e.user_id AND issued.revoked_at IS NULL
    LEFT JOIN academy.certificate_deliveries delivery ON delivery.course_id=e.course_id AND delivery.student_id=e.user_id
    WHERE e.user_id=$1 AND e.status IN ('active','completed') AND (issued.id IS NOT NULL OR
      (c.status='published' AND c.certificate_enabled))
    ORDER BY c.title,e.course_id`, [actor.id]);
  return { courses: rows };
}

function certificateEmail(certificate, email, suggestions) {
  const links = suggestions.map(({ title, url }) => ({ label: title, url }));
  const message = brandedEmail({
    eyebrow: 'MSPixelPulse Academy',
    heading: 'You did it!',
    intro: `Congratulations, ${certificate.recipient_name}! You completed ${certificate.course_title}. Your certificate is attached. Take a moment to celebrate what you can do now.`,
    button: { label: 'My certificates', url: site + '/student/certificates' },
    links: links.length ? { heading: 'Keep learning', items: links } : undefined,
    footer: 'MSPixelPulse Academy',
  });
  return { ...message, to: email, subject: 'You earned your Academy certificate!',
    attachments: [{ filename: certificate.number + '.pdf', content: Buffer.from(certificate.pdf).toString('base64'), content_type: 'application/pdf' }],
    idempotencyKey: 'academy-certificate/' + certificate.id };
}

async function readOrIssue(db, job, student, users) {
  return transaction(db, async (client) => {
    const values = [job.course_id, job.student_id];
    // Course and enrollment lock order matches manual certificate issuance.
    const { rows: [course] } = await client.query(`SELECT c.title,c.slug,c.certificate_enabled,c.status,
      e.status AS enrollment_status,e.assigned_tutor_id
      FROM academy.courses c JOIN academy.enrollments e ON e.course_id=c.id
      WHERE c.id=$1 AND e.user_id=$2 FOR UPDATE OF c,e`, values);
    if (!course?.certificate_enabled || course.status !== 'published' || !['active','completed'].includes(course.enrollment_status)) return null;

    if (job.certificate_id) {
      const { rows: [issued] } = await client.query('SELECT * FROM academy.certificates WHERE id=$1 AND revoked_at IS NULL', [job.certificate_id]);
      return issued;
    }
    const { rows: [previous] } = await client.query('SELECT id FROM academy.certificates WHERE course_id=$1 AND student_id=$2 LIMIT 1', values);
    if (previous) return null; // Keep existing and revoked certificates under their original issuing workflow.

    const { rows: [completion] } = await client.query(`SELECT (greatest(q.last_submission,remaining.last_completion)
      AT TIME ZONE 'America/Toronto')::date::text AS finished,q.total_quizzes,
      coalesce((SELECT sum(a.actual_minutes)::int FROM academy.session_attendees a JOIN academy.sessions s ON s.id=a.session_id
        WHERE a.course_id=$1 AND a.student_id=$2 AND a.attendance='present' AND s.state<>'cancelled'),0) AS delivered
      FROM academy.enrollments e JOIN academy.courses c ON c.id=e.course_id ${metrics}
      WHERE e.course_id=$1 AND e.user_id=$2 AND ${earned}`, values);
    if (!completion) return null;
    const { rows: [signature] } = await client.query(`SELECT signer_name AS "signerName",signer_title AS "signerTitle",
      signature_png AS "signaturePng" FROM academy.certificate_template WHERE singleton=$1`, [true]);
    const id = randomUUID();
    const code = randomBytes(16).toString('hex');
    const number = 'MSPA-' + id.slice(0, 13).replace('-', '').toUpperCase();
    const assigned = course.assigned_tutor_id ? await users.findById(course.assigned_tutor_id, { fresh: true }) : null;
    const assignedName = ['admin','tutor'].includes(assigned?.role) && typeof assigned.name === 'string' ? assigned.name.trim() : '';
    const tutorName = assignedName || (course.slug === 'digital-life-mastery' ? digitalLifeTutor : 'MSPixelPulse Academy');
    const info = { recipientName: student.name, courseTitle: course.title, tutorName, quizCount: completion.total_quizzes,
      completedMinutes: completion.delivered, completedAt: completion.finished, number, completionMethod: 'quiz',
      verificationUrl: site + '/academy/verify?code=' + code };
    const pdf = await createCertificatePdf(info, signature);
    const { rows: [issued] } = await client.query(`INSERT INTO academy.certificates(
      id,number,verification_code,course_id,student_id,recipient_name,course_title,tutor_name,completed_minutes,
      completed_at,issued_by,pdf,completion_method)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'academy-automation',$11,'quiz')
      RETURNING id,number,recipient_name,course_title,pdf`,
    [id, number, code, ...values, info.recipientName, info.courseTitle, info.tutorName, info.completedMinutes, info.completedAt, pdf]);
    await client.query('UPDATE academy.certificate_deliveries SET certificate_id=$3 WHERE course_id=$1 AND student_id=$2', [...values, id]);
    await client.query(`INSERT INTO academy.audit_events(actor_id,course_id,subject_user_id,action)
      VALUES('academy-automation',$1,$2,'certificate.auto_issued')`, values);
    return issued;
  });
}

async function suggestedCourses(db, job) {
  const previousIds = (job.suggestions ?? []).map(({ id }) => id);
  const { rows } = await db.query(`SELECT c.id,c.title FROM academy.courses c JOIN academy.enrollments e ON e.course_id=c.id
    WHERE e.user_id=$2 AND e.status='active' AND c.status='published' AND c.visibility='public' AND c.id<>$1
    AND ($3::uuid[] IS NULL OR c.id=ANY($3::uuid[])) AND NOT EXISTS (
      SELECT 1 FROM academy.certificates issued WHERE issued.course_id=c.id AND issued.student_id=e.user_id AND issued.revoked_at IS NULL
    ) ORDER BY c.title,c.id LIMIT 3`, [job.course_id, job.student_id, job.suggestions ? previousIds : null]);
  return rows.map(({ id, title }) => ({ id, title, url: site + '/student/learning?course=' + id }));
}

export function certificateDelivery(users, mail = sendMail) {
  const emailConfigured = () => mail !== sendMail || mailerStatus().configured;

  async function deliver(db, courseId, studentId) {
    const lease = randomUUID();
    const ids = [courseId, studentId, lease];
    const { rows: [job] } = await db.query(`UPDATE academy.certificate_deliveries
      SET lease_token=$3,leased_until=now()+interval '3 minutes'
      WHERE course_id=$1 AND student_id=$2 AND ${due} RETURNING *`, ids);
    if (!job) return;
    const finish = (status, providerId = null) => db.query(`UPDATE academy.certificate_deliveries
      SET status=$4,provider_id=$5,sent_at=CASE WHEN $4='sent' THEN now() END,
        next_attempt_at=now()+interval '5 minutes',lease_token=NULL,leased_until=NULL
      WHERE course_id=$1 AND student_id=$2 AND lease_token=$3`, [...ids, status, providerId]);
    try {
      const student = await users.findById(studentId, { fresh: true });
      if (student?.role !== 'student' || !accountAccessState(student).allowed) return await finish('cancelled');
      const certificate = await readOrIssue(db, job, student, users);
      if (!certificate) return await finish('cancelled');
      const email = typeof student.email === 'string' ? student.email.trim() : '';
      if (!emailConfigured()) return await finish('pending');
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || (job.recipient_email && job.recipient_email !== email) ||
          (job.first_send_at && new Date(job.first_send_at).getTime() < Date.now() - 23 * 60 * 60 * 1000)) {
        return await finish('blocked');
      }
      const eligibleSuggestions = await suggestedCourses(db, job);
      if (job.suggestions && eligibleSuggestions.length !== job.suggestions.length) return await finish('blocked');
      const suggestions = job.suggestions ?? eligibleSuggestions;
      await db.query(`UPDATE academy.certificate_deliveries
        SET recipient_email=$4,suggestions=$5,first_send_at=coalesce(first_send_at,now())
        WHERE course_id=$1 AND student_id=$2 AND lease_token=$3`, [...ids, email, JSON.stringify(suggestions)]);
      const message = certificateEmail(certificate, email, suggestions);
      let result;
      try {
        result = await mail(message);
      } catch (error) {
        if (error.status && error.status < 500 && error.status !== 429) throw error;
        await delay(650);
        result = await mail(message); // The same provider key protects against ambiguous timeouts.
      }
      await finish('sent', result?.id ?? null);
    } catch (error) {
      await finish(error.status && error.status < 500 && error.status !== 429 ? 'blocked' : 'pending');
      console.warn('Academy certificate delivery will require another check.', { code: error.code, status: error.status });
    }
  }

  async function start(db, courseId, studentId) {
    const run = deliver(db, courseId, studentId).catch(() => console.warn('Academy certificate delivery is temporarily unavailable.'));
    try {
      const context = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
      if (typeof context?.waitUntil === 'function') {
        context.waitUntil(run);
        return;
      }
    } catch {
      // The queued job can still be attempted within this request.
    }
    await run;
  }

  return {
    start,
    async retryStudent(db, studentId) {
      const { rows } = await db.query(`SELECT course_id FROM academy.certificate_deliveries WHERE student_id=$1 AND ${due}
        ORDER BY next_attempt_at LIMIT 1`, [studentId]);
      if (rows.length) await start(db, rows[0].course_id, studentId);
    },
  };
}
