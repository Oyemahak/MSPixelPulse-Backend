import { AcademyError, transaction } from './database.js';
import { randomUUID } from 'node:crypto';
import { academyRichField, httpsAcademyUrl } from './richText.js';
import { progressionModes } from './progression.js';

const columns = 'c.id, c.title, c.slug, c.status, c.quiz_feedback AS "quizFeedback", c.learning_mode AS "learningMode", c.description, c.description_html AS "descriptionHtml", c.visibility, c.cover_url AS "coverUrl", c.require_all_lessons AS "requireAllLessons", c.require_all_assignments AS "requireAllAssignments", c.certificate_enabled AS "certificateEnabled", c.progression_mode AS "progressionMode"';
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
  const description = academyRichField(input, 'description', 12000, { required: false });
  return transaction(db, async client => {
    const { rows: [course] } = await client.query(
      `INSERT INTO academy.courses AS c (title, slug, created_by, description, description_html)
       VALUES ($1,$2,$3,$4,$5) RETURNING ${columns}`,
      [title, slug, actor.id, description.text, description.html],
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
  const description = academyRichField(input, 'description', 12000, { required: false });
  const cover = input?.coverUrl ? httpsAcademyUrl(input.coverUrl) : null;
  const mode = input?.progressionMode;
  if (mode !== undefined && !progressionModes.includes(mode)) throw new AcademyError(400, 'Choose a valid learning progression rule.');
  const quizFeedback = input?.quizFeedback;
  if (quizFeedback !== undefined && !['scored', 'completion'].includes(quizFeedback)) throw new AcademyError(400, 'Choose how quiz results are shown.');
  const learningMode = input?.learningMode;
  if (learningMode !== undefined && !['standard', 'guided'].includes(learningMode)) throw new AcademyError(400, 'Choose a learning experience.');
  if (input?.coverUrl && !cover) throw new AcademyError(400, 'Use a complete HTTPS cover image address.');
  if (!['public', 'private'].includes(input.visibility)) throw new AcademyError(400, 'Choose a valid course visibility.');
  return transaction(db, async client => {
    await requireCourse(client, actor, courseId, { edit: true, lock: true });
    const { rows: [course] } = await client.query(
      `UPDATE academy.courses c SET title=$1,slug=$2,description=$3,description_html=$4,visibility=$5,
       cover_url=CASE WHEN $7 THEN $8 ELSE cover_url END,require_all_lessons=coalesce($9,require_all_lessons),
       require_all_assignments=coalesce($10,require_all_assignments),certificate_enabled=coalesce($11,certificate_enabled),
       progression_mode=coalesce($12,progression_mode),quiz_feedback=coalesce($13,quiz_feedback),
       learning_mode=coalesce($14,learning_mode)
       WHERE id=$6 RETURNING ${columns}`,
      [title, slug, description.text, description.html, input.visibility, courseId, Object.hasOwn(input,'coverUrl'), cover,
        ...['requireAllLessons','requireAllAssignments','certificateEnabled'].map((key) => typeof input[key] === 'boolean' ? input[key] : null),
        mode ?? null, quizFeedback ?? null, learningMode ?? null],
    );
    await audit(client, actor, 'course.updated', courseId);
    return course;
  });
}

export async function duplicateCourse(db, actor, courseId) {
  return transaction(db, async (client) => {
    const original = await requireCourse(client, actor, courseId, { edit: true, lock: true });
    const { rows: [course] } = await client.query(
      `INSERT INTO academy.courses AS c(title,slug,description,description_html,estimated_minutes,cover_url,
        require_all_lessons,require_all_assignments,certificate_enabled,created_by,progression_mode,learning_mode,quiz_feedback)
      SELECT $2,$3,description,description_html,estimated_minutes,cover_url,require_all_lessons,require_all_assignments,certificate_enabled,$4,progression_mode,
        learning_mode,quiz_feedback
      FROM academy.courses WHERE id=$1 RETURNING ${columns}`,
      [courseId, original.title.slice(0, 153) + ' · Copy', original.slug.slice(0, 143).replace(/-$/, '') + '-copy-' + randomUUID().slice(0, 8), actor.id]);
    const { rows: modules } = await client.query('SELECT * FROM academy.modules WHERE course_id=$1 ORDER BY position', [courseId]);
    const lessonsById = new Map();
    for (const module of modules) {
      const { rows: [unit] } = await client.query(
        'INSERT INTO academy.modules(course_id,position,title,description,description_html,estimated_minutes) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
        [course.id,module.position,module.title,module.description,module.description_html,module.estimated_minutes]);
      const { rows: lessons } = await client.query('SELECT * FROM academy.lessons WHERE module_id=$1', [module.id]);
      for (const lesson of lessons) {
        const { rows: [copy] } = await client.query(
          `INSERT INTO academy.lessons(module_id,position,title,instructions,instructions_html,released,completion_message)
           VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [unit.id,lesson.position,lesson.title,lesson.instructions,lesson.instructions_html,lesson.released,lesson.completion_message]);
        lessonsById.set(lesson.id,copy.id);
        await client.query(`INSERT INTO academy.lesson_teaching_notes(lesson_id,notes,criteria,quiz,revision_script)
          SELECT $2,notes,criteria,quiz,revision_script FROM academy.lesson_teaching_notes WHERE lesson_id=$1`, [lesson.id,copy.id]);
      }
    }
    const { rows: assignments } = await client.query('SELECT * FROM academy.assignments WHERE course_id=$1', [courseId]);
    for (const assignment of assignments) {
      const { rows: [copy] } = await client.query(
        'INSERT INTO academy.assignments(course_id,lesson_id,title,instructions,instructions_html,max_marks) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
        [course.id, lessonsById.get(assignment.lesson_id) ?? null, assignment.title, assignment.instructions, assignment.instructions_html, assignment.max_marks]);
      await client.query(`INSERT INTO academy.assignment_quiz_versions(course_id,assignment_id,version,questions,created_by)
        SELECT $2,$3,1,questions,$4 FROM academy.assignment_quiz_versions WHERE assignment_id=$1 ORDER BY version DESC LIMIT 1`,
        [assignment.id, course.id, copy.id, actor.id]);
    }
    await audit(client,actor,'course.duplicated',course.id);
    return course;
  });
}
