import { queueEarnedCertificate } from './certificateDelivery.js';
import { Router } from 'express';
import { AcademyError, transaction } from './database.js';
import { requireCourse } from './courses.js';
import { academyRichField } from './richText.js';
import { requireLessonProgression, studentProgression } from './progression.js';

function titleField(body) {
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 160) throw new AcademyError(400, 'Enter a title of up to 160 characters.');
  return title;
}

export function childId(value) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) {
    throw new AcademyError(404, 'Course item not found.');
  }
  return value;
}

async function requireEditableCourse(client, actor, courseId) {
  const course = await requireCourse(client, actor, courseId, {edit: true, lock: true});
  if (course.status === 'archived') throw new AcademyError(409, 'Reopen this course to edit its lessons.');
}

export async function audit(client, actor, courseId, action) {
  await client.query('INSERT INTO academy.audit_events(actor_id, course_id, action) VALUES($1,$2,$3)', [actor.id, courseId, action]);
}

export async function requireLesson(db, courseId, lessonId) {
  const { rows: [lesson] } = await db.query(
    `SELECT l.id, l.title FROM academy.lessons l JOIN academy.modules m ON m.id = l.module_id
     WHERE l.id = $1 AND m.course_id = $2`, [childId(lessonId), courseId]);
  if (!lesson) throw new AcademyError(404, 'Lesson not found.');
  return lesson;
}

export async function readOutline(db, actor, courseId) {
  return transaction(db, async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const course = await requireCourse(client, actor, courseId);
    const states = actor.role === 'student' ? await studentProgression(client, course, actor.id) : null;
    const {rows} = await client.query(
      `SELECT m.id AS module_id, m.title AS module_title, m.description, m.description_html, m.estimated_minutes,
        l.id, l.title, l.instructions, l.instructions_html, l.released, l.completion_message,
        p.completed_at,
        (SELECT count(*)::int FROM academy.materials f WHERE f.lesson_id=l.id AND f.archived_at IS NULL) AS material_count,
        (SELECT count(*)::int FROM academy.assignments a WHERE a.lesson_id=l.id AND a.course_id=m.course_id AND a.archived_at IS NULL) AS assignment_count
        FROM academy.modules m LEFT JOIN academy.lessons l ON l.module_id = m.id
        LEFT JOIN academy.lesson_progress p ON p.lesson_id = l.id AND p.user_id = $2
        WHERE m.course_id = $1 ORDER BY m.position, l.position`, [courseId, actor.id]);
    const modules = new Map();
    for (const row of rows) {
      if (!modules.has(row.module_id)) {
        modules.set(row.module_id, {
          id: row.module_id, title: row.module_title, description: row.description,
          descriptionHtml: row.description_html, estimatedMinutes: row.estimated_minutes, lessons: [],
        });
      }
      if (row.id) {
        const state = states?.get(row.id);
        // Students never see draft lessons, including their titles.
        if (states && !state) { modules.get(row.module_id).onlyDrafts = true; continue; }
        modules.get(row.module_id).lessons.push({
          id: row.id, title: row.title,
          ...(!state?.locked && {
            instructions: row.instructions, instructionsHtml: row.instructions_html,
            ...(row.completion_message && { completionMessage: row.completion_message }),
            ...(!states && { materialCount: row.material_count, assignmentCount: row.assignment_count, released: row.released }),
          }),
          completedAt: row.completed_at, ...state,
        });
      }
    }
    if (states) for (const module of modules.values()) {
      if (module.lessons.length && module.lessons.every(({ locked }) => locked)) {
        delete module.description;
        delete module.descriptionHtml;
      }
    }
    const visible = Array.from(modules.values());
    // A module whose lessons are all drafts is hidden too, so prepared topics are not announced early.
    return {
      modules: visible.filter(({ lessons, onlyDrafts }) => !(onlyDrafts && !lessons.length)).map(({ onlyDrafts, ...module }) => module),
      // Tells a student that more lessons are being prepared, without naming them.
      ...(states && { upcoming: visible.some(({ onlyDrafts }) => onlyDrafts) }),
    };
  });
}

export async function addModule(db, actor, courseId, body) {
  const title = titleField(body);
  const description = academyRichField(body, 'description', 12000, { required: false });
  return transaction(db, async client => {
    await requireEditableCourse(client, actor, courseId);
    const {rows} = await client.query(
      `INSERT INTO academy.modules(course_id, title, position, description, description_html)
       SELECT $1, $2, coalesce(max(position), 0) + 1, $3, $4 FROM academy.modules WHERE course_id = $1
       RETURNING id, title, description, description_html AS "descriptionHtml"`,
      [courseId, title, description.text, description.html]);
    await audit(client, actor, courseId, 'module.created');
    return rows[0];
  });
}

