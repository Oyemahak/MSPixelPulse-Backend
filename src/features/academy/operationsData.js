import { accountAccessState, isProtectedAccount } from '../../lib/accountPolicy.js';
import { AcademyError, transaction } from './database.js';
import { requireCourse } from './courses.js';

const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const roleCourse = `(s.tutor_id = $1 OR EXISTS (
  SELECT 1 FROM academy.courses c
  LEFT JOIN academy.course_tutors t ON t.course_id=c.id AND t.user_id=$1
  WHERE c.id=s.course_id AND (c.created_by=$1 OR t.user_id IS NOT NULL)
))`;

export const enrolledTutor = `(c.created_by=$1 OR EXISTS (
  SELECT 1 FROM academy.course_tutors t WHERE t.course_id=c.id AND t.user_id=$1
)) AND (e.assigned_tutor_id IS NULL OR e.assigned_tutor_id=$1)`;

export function requireAdmin(actor) {
  if (actor.role !== 'admin') throw new AcademyError(403, 'Administrator access required.');
}

export function identifier(value, label) {
  if (typeof value !== 'string' || value.trim() !== value || !value || value.length > 128) {
    throw new AcademyError(400, `Choose a valid ${label}.`);
  }
  return value;
}

export function uuid(value, label) {
  if (typeof value !== 'string' || !uuidPattern.test(value)) {
    throw new AcademyError(404, `${label} not found.`);
  }
  return value;
}

export function option(value, choices, label) {
  if (!choices.includes(value)) throw new AcademyError(400, `Choose a valid ${label}.`);
  return value;
}

export function boundedText(value, max, label, { required = false } = {}) {
  if (typeof value === 'string' && value.length <= max && (!required || value.trim())) return value.trim();
  if (!required && value == null) return '';
  throw new AcademyError(400, `Enter ${label} of up to ${max} characters.`);
}

export function integer(value, from, to, label, { optional = false } = {}) {
  if (optional && value == null) return null;
  if (!Number.isInteger(value) || value < from || value > to) {
    throw new AcademyError(400, `${label} must be between ${from} and ${to}.`);
  }
  return value;
}

export function audit(db, actor, action, courseId, studentId = null) {
  return db.query(
    'INSERT INTO academy.audit_events (actor_id, action, course_id, subject_user_id) VALUES ($1,$2,$3,$4)',
    [actor.id, action, courseId, studentId],
  );
}

function dateTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
    throw new AcademyError(400, 'Choose a class date and time with a timezone.');
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new AcademyError(400, 'Choose a valid class date and time.');
  const year = date.getUTCFullYear();
  if (year < 2020 || year > 2100) throw new AcademyError(400, 'Choose a class date between 2020 and 2100.');
  return date.toISOString();
}

function torontoToday(now = new Date()) {
  const format = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'America/Toronto',
  });
  const parts = Object.fromEntries(format.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function validPaymentDate(date) {
  const valid = typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date);
  if (!valid || date > torontoToday()) throw new AcademyError(400, 'Choose the date the payment was received.');
  return date;
}

export async function usersInRole(users, role) {
  const rows = [];
  for (let page = 1; ; page += 1) {
    const result = await users.list({ filter: { role }, page, limit: 500 });
    rows.push(...result.items);
    if (rows.length >= result.total || result.items.length < 500) return rows;
  }
}

function displayUser(user) {
  return {
    id: String(user._id || user.id), name: user.name || 'Unnamed account', email: user.email,
    role: user.role, active: accountAccessState(user).allowed, protected: isProtectedAccount(user),
  };
}

export async function directory(db, users, actor, type) {
  requireAdmin(actor);
  option(type, ['student', 'tutor'], 'account type');
  const mainRows = await usersInRole(users, type);
  if (type === 'student') return mainRows.map(displayUser);

  const [profiles, admins] = await Promise.all([
    db.query('SELECT user_id, biography, specialties FROM academy.tutor_profiles'),
    usersInRole(users, 'admin'),
  ]);
  const byId = new Map(profiles.rows.map((profile) => [profile.user_id, profile]));
  return [...mainRows, ...admins].map((user) => {
    const base = displayUser(user);
    return { ...base, biography: byId.get(base.id)?.biography || '', specialties: byId.get(base.id)?.specialties || '' };
  });
}

