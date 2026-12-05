import { AcademyError, transaction } from './database.js';
import { requireCourse } from './courses.js';
import { audit, boundedText, checkSchedule, identifier, integer, option, requireEnrollment, requireTutor, uuid } from './operationsData.js';

const toronto = 'America/Toronto';
const localDate = (value = new Date()) => new Intl.DateTimeFormat('en-CA', {
  timeZone: toronto, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(value);

function day(value, name) {
  if (value == null || value === '') return null;
  if (!/^20\d\d-\d{2}-\d{2}$/.test(value)) throw new AcademyError(400, 'Choose a valid ' + name + '.');
  const date = new Date(value + 'T12:00:00Z');
  if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0,10) !== value) throw new AcademyError(400, 'Choose a valid ' + name + '.');
  return value;
}

function rule(body) {
  const weekdays = Array.isArray(body?.weekdays) ? [...new Set(body.weekdays)].sort((a,b) => a-b) : [];
  if (!weekdays.length || weekdays.some((value) => !Number.isInteger(value) || value < 0 || value > 6)) {
    throw new AcademyError(400, 'Choose one or more weekdays.');
  }
  const start = day(body.startDate,'first date');
  const time = body.startTime || null;
  if (Boolean(start) !== Boolean(time) || (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
    throw new AcademyError(400,'Enter both the first date and time or leave both blank for a draft.');
  }
  if (start && !weekdays.includes(new Date(start + 'T12:00:00Z').getUTCDay())) {
    throw new AcademyError(400,'The first date must be on a selected weekday.');
  }
  const end = day(body.endDate,'end date');
  if (end && (!start || end < start)) throw new AcademyError(400,'The end date must be on or after the first date.');
  const occurrences = integer(body.occurrences,1,260,'Number of classes',{optional:true});
  if (end && occurrences) throw new AcademyError(400, 'Choose an end date or a number of classes.');
  const interval = integer(body.intervalWeeks,1,12,'Repeat interval');
  const duration = integer(body.scheduledMinutes,15,720,'Class duration');
  const delivery = option(body.delivery,['in_person','online'],'delivery method');
  const location = boundedText(body.location,500,'location');
  if (delivery === 'online' && location && !/^https:\/\/\S+$/.test(location)) throw new AcademyError(400,'Use an HTTPS meeting link.');
  return [weekdays, interval, start, time, end, occurrences, duration, delivery, location];
}

function authorizedRule(actor, tutorId) {
  if (actor.role !== 'admin' && !(actor.role === 'tutor' && actor.id === tutorId)) {
    throw new AcademyError(403, 'Only the assigned tutor or an administrator can manage this schedule.');
  }
}

async function materialize(client, record, { tolerateConflict = false } = {}) {
  if (record.state !== 'active') return;
  const { rows } = await client.query(`
    SELECT slots.day::text, (slots.day + r.start_time) AT TIME ZONE 'America/Toronto' AS starts_at
    FROM academy.recurring_schedules r
    CROSS JOIN LATERAL (
      SELECT dates.day::date, row_number() over (ORDER BY dates.day) AS occurrence
      FROM generate_series(r.start_date::timestamp, least(coalesce(r.end_date,current_date+56),current_date+56)::timestamp,
        interval '1 day') dates(day)
      WHERE extract(dow FROM dates.day)::smallint=ANY(r.weekdays)
        AND ((date_trunc('week',dates.day)::date-date_trunc('week',r.start_date::timestamp)::date)/7) % r.interval_weeks=0
    ) slots
    WHERE r.id=$1 AND (r.occurrences IS NULL OR slots.occurrence<=r.occurrences)
      AND (slots.day+r.start_time) AT TIME ZONE 'America/Toronto'>now()
      AND ((slots.day+r.start_time) AT TIME ZONE 'America/Toronto') AT TIME ZONE 'America/Toronto'=slots.day+r.start_time
      AND NOT EXISTS(SELECT 1 FROM academy.sessions s WHERE s.recurring_schedule_id=r.id AND s.recurrence_date=slots.day
        AND s.recurrence_version=r.version)
    ORDER BY slots.day `, [record.id]);
  let conflict = null;
  for (const slot of rows) {
    try {
      await checkSchedule(client,slot.starts_at,record.scheduled_minutes,record.tutor_id,[record.student_id],null);
    } catch (error) {
      if (!tolerateConflict || error.status !== 409) throw error;
      conflict ??= slot.day;
      continue;
    }
    const { rows: [session] } = await client.query(`
      INSERT INTO academy.sessions(course_id,tutor_id,starts_at,scheduled_minutes,delivery,location,recurring_schedule_id,recurrence_date,recurrence_version)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [record.course_id,record.tutor_id,slot.starts_at,record.scheduled_minutes,record.delivery,record.location,record.id,slot.day,record.version]);
    await client.query('INSERT INTO academy.session_attendees(session_id,course_id,student_id) VALUES($1,$2,$3)',
      [session.id,record.course_id,record.student_id]);
  }
  await client.query('UPDATE academy.recurring_schedules SET next_refresh_date=current_date+1,last_conflict_date=$2 WHERE id=$1',
    [record.id,conflict]);
}

function scope(actor) {
  if (actor.role === 'admin') return ['TRUE', []];
  if (actor.role === 'tutor') return ['r.tutor_id=$1', [actor.id]];
  return ["r.student_id=$1 AND e.status IN ('active','completed') AND c.status='published'", [actor.id]];
}

export async function refreshRecurringClasses(db, actor) {
  const [where, values] = scope(actor);
  const { rows } = await db.query(`
    SELECT r.id,r.course_id FROM academy.recurring_schedules r JOIN academy.courses c ON c.id=r.course_id
    JOIN academy.enrollments e ON e.course_id=r.course_id AND e.user_id=r.student_id
    WHERE ${where} AND r.state='active' AND e.status='active' AND c.status<>'archived'
      AND (e.assigned_tutor_id IS NULL OR e.assigned_tutor_id=r.tutor_id)
      AND coalesce(r.next_refresh_date,current_date)<=current_date ORDER BY r.id LIMIT 30`,values);
  for (const row of rows) await transaction(db, async (client) => {
    await client.query('SELECT id FROM academy.courses WHERE id=$1 FOR UPDATE',[row.course_id]);
    const { rows: [record] } = await client.query(`
      SELECT r.* FROM academy.recurring_schedules r JOIN academy.enrollments e
        ON e.course_id=r.course_id AND e.user_id=r.student_id
      WHERE r.id=$1 AND r.state='active' AND e.status='active' AND (e.assigned_tutor_id IS NULL OR e.assigned_tutor_id=r.tutor_id)
        AND coalesce(r.next_refresh_date,current_date)<=current_date
      FOR UPDATE OF r`,[row.id]);
    if (record) await materialize(client,record,{ tolerateConflict:true });
  });
}

export async function listRecurrences(db, actor) {
  const [where, values] = scope(actor);
  const { rows } = await db.query(`
    SELECT r.*,r.start_date::text,r.start_time::text,r.end_date::text,r.last_conflict_date::text,
      c.title,'America/Toronto' AS timezone FROM academy.recurring_schedules r
    JOIN academy.courses c ON c.id=r.course_id
    JOIN academy.enrollments e ON e.course_id=r.course_id AND e.user_id=r.student_id
    WHERE ${where} ORDER BY r.created_at DESC LIMIT 250`,values);
  return rows;
}

export async function createRecurrence(db, users, actor, body) {
  const tutorId = identifier(body?.tutorId,'tutor');
  authorizedRule(actor,tutorId);
  const courseId = uuid(body?.courseId,'Course');
  const studentId = identifier(body?.studentId,'student');
  const fields = rule(body);
  if (fields[2] && fields[2] < localDate()) throw new AcademyError(400, 'Choose a first class today or later.');
  return transaction(db, async (client) => {
    const course = await requireCourse(client,actor,courseId,{ edit:true,lock:true });
    if (course.status === 'archived') throw new AcademyError(409,'This course is archived.');
    await requireTutor(client,users,courseId,tutorId);
    const enrollment = await requireEnrollment(client,courseId,studentId,{ lock:true });
    if (enrollment.status !== 'active' || (enrollment.assigned_tutor_id && enrollment.assigned_tutor_id !== tutorId)) {
      throw new AcademyError(400,'Choose an active enrollment with this tutor.');
    }
    const existing = await client.query("SELECT id FROM academy.recurring_schedules WHERE course_id=$1 AND student_id=$2 AND state<>'ended'",[courseId,studentId]);
    if (existing.rows.length) throw new AcademyError(409,'This enrollment already has a recurring schedule.');
    const { rows: [record] } = await client.query(`INSERT INTO academy.recurring_schedules
      (course_id,student_id,tutor_id,weekdays,interval_weeks,start_date,start_time,end_date,occurrences,scheduled_minutes,delivery,location,state)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [courseId,studentId,tutorId,...fields,fields[2] ? 'active' : 'draft']);
    await materialize(client,record);
    await audit(client,actor,'recurrence.created',courseId,studentId);
    return { id:record.id,state:record.state };
  });
}

