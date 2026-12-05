import { Router } from 'express';
import { AcademyError, transaction } from './database.js';
import { requireCourse } from './courses.js';

function titleField(body) {
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 160) throw new AcademyError(400, 'Enter a title of up to 160 characters.');
  return title;
}

function childId(value) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) {
    throw new AcademyError(404, 'Course item not found.');
  }
  return value;
}

async function requireDraft(client, actor, courseId) {
  const course = await requireCourse(client, actor, courseId, {edit: true, lock: true});
  if (course.status !== 'draft') throw new AcademyError(409, 'Return the course to draft before editing its outline.');
}

async function audit(client, actor, courseId, action) {
  await client.query('INSERT INTO academy.audit_events(actor_id, course_id, action) VALUES($1,$2,$3)', [actor.id, courseId, action]);
}

export async function readOutline(db, actor, courseId) {
  return transaction(db, async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    await requireCourse(client, actor, courseId);
    const {rows} = await client.query(
      `SELECT m.id AS module_id, m.title AS module_title, m.description, l.id, l.title, l.instructions,
        p.completed_at FROM academy.modules m LEFT JOIN academy.lessons l ON l.module_id = m.id
        LEFT JOIN academy.lesson_progress p ON p.lesson_id = l.id AND p.user_id = $2
        WHERE m.course_id = $1 ORDER BY m.position, l.position`, [courseId, actor.id]);
    const modules = new Map();
    for (const row of rows) {
      if (!modules.has(row.module_id)) {
        modules.set(row.module_id, {id: row.module_id, title: row.module_title, description: row.description, lessons: []});
      }
      if (row.id) modules.get(row.module_id).lessons.push({
        id: row.id, title: row.title, instructions: row.instructions, completedAt: row.completed_at,
      });
    }
    return {modules: Array.from(modules.values())};
  });
}

export async function addModule(db, actor, courseId, body) {
  const title = titleField(body);
  return transaction(db, async client => {
    await requireDraft(client, actor, courseId);
    const {rows} = await client.query(
      `INSERT INTO academy.modules(course_id, title, position)
       SELECT $1, $2, coalesce(max(position), 0) + 1 FROM academy.modules WHERE course_id = $1
       RETURNING id`, [courseId, title]);
    await audit(client, actor, courseId, 'module.created');
    return rows[0];
  });
}

export async function addLesson(db, actor, courseId, moduleId, body) {
  const title = titleField(body);
  if (typeof body?.instructions !== 'string' || !body.instructions.trim() || body.instructions.length > 20000) {
    throw new AcademyError(400, 'Enter lesson instructions of up to 20,000 characters.');
  }
  return transaction(db, async client => {
    await requireDraft(client, actor, courseId);
    const {rows} = await client.query(
      `INSERT INTO academy.lessons(module_id, title, instructions, position)
       SELECT m.id, $3, $4, coalesce(max(l.position), 0) + 1 FROM academy.modules m
       LEFT JOIN academy.lessons l ON l.module_id = m.id WHERE m.id = $1 AND m.course_id = $2
       GROUP BY m.id RETURNING id`, [childId(moduleId), courseId, title, body.instructions.trim()]);
    if (!rows.length) throw new AcademyError(404, 'Module not found.');
    await audit(client, actor, courseId, 'lesson.created');
    return rows[0];
  });
}

export async function completeLesson(db, actor, courseId, lessonId) {
  if (actor.role !== 'student') throw new AcademyError(403, 'Student access required.');
  return transaction(db, async client => {
    await requireCourse(client, actor, courseId, {lock:true});
    const {rows} = await client.query(
      `SELECT l.id FROM academy.lessons l JOIN academy.modules m ON m.id = l.module_id
       WHERE l.id = $1 AND m.course_id = $2`, [childId(lessonId), courseId]);
    if (!rows.length) throw new AcademyError(404, 'Lesson not found.');
    await client.query('INSERT INTO academy.lesson_progress(lesson_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [lessonId, actor.id]);
  });
}

export function contentRouter({database, handle}) {
  const router = Router();
  router.get('/courses/:courseId/outline', handle(async (req,res) => {
    res.json(await readOutline(database(), req.academyActor, req.params.courseId));
  }));
  router.post('/courses/:courseId/modules', handle(async (req,res) => {
    res.status(201).json(await addModule(database(), req.academyActor, req.params.courseId, req.body));
  }));
  router.post('/courses/:courseId/modules/:moduleId/lessons', handle(async (req,res) => {
    res.status(201).json(await addLesson(database(), req.academyActor, req.params.courseId, req.params.moduleId, req.body));
  }));
  router.put('/courses/:courseId/lessons/:lessonId/completion', handle(async (req,res) => {
    await completeLesson(database(), req.academyActor, req.params.courseId, req.params.lessonId);
    res.status(204).end();
  }));
  return router;
}