export async function saveTutorProfile(db, users, actor, userId, input) {
  requireAdmin(actor);
  identifier(userId, 'tutor');
  const user = await users.findById(userId, { fresh: true });
  if (!user || !['admin', 'tutor'].includes(user.role)) throw new AcademyError(404, 'Tutor account not found.');
  const biography = boundedText(input?.biography, 2400, 'a biography');
  const specialties = boundedText(input?.specialties, 400, 'specializations');
  await transaction(db, async (client) => {
    await client.query(
      `INSERT INTO academy.tutor_profiles (user_id, biography, specialties) VALUES ($1,$2,$3)
       ON CONFLICT (user_id) DO UPDATE SET biography=EXCLUDED.biography, specialties=EXCLUDED.specialties`,
      [userId, biography, specialties],
    );
    await audit(client, actor, 'tutor.profile_updated', null, userId);
  });
}

export async function requireEnrollment(db, courseId, studentId, { lock = false } = {}) {
  const { rows: [row] } = await db.query(
    `SELECT * FROM academy.enrollments WHERE course_id=$1 AND user_id=$2${lock ? ' FOR UPDATE' : ''}`,
    [courseId, studentId],
  );
  if (!row) throw new AcademyError(404, 'Enrollment not found.');
  return row;
}

export async function requireTutor(db, users, courseId, tutorId) {
  const user = await users.findById(tutorId, { fresh: true });
  if (!accountAccessState(user).allowed || !['admin', 'tutor'].includes(user.role)) {
    throw new AcademyError(400, 'Choose an active tutor or administrator.');
  }
  const { rows: [match] } = await db.query(
    `SELECT id FROM academy.courses c WHERE c.id=$1 AND (c.created_by=$2 OR EXISTS (
       SELECT 1 FROM academy.course_tutors t WHERE t.course_id=c.id AND t.user_id=$2
     ))`,
    [courseId, tutorId],
  );
  if (!match) throw new AcademyError(400, 'Assign the tutor to the course first.');
  return user;
}

function enrollmentSettings(input) {
  const tutorId = input?.tutorId ? identifier(input.tutorId, 'tutor') : null;
  const plannedMinutes = integer(input?.plannedMinutes, 15, 60000, 'Planned training minutes', { optional: true });
  const hourlyRate = integer(input?.hourlyRateCents, 0, 1000000, 'Hourly rate', { optional: true });
  const fixedPrice = integer(input?.fixedPriceCents, 0, 10000000, 'Fixed price', { optional: true });
  if (hourlyRate !== null && fixedPrice !== null) throw new AcademyError(400, 'Choose one pricing method.');
  return { tutorId,plannedMinutes,hourlyRate,fixedPrice };
}

