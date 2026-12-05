import { AcademyError, transaction } from './database.js';

const columns = 'c.id, c.title, c.slug, c.status, c.description, c.visibility';
const assignedTutor = 'EXISTS (SELECT 1 FROM academy.course_tutors t WHERE t.course_id = c.id AND t.user_id = $1)';
const manages = `(c.created_by = $1 OR ${assignedTutor})`;

const enrolled = `c.status = 'published' AND EXISTS (
  SELECT 1 FROM academy.enrollments e
  WHERE e.course_id = c.id AND e.user_id = $1 AND e.status = 'active'
)`;

function accessRule(role) {
  if (role === 'admin') return 'TRUE';
  if (role === 'tutor') return manages;
  if (role === 'student') return enrolled;
  throw new AcademyError(403, 'Academy access required.');
}

export async function requireCourse(db, actor, courseId, { edit = false, lock = false } = {}) {
  requireUuid(courseId);
  if (edit) editor(actor);
  const rule = accessRule(actor.role);
  const args = actor.role === 'admin' ? [courseId] : [actor.id, courseId];
  const { rows: [course] } = await db.query(
    `SELECT ${columns} FROM academy.courses c WHERE c.id = $${args.length} AND ${rule}${lock ? ' FOR UPDATE' : ''}`,
    args,
  );
  if (!course) throw new AcademyError(404, 'Course not found.');
  return course;
}

export async function listCourses(db, actor) {
  const rule = accessRule(actor.role);
  const args = actor.role === 'admin' ? [] : [actor.id];
  const { rows } = await db.query(
    `SELECT ${columns} FROM academy.courses c WHERE ${rule} ORDER BY c.title, c.id`, args,
  );
  return rows;
}

function courseFields(input) {
  const title = typeof input?.title === 'string' ? input.title.trim() : '';
  const slug = typeof input?.slug === 'string' ? input.slug.trim() : '';
  if (!title || title.length > 160) throw new AcademyError(400, 'Enter a course title of up to 160 characters.');
  if (slug.length > 160 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new AcademyError(400, 'Use lowercase letters, numbers and single hyphens for the course URL.');
  }
  return [title, slug];
}

function editor(actor) {
  if (!['admin', 'tutor'].includes(actor.role)) throw new AcademyError(403, 'Course editing access required.');
}

function audit(client, actor, action, courseId, subjectUserId = null) {
  return client.query('INSERT INTO academy.audit_events (actor_id, action, course_id, subject_user_id) VALUES ($1,$2,$3,$4)',
    [actor.id, action, courseId, subjectUserId]);
}

export async function createCourse(db, actor, input) {
  editor(actor);
  const [title, slug] = courseFields(input);
  return transaction(db, async client => {
    const { rows: [course] } = await client.query(
      'INSERT INTO academy.courses (title, slug, created_by) VALUES ($1,$2,$3) RETURNING id,title,slug,status,description,visibility',
      [title, slug, actor.id],
    );
    await audit(client, actor, 'course.created', course.id);
    return course;
  });
}

function requireUuid(value) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) {
    throw new AcademyError(404, 'Course not found.');
  }
}

export async function setCourseStatus(db, actor, courseId, status) {
  editor(actor);
  requireUuid(courseId);
  if (!['draft', 'published', 'archived'].includes(status)) throw new AcademyError(400, 'Invalid course status.');
  return transaction(db, async client => {
    const { rows: [course] } = await client.query(
      `UPDATE academy.courses c SET status = $3
       WHERE c.id = $2 AND (${manages} OR $4 = 'admin') RETURNING ${columns}`,
      [actor.id, courseId, status, actor.role],
    );
    if (!course) throw new AcademyError(404, 'Course not found.');
    await audit(client, actor, 'course.' + status, courseId);
    return course;
  });
}

export async function addCourseMember(db, actor, courseId, userId, kind) {
  if (actor.role !== 'admin') throw new AcademyError(403, 'Administrator access required.');
  requireUuid(courseId);
  return transaction(db, async client => {
    const course = await client.query('SELECT id FROM academy.courses WHERE id = $1 FOR KEY SHARE', [courseId]);
    if (!course.rows.length) throw new AcademyError(404, 'Course not found.');
    const statements = {
      student: `INSERT INTO academy.enrollments (course_id,user_id,status) VALUES ($1,$2,'active')
        ON CONFLICT (course_id,user_id) DO UPDATE SET status = 'active' WHERE academy.enrollments.status <> 'active'
        RETURNING course_id`,
      tutor: `INSERT INTO academy.course_tutors (course_id,user_id) VALUES ($1,$2)
        ON CONFLICT (course_id,user_id) DO NOTHING RETURNING course_id`,
    };
    const membership = await client.query(statements[kind], [courseId, userId]);
    if (membership.rows.length) await audit(client, actor, kind + '.assigned', courseId, userId);
  });
}

export async function removeCourseMember(db, actor, courseId, userId, kind) {
  if (actor.role !== 'admin') throw new AcademyError(403, 'Administrator access required.');
  return transaction(db, async client => {
    await requireCourse(client, actor, courseId, { edit: true, lock: true });
    const statement = kind === 'student'
      ? "UPDATE academy.enrollments SET status = 'withdrawn' WHERE course_id = $1 AND user_id = $2 AND status <> 'withdrawn' RETURNING user_id"
      : 'DELETE FROM academy.course_tutors WHERE course_id = $1 AND user_id = $2 RETURNING user_id';
    const { rows } = await client.query(statement, [courseId, userId]);
    if (rows.length) await audit(client, actor, kind + '.removed', courseId, userId);
  });
}

export async function updateCourse(db, actor, courseId, input) {
  editor(actor);
  const [title, slug] = courseFields(input);
  const description = input?.description;
  if (typeof description !== 'string' || description.length > 12000) {
    throw new AcademyError(400, 'Enter a course description of up to 12,000 characters.');
  }
  if (!['public', 'private'].includes(input.visibility)) throw new AcademyError(400, 'Choose a valid course visibility.');
  return transaction(db, async client => {
    await requireCourse(client, actor, courseId, { edit: true, lock: true });
    const { rows: [course] } = await client.query(
      `UPDATE academy.courses SET title = $1, slug = $2, description = $3, visibility = $4
       WHERE id = $5 RETURNING id, title, slug, status, description, visibility`,
      [title, slug, description.trim(), input.visibility, courseId],
    );
    await audit(client, actor, 'course.updated', courseId);
    return course;
  });
}
