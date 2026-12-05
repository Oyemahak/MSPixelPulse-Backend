import { AcademyError } from './database.js';
import { requireCourse } from './courses.js';
import { studioUuid } from './studioUsage.js';
import { studioContextText } from './studioContent.js';

const scopes = new Map([
  ['module', 'SELECT title,description AS source FROM academy.modules WHERE course_id=$1 AND id=$2'],
  ['lesson', `SELECT l.title,l.instructions AS source FROM academy.lessons l
    JOIN academy.modules m ON m.id=l.module_id WHERE m.course_id=$1 AND l.id=$2`],
  ['assignment', 'SELECT title,instructions AS source FROM academy.assignments WHERE course_id=$1 AND id=$2'],
  ['quiz', `SELECT a.title,coalesce(l.instructions,a.instructions) AS source FROM academy.assignments a
    LEFT JOIN academy.lessons l ON l.id=a.lesson_id WHERE a.course_id=$1 AND a.id=$2
    AND EXISTS (SELECT 1 FROM academy.assignment_quiz_versions q WHERE q.assignment_id=a.id)`],
]);

export async function resolveStudioContext(db, actor, courseId, supplied) {
  const kind = supplied?.kind;
  if (supplied != null && (!kind || (kind !== 'course' && !scopes.has(kind)))) {
    throw new AcademyError(400, 'Choose a course, module, lesson, assignment or quiz as context.');
  }
  if (courseId == null) {
    if (supplied != null) throw new AcademyError(400, 'Choose a course for this context.');
    return null;
  }
  const course = await requireCourse(db, actor, courseId, { edit: true });
  if (course.status === 'archived') throw new AcademyError(409, 'Reopen the course before generating a draft.');
  if (!kind || kind === 'course') {
    if (supplied?.id && supplied.id !== course.id) throw new AcademyError(404, 'Context not found in this course.');
    return { kind: 'course', title: studioContextText(course.title, 160), source: studioContextText(course.description, 2400) };
  }
  const { rows: [row] } = await db.query(scopes.get(kind), [course.id, studioUuid(supplied.id)]);
  if (!row) throw new AcademyError(404, 'Context not found in this course.');
  return { kind, title: studioContextText(row.title, 160), source: studioContextText(row.source, 3200) };
}