export async function enrollStudent(db,users,actor,input) {
  requireAdmin(actor);
  const courseId = uuid(input?.courseId,'Course');
  const studentId = identifier(input?.studentId,'student');
  const { tutorId,plannedMinutes,hourlyRate,fixedPrice } = enrollmentSettings(input);
  const learner = await users.findById(studentId,{ fresh:true });
  if (!accountAccessState(learner).allowed || learner.role !== 'student') throw new AcademyError(400,'Choose an active student.');
  if (tutorId) {
    const tutor = await users.findById(tutorId,{ fresh:true });
    if (!accountAccessState(tutor).allowed || !['admin','tutor'].includes(tutor.role)) throw new AcademyError(400,'Choose an active tutor.');
  }
  return transaction(db,async (client) => {
    const course = await requireCourse(client,actor,courseId,{ edit:true,lock:true });
    if (course.status === 'archived') throw new AcademyError(409,'Reopen the course before enrolling a student.');
    const saved = await client.query(`INSERT INTO academy.enrollments
      (course_id,user_id,assigned_tutor_id,planned_minutes,hourly_rate_cents,fixed_price_cents)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(course_id,user_id) DO NOTHING RETURNING user_id`,
    [courseId,studentId,tutorId,plannedMinutes,hourlyRate,fixedPrice]);
    if (!saved.rows.length) throw new AcademyError(409,'This student already has an enrollment. Open it to change the details.');
    if (tutorId) await client.query('INSERT INTO academy.course_tutors(course_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[courseId,tutorId]);
    await audit(client,actor,'student.enrolled',courseId,studentId);
    return { courseId,studentId };
  });
}

export async function updateEnrollment(db, users, actor, courseId, studentId, input) {
  requireAdmin(actor);
  identifier(studentId, 'student');
  const { tutorId,plannedMinutes,hourlyRate,fixedPrice } = enrollmentSettings(input);
  await transaction(db, async (client) => {
    await requireCourse(client, actor, courseId, { edit: true, lock: true });
    await requireEnrollment(client, courseId, studentId, { lock: true });
    if (tutorId) await requireTutor(client, users, courseId, tutorId);
    await client.query(
      `UPDATE academy.enrollments SET assigned_tutor_id=$3, planned_minutes=$4, hourly_rate_cents=$5, fixed_price_cents=$6
       WHERE course_id=$1 AND user_id=$2`,
      [courseId, studentId, tutorId, plannedMinutes, hourlyRate, fixedPrice],
    );
    await audit(client, actor, 'enrollment.details_updated', courseId, studentId);
  });
}

export async function enrollments(db, actor, studentId) {
  const scope = actor.role === 'admin' ? 'TRUE' : actor.role === 'student' ? 'e.user_id=$1' : enrolledTutor;
  const values = actor.role === 'admin' ? [] : [actor.id];
  if (studentId !== undefined) values.push(studentId);
  const studentScope = studentId === undefined ? '' : ' AND e.user_id=$' + values.length;
  const { rows } = await db.query(`
    WITH training AS (
      SELECT a.course_id, a.student_id, SUM(a.actual_minutes)::int AS minutes
      FROM academy.session_attendees a
      JOIN academy.sessions s ON s.id=a.session_id
      WHERE a.attendance='present' AND s.state<>'cancelled'
      GROUP BY a.course_id, a.student_id
    ), hourly AS (
      SELECT course_id, student_id, sum(billed_cents)::bigint AS billed
      FROM academy.hourly_session_bills GROUP BY course_id, student_id
    ), receipts AS (
      SELECT course_id, student_id, SUM(amount_cents)::bigint AS paid
      FROM academy.payments WHERE voided_at IS NULL GROUP BY course_id, student_id
    )
    SELECT e.course_id, e.user_id, e.status, e.assigned_tutor_id,
      e.planned_minutes, COALESCE(e.planned_minutes,c.estimated_minutes) AS expected_minutes,
      COALESCE(e.hourly_rate_cents,CASE WHEN e.fixed_price_cents IS NULL THEN c.hourly_rate_cents END) AS hourly_rate_cents,
      e.fixed_price_cents, c.title, c.status AS course_status,
      COALESCE(training.minutes,0) AS completed_minutes,
      COALESCE(hourly.billed,0) AS hourly_billed_cents,
      COALESCE(receipts.paid,0) AS paid_cents,
      (SELECT count(*)::int FROM academy.lesson_progress p JOIN academy.lessons l ON l.id=p.lesson_id
        JOIN academy.modules m ON m.id=l.module_id WHERE p.user_id=e.user_id AND m.course_id=e.course_id) AS completed_lessons,
      (SELECT count(*)::int FROM academy.lessons l JOIN academy.modules m ON m.id=l.module_id
        WHERE m.course_id=e.course_id AND l.released) AS total_lessons
    FROM academy.enrollments e JOIN academy.courses c ON c.id=e.course_id
    LEFT JOIN training ON training.course_id=e.course_id AND training.student_id=e.user_id
    LEFT JOIN hourly ON hourly.course_id=e.course_id AND hourly.student_id=e.user_id
    LEFT JOIN receipts ON receipts.course_id=e.course_id AND receipts.student_id=e.user_id
    WHERE ${scope}${studentScope}
    ORDER BY c.title, e.user_id
  `, values);

  return rows.map(({ hourly_billed_cents: hourlyBilled, ...row }) => {
    if (actor.role === 'tutor') {
      const { hourly_rate_cents: _hourly, fixed_price_cents: _fixed, paid_cents: _paid, ...academic } = row;
      return academic;
    }
    const billed = row.fixed_price_cents !== null
      ? (row.completed_minutes > 0 ? row.fixed_price_cents : 0)
      : Number(hourlyBilled);
    const paid = Number(row.paid_cents);
    return {
      ...row, paid_cents: paid, billed_cents: billed,
      outstanding_cents: Math.max(0, billed - paid), credit_cents: Math.max(0, paid - billed),
    };
  });
}

export async function sessions(db, actor, studentId) {
  const visibility = actor.role === 'admin' ? 'TRUE' : actor.role === 'tutor' ? 's.tutor_id=$1' : `a.student_id=$1
    AND c.status='published' AND EXISTS (
      SELECT 1 FROM academy.enrollments e
      WHERE e.course_id=s.course_id AND e.user_id=$1 AND e.status IN ('active', 'completed')
    )`;
  const values = actor.role === 'admin' ? [] : [actor.id];
  if (studentId !== undefined) values.push(studentId);
  const studentScope = studentId === undefined ? '' : ' AND a.student_id=$' + values.length;
  const { rows } = await db.query(`
    SELECT s.id, s.course_id, s.module_id, s.tutor_id, s.starts_at, s.scheduled_minutes, s.delivery, s.location, s.state,s.recurring_schedule_id,
      c.title, m.title AS module_title,
      jsonb_agg(jsonb_build_object('id', a.student_id, 'attendance', a.attendance, 'actualMinutes', a.actual_minutes)
        ORDER BY a.student_id) AS attendees
    FROM academy.sessions s
    JOIN academy.courses c ON c.id=s.course_id
    LEFT JOIN academy.modules m ON m.id=s.module_id
    JOIN academy.session_attendees a ON a.session_id=s.id
    WHERE ${visibility}${studentScope}
      AND (s.starts_at >= now() - interval '365 days' OR a.attendance <> 'pending')
    GROUP BY s.id, c.title, m.title
    ORDER BY s.starts_at DESC
    LIMIT 1000
  `, values);
  return rows;
}

async function findSession(db, sessionId, { lock = false } = {}) {
  uuid(sessionId, 'Class');
  const { rows: [session] } = await db.query(
    'SELECT * FROM academy.sessions WHERE id=$1' + (lock ? ' FOR UPDATE' : ''),
    [sessionId],
  );
  if (!session) throw new AcademyError(404, 'Class not found.');
  return session;
}

export async function checkSchedule(client, startsAt, minutes, tutorId, studentIds, excludedId) {
  const identities = [...new Set([tutorId, ...studentIds])].sort();
  for (const id of identities) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('academy.schedule.' || $1, 0))", [id]);
  }
  const { rows: [conflict] } = await client.query(
    `SELECT s.id FROM academy.sessions s
     WHERE s.state <> 'cancelled' AND ($5::uuid IS NULL OR s.id<>$5)
       AND tstzrange(s.starts_at, s.starts_at + make_interval(mins => s.scheduled_minutes),'[)')
        && tstzrange($1::timestamptz,$1::timestamptz + make_interval(mins => $2::integer),'[)')
       AND (s.tutor_id=$3 OR EXISTS (
         SELECT 1 FROM academy.session_attendees a WHERE a.session_id=s.id AND a.student_id=ANY($4::text[])
       ))
     LIMIT 1`,
    [startsAt, minutes, tutorId, studentIds, excludedId],
  );
  if (conflict) throw new AcademyError(409, 'The tutor or a student already has a class at that time.');
}