export async function changeRecurrence(db, actor, id, body) {
  uuid(id,'Recurring schedule');
  const action = option(body?.action,['update','pause','resume','end'],'schedule action');
  return transaction(db, async (client) => {
    const { rows: [found] } = await client.query('SELECT course_id,tutor_id FROM academy.recurring_schedules WHERE id=$1',[id]);
    if (!found) throw new AcademyError(404,'Recurring schedule not found.');
    authorizedRule(actor,found.tutor_id);
    const course = await requireCourse(client,actor,found.course_id,{ edit:true,lock:true });
    if (course.status === 'archived') throw new AcademyError(409,'This course is archived.');
    const { rows: [before] } = await client.query('SELECT * FROM academy.recurring_schedules WHERE id=$1 FOR UPDATE',[id]);
    if (before.state === 'ended') throw new AcademyError(409,'This recurring schedule has ended.');
    if (action === 'resume' && before.state !== 'paused') throw new AcademyError(409,'Pause this schedule before resuming it.');
    if (action === 'pause' && before.state !== 'active') throw new AcademyError(409,'Only an active schedule can be paused.');
    const enrollment = await requireEnrollment(client,before.course_id,before.student_id,{lock:true});
    const fields = action === 'update' ? rule(body) : null;
    const state = fields ? (fields[2] ? 'active' : 'draft') : ({ pause:'paused',resume:'active',end:'ended' })[action];
    if (state === 'active' && (enrollment.status !== 'active' ||
      (enrollment.assigned_tutor_id && enrollment.assigned_tutor_id !== before.tutor_id))) {
      throw new AcademyError(409,'Check the active enrollment and tutor before starting the schedule.');
    }
    const version = before.version+1;
    await client.query(`UPDATE academy.sessions s SET state='cancelled' WHERE recurring_schedule_id=$1
      AND starts_at>now() AND state<>'cancelled' AND NOT EXISTS(
        SELECT 1 FROM academy.session_attendees a WHERE a.session_id=s.id AND a.attendance<>'pending')`,[id]);
    const { rows: [record] } = fields ? await client.query(`UPDATE academy.recurring_schedules SET
      weekdays=$2,interval_weeks=$3,start_date=$4,start_time=$5,end_date=$6,occurrences=$7,scheduled_minutes=$8,delivery=$9,location=$10,
      state=$11,version=$12,next_refresh_date=NULL,last_conflict_date=NULL WHERE id=$1 RETURNING *`,[id,...fields,state,version])
      : await client.query(`UPDATE academy.recurring_schedules SET state=$2,version=$3,next_refresh_date=NULL,last_conflict_date=NULL
       WHERE id=$1 RETURNING *`,[id,state,version]);
    await materialize(client,record);
    await audit(client,actor,'recurrence.'+action,before.course_id,before.student_id);
    return { id,state };
  });
}