export async function addLesson(db, actor, courseId, moduleId, body) {
  const title = titleField(body);
  const instructions = academyRichField(body, 'instructions', 20000, { label: 'lesson instructions' });
  return transaction(db, async client => {
    await requireEditableCourse(client, actor, courseId);
    const {rows} = await client.query(
      `INSERT INTO academy.lessons(module_id, title, instructions, position, instructions_html, released)
       SELECT m.id, $3, $4, coalesce(max(l.position), 0) + 1, $5,
         (SELECT learning_mode <> 'guided' FROM academy.courses WHERE id = $2) FROM academy.modules m
       LEFT JOIN academy.lessons l ON l.module_id = m.id WHERE m.id = $1 AND m.course_id = $2
       GROUP BY m.id RETURNING id, title, instructions, instructions_html AS "instructionsHtml", released`,
      [childId(moduleId), courseId, title, instructions.text, instructions.html]);
    if (!rows.length) throw new AcademyError(404, 'Module not found.');
    await audit(client, actor, courseId, 'lesson.created');
    return rows[0];
  });
}

// The optional line shown when a student finishes the lesson. Left alone when the request omits it.
function completionMessage(body) {
  if (body?.completionMessage === undefined) return null;
  const value = typeof body.completionMessage === 'string' ? body.completionMessage.replace(/\s+/g, ' ').trim() : null;
  if (value === null || value.length > 200) throw new AcademyError(400, 'Keep the completion message under 200 characters.');
  return value;
}

async function updateLesson(db, actor, courseId, lessonId, body) {
  const title = titleField(body);
  const instructions = academyRichField(body, 'instructions', 20000, { label: 'lesson instructions' });
  const message = completionMessage(body);
  return transaction(db, async client => {
    await requireEditableCourse(client, actor, courseId);
    const lesson = await requireLesson(client, courseId, lessonId);
    const { rows: [updated] } = await client.query(
      `UPDATE academy.lessons SET title=$2,instructions=$3,instructions_html=$4,
         completion_message=coalesce($5,completion_message) WHERE id=$1
       RETURNING id,title,instructions,instructions_html AS "instructionsHtml",completion_message AS "completionMessage"`,
      [lesson.id, title, instructions.text, instructions.html, message]);
    await audit(client, actor, courseId, 'lesson.updated');
    return updated;
  });
}

async function updateModule(db, actor, courseId, moduleId, body) {
  const title = titleField(body);
  const description = academyRichField(body, 'description', 12000, { required: false });
  return transaction(db, async client => {
    await requireEditableCourse(client, actor, courseId);
    const { rows: [updated] } = await client.query(
      `UPDATE academy.modules SET title=$3,description=$4,description_html=$5 WHERE course_id=$1 AND id=$2
       RETURNING id,title,description,description_html AS "descriptionHtml"`,
      [courseId, childId(moduleId), title, description.text, description.html]);
    if (!updated) throw new AcademyError(404, 'Module not found.');
    await audit(client, actor, courseId, 'module.updated');
    return updated;
  });
}

async function reorderOutline(db, actor, courseId, moduleId, body) {
  const ids = body?.ids;
  if (!Array.isArray(ids) || ids.length > 300 || new Set(ids).size !== ids.length) {
    throw new AcademyError(400, 'Choose a valid module or lesson order.');
  }
  ids.forEach(childId);
  return transaction(db, async client => {
    await requireEditableCourse(client, actor, courseId);
    const scopeId = moduleId ? childId(moduleId) : courseId;
    const table = moduleId ? 'academy.lessons' : 'academy.modules';
    const key = moduleId ? 'module_id' : 'course_id';
    if (moduleId) {
      const { rows } = await client.query('SELECT id FROM academy.modules WHERE id=$1 AND course_id=$2', [scopeId, courseId]);
      if (!rows.length) throw new AcademyError(404, 'Module not found.');
    }
    const { rows } = await client.query(`SELECT id FROM ${table} WHERE ${key}=$1`, [scopeId]);
    const expected = new Set(rows.map((row) => row.id));
    if (expected.size !== ids.length || ids.some((id) => !expected.has(id))) {
      throw new AcademyError(409, 'The outline changed. Refresh and reorder again.');
    }
    await client.query(`UPDATE ${table} item SET position=ordered.position
      FROM unnest($2::uuid[]) WITH ORDINALITY AS ordered(id,position)
      WHERE item.${key}=$1 AND item.id=ordered.id`, [scopeId, ids]);
    await audit(client, actor, courseId, moduleId ? 'lessons.reordered' : 'modules.reordered');
  });
}