function scheduleFields(body) {
  const startsAt = dateTime(body?.startsAt);
  const duration = integer(body?.scheduledMinutes, 15, 720, 'Class minutes');
  const delivery = option(body?.delivery, ['in_person', 'online'], 'delivery method');
  const location = boundedText(body?.location, 500, 'meeting details');
  if (delivery === 'online' && location && !/^https:\/\/[^\s]+$/.test(location)) {
    throw new AcademyError(400, 'Use an HTTPS meeting link.');
  }
  return { startsAt, duration, delivery, location };
}

export async function createSession(db, users, actor, input) {
  const courseId = uuid(input?.courseId, 'Course');
  const moduleId = input?.moduleId ? uuid(input.moduleId, 'Module') : null;
  const tutorId = identifier(input?.tutorId, 'tutor');
  if (actor.role !== 'admin' && !(actor.role === 'tutor' && actor.id === tutorId)) throw new AcademyError(403,'Teaching access required.');
  const studentIds = Array.isArray(input?.studentIds)
    ? [...new Set(input.studentIds.map((id) => identifier(id, 'student')))].sort()
    : [];
  if (!studentIds.length || studentIds.length > 50) throw new AcademyError(400, 'Select between one and 50 students.');
  const { startsAt, duration, delivery, location } = scheduleFields(input);

  return transaction(db, async (client) => {
    const course = await requireCourse(client, actor, courseId, { edit: true, lock: true });
    if (course.status === 'archived') throw new AcademyError(409, 'This course is archived.');
    await requireTutor(client, users, courseId, tutorId);
    if (moduleId) {
      const module = await client.query('SELECT id FROM academy.modules WHERE id=$1 AND course_id=$2', [moduleId, courseId]);
      if (!module.rows.length) throw new AcademyError(400, 'Choose a module from this course.');
    }
    for (const studentId of studentIds) {
      const enrollment = await requireEnrollment(client, courseId, studentId, { lock: true });
      if (enrollment.status !== 'active' || (enrollment.assigned_tutor_id && enrollment.assigned_tutor_id !== tutorId)) {
        throw new AcademyError(400, 'Every student must have an active enrollment with this tutor.');
      }
    }
    await checkSchedule(client, startsAt, duration, tutorId, studentIds, null);
    const { rows: [row] } = await client.query(
      `INSERT INTO academy.sessions (course_id, module_id, tutor_id, starts_at, scheduled_minutes, delivery, location)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [courseId, moduleId, tutorId, startsAt, duration, delivery, location],
    );
    await client.query(
      'INSERT INTO academy.session_attendees (session_id, course_id, student_id) SELECT $1,$2,unnest($3::text[])',
      [row.id, courseId, studentIds],
    );
    await audit(client, actor, 'session.created', courseId);
    return row;
  });
}

export async function changeSession(db, actor, sessionId, input) {
  const action = option(input?.action, ['reschedule','cancel'], 'class action');
  return transaction(db, async (client) => {
    const session = await findSession(client, sessionId, { lock: true });
    if (actor.role !== 'admin' && !(actor.role === 'tutor' && actor.id === session.tutor_id)) throw new AcademyError(403,'Teaching access required.');
    if (session.state === 'cancelled') throw new AcademyError(409, 'This class is already cancelled.');
    const roster = await client.query('SELECT student_id, attendance FROM academy.session_attendees WHERE session_id=$1', [sessionId]);
    if (roster.rows.some((student) => student.attendance !== 'pending')) {
      throw new AcademyError(409, 'A class with confirmed attendance cannot be moved or cancelled.');
    }
    if (action === 'cancel') {
      await client.query("UPDATE academy.sessions SET state='cancelled' WHERE id=$1", [sessionId]);
    } else {
      const { startsAt, duration, delivery, location } = scheduleFields(input);
      await checkSchedule(client, startsAt, duration, session.tutor_id, roster.rows.map((row) => row.student_id), sessionId);
      await client.query(
        `UPDATE academy.sessions SET state='rescheduled', starts_at=$2, scheduled_minutes=$3, delivery=$4, location=$5
         WHERE id=$1`,
        [sessionId, startsAt, duration, delivery, location],
      );
    }
    await audit(client, actor, action === 'cancel' ? 'session.cancelled' : 'session.rescheduled', session.course_id);
  });
}

export async function recordAttendance(db, actor, sessionId, studentId, input) {
  if (!['admin', 'tutor'].includes(actor.role)) throw new AcademyError(403, 'Teaching access required.');
  identifier(studentId, 'student');
  const outcome = option(input?.attendance, ['present','absent'], 'attendance outcome');
  const minutes = outcome === 'present' ? integer(input?.actualMinutes, 1, 720, 'Teaching minutes') : null;
  return transaction(db, async (client) => {
    const booked = await findSession(client, sessionId);
    await requireCourse(client, actor, booked.course_id, { edit: true, lock: true });
    const session = await findSession(client, sessionId, { lock: true });
    if (actor.role === 'tutor' && session.tutor_id !== actor.id) throw new AcademyError(404, 'Class not found.');
    if (session.state === 'cancelled' || new Date(session.starts_at) > new Date()) {
      throw new AcademyError(409, 'Attendance can only be recorded after the class begins.');
    }
    const { rows: [attendee] } = await client.query(`SELECT a.attendance,a.actual_minutes,
      CASE WHEN e.fixed_price_cents IS NULL THEN coalesce(e.hourly_rate_cents,c.hourly_rate_cents) END AS hourly_rate,
      EXISTS(SELECT 1 FROM academy.payments p WHERE p.session_id=a.session_id AND p.student_id=a.student_id
        AND p.voided_at IS NULL) AS paid
      FROM academy.session_attendees a
      JOIN academy.enrollments e ON e.course_id=a.course_id AND e.user_id=a.student_id
      JOIN academy.courses c ON c.id=a.course_id
      WHERE a.session_id=$1 AND a.student_id=$2`, [sessionId, studentId]);
    if (!attendee) throw new AcademyError(404, 'Student is not booked in this class.');
    if (attendee.paid && (attendee.attendance !== outcome || attendee.actual_minutes !== minutes)) {
      throw new AcademyError(409, 'Void the class payment before changing the recorded attendance or duration.');
    }
    const { rows: [record] } = await client.query(
      `UPDATE academy.session_attendees SET attendance=$3, actual_minutes=$4, confirmed_at=now(), confirmed_by=$5,
        billing_hourly_rate_cents=CASE WHEN $3='present' THEN coalesce(billing_hourly_rate_cents,$6) ELSE NULL END
       WHERE session_id=$1 AND student_id=$2
       RETURNING student_id, attendance, actual_minutes`,
      [sessionId, studentId, outcome, minutes, actor.id, attendee.hourly_rate],
    );
    await audit(client, actor, 'session.attendance_recorded', session.course_id, studentId);
    return record;
  });
}

export async function payments(db, actor, studentId) {
  if (actor.role === 'tutor') throw new AcademyError(403, 'Billing access is restricted.');
  const admin = actor.role === 'admin';
  const values = admin ? [] : [actor.id];
  if (studentId !== undefined) values.push(studentId);
  const studentScope = studentId === undefined ? '' : ' AND p.student_id=$' + values.length;
  const { rows } = await db.query(`
    SELECT p.id, p.course_id, p.student_id, p.session_id, p.amount_cents, p.paid_at, p.method,
      ${admin ? 'p.notes, p.void_reason,' : ''} p.voided_at, c.title
    FROM academy.payments p JOIN academy.courses c ON c.id=p.course_id
    WHERE ${admin ? 'TRUE' : 'p.student_id=$1 AND p.voided_at IS NULL'}${studentScope}
    ORDER BY p.paid_at DESC, p.created_at DESC LIMIT 1000
  `, values);
  return rows;
}

export async function recordPayment(db, actor, body) {
  requireAdmin(actor);
  const id = uuid(body?.id, 'Payment reference');
  const courseId = uuid(body?.courseId, 'Course');
  const studentId = identifier(body?.studentId, 'student');
  const cents = integer(body?.amountCents, 1, 10000000, 'Amount in cents');
  const date = validPaymentDate(body?.paidAt);
  const method = option(body?.method, ['cash','e_transfer','card','other'], 'payment method');
  const notes = boundedText(body?.notes, 500, 'payment notes');

  await transaction(db, async (client) => {
    await requireEnrollment(client, courseId, studentId, { lock: true });
    const inserted = await client.query(
      `INSERT INTO academy.payments (id,course_id,student_id,amount_cents,paid_at,method,notes,recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING RETURNING id`,
      [id, courseId, studentId, cents, date, method, notes, actor.id],
    );
    if (!inserted.rows.length) {
      const existing = await client.query(
        `SELECT id FROM academy.payments
         WHERE id=$1 AND course_id=$2 AND student_id=$3 AND amount_cents=$4 AND paid_at=$5 AND session_id IS NULL
           AND method=$6 AND notes=$7 AND recorded_by=$8`,
        [id, courseId, studentId, cents, date, method, notes, actor.id],
      );
      if (!existing.rows.length) throw new AcademyError(409, 'This payment reference is already in use.');
      return;
    }
    await audit(client, actor, 'payment.recorded', courseId, studentId);
  });
  return { id };
}

export async function voidPayment(db, actor, id, input) {
  requireAdmin(actor);
  uuid(id, 'Payment');
  const reason = boundedText(input?.reason, 500, 'a reason for voiding the payment', { required: true });
  await transaction(db, async (client) => {
    const { rows: [payment] } = await client.query('SELECT session_id FROM academy.payments WHERE id=$1', [id]);
    if (payment?.session_id) await findSession(client, payment.session_id, { lock: true });
    const { rows: [row] } = await client.query(
      `UPDATE academy.payments SET voided_at=now(), voided_by=$2, void_reason=$3
       WHERE id=$1 AND voided_at IS NULL RETURNING course_id, student_id`,
      [id, actor.id, reason],
    );
    if (!row) throw new AcademyError(404, 'Active payment not found.');
    await audit(client, actor, 'payment.voided', row.course_id, row.student_id);
  });
}