export async function completeLesson(db, actor, courseId, lessonId) {
  if (actor.role !== 'student') throw new AcademyError(403, 'Student access required.');
  return transaction(db, async client => {
    const course = await requireCourse(client, actor, courseId, {lock:true});
    await requireLesson(client, courseId, lessonId);
    const state = await requireLessonProgression(client, actor, course, lessonId);
    if (state && !state.canComplete) throw new AcademyError(409, 'Submit your homework before marking this lesson complete.');
    await client.query('INSERT INTO academy.lesson_progress(lesson_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [lessonId, actor.id]);
    await queueEarnedCertificate(client, course, actor.id);
  });
}

export async function unlockThroughLesson(db, actor, courseId, lessonId, body) {
  const { studentId, reason } = body ?? {};
  if (typeof studentId !== 'string' || !studentId.trim() || studentId.length > 128 ||
      typeof reason !== 'string' || !reason.trim() || reason.length > 300) {
    throw new AcademyError(400, 'Choose a student and enter a short reason for unlocking.');
  }
  return transaction(db, async client => {
    await requireEditableCourse(client, actor, courseId);
    await requireLesson(client, courseId, lessonId);
    const { rows: [membership] } = await client.query(
      `SELECT assigned_tutor_id FROM academy.enrollments
       WHERE course_id=$1 AND user_id=$2 AND status='active' FOR UPDATE`, [courseId, studentId]);
    if (!membership || (actor.role === 'tutor' && membership.assigned_tutor_id && membership.assigned_tutor_id !== actor.id)) {
      throw new AcademyError(404, 'Student enrollment not found.');
    }
    const inserted = await client.query(
      `INSERT INTO academy.lesson_progression_overrides(course_id,student_id,lesson_id,granted_by,reason)
       VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING lesson_id`,
      [courseId, studentId, lessonId, actor.id, reason.trim()]);
    if (inserted.rows.length) {
      await client.query(
        "INSERT INTO academy.audit_events(actor_id,course_id,subject_user_id,action) VALUES($1,$2,$3,'lesson.progression_override')",
        [actor.id, courseId, studentId]);
    }
  });
}

async function listProgressionStudents(db, users, actor, courseId) {
  await requireCourse(db, actor, courseId, { edit: true });
  const { rows } = await db.query(
    `SELECT user_id FROM academy.enrollments WHERE course_id=$1 AND status='active'
      AND ($2::boolean OR assigned_tutor_id IS NULL OR assigned_tutor_id=$3) ORDER BY enrolled_at,user_id`,
    [courseId, actor.role === 'admin', actor.id]);
  const students = await Promise.all(rows.map(async ({ user_id: id }) => {
    const user = await users.findById(id);
    return { id, name: user?.name || 'Student ' + id };
  }));
  return students;
}

export function contentRouter({database, handle, users, delivery}) {
  const router = Router();
  router.get('/courses/:courseId/outline', handle(async (req,res) => {
    res.json(await readOutline(database(), req.academyActor, req.params.courseId));
  }));
  router.post('/courses/:courseId/modules', handle(async (req,res) => {
    res.status(201).json(await addModule(database(), req.academyActor, req.params.courseId, req.body));
  }));
  router.put('/courses/:courseId/modules/order', handle(async (req, res) => {
    await reorderOutline(database(), req.academyActor, req.params.courseId, null, req.body);
    res.status(204).end();
  }));
  router.put('/courses/:courseId/modules/:moduleId', handle(async (req, res) => {
    res.json(await updateModule(database(), req.academyActor, req.params.courseId, req.params.moduleId, req.body));
  }));
  router.put('/courses/:courseId/modules/:moduleId/lessons/order', handle(async (req, res) => {
    await reorderOutline(database(), req.academyActor, req.params.courseId, req.params.moduleId, req.body);
    res.status(204).end();
  }));
  router.post('/courses/:courseId/modules/:moduleId/lessons', handle(async (req,res) => {
    res.status(201).json(await addLesson(database(), req.academyActor, req.params.courseId, req.params.moduleId, req.body));
  }));
  router.put('/courses/:courseId/lessons/:lessonId', handle(async (req,res) => {
    res.json(await updateLesson(database(), req.academyActor, req.params.courseId, req.params.lessonId, req.body));
  }));
  router.put('/courses/:courseId/lessons/:lessonId/completion', handle(async (req,res) => {
    const db = database();
    await completeLesson(db, req.academyActor, req.params.courseId, req.params.lessonId);
    await delivery.start(db, req.params.courseId, req.academyActor.id);
    res.status(204).end();
  }));
  router.get('/courses/:courseId/progression/students', handle(async (req, res) => {
    res.json({ students: await listProgressionStudents(database(), users, req.academyActor, req.params.courseId) });
  }));
  router.put('/courses/:courseId/lessons/:lessonId/progression-override', handle(async (req, res) => {
    await unlockThroughLesson(database(), req.academyActor, req.params.courseId, req.params.lessonId, req.body);
    res.status(204).end();
  }));
  return router;
}
