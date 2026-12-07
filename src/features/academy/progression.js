import { AcademyError } from './database.js';

export const progressionModes = ['free', 'lesson', 'assignment', 'module'];

const lockMessage = {
  lesson: 'Mark the current lesson complete to open the next one.',
  assignment: 'Finish the current lesson and submit its quiz to open the next one.',
  module: 'Finish the previous module to open this lesson.',
};

export function progressionAccess(lessons, mode) {
  const access = new Map();
  // An earlier completion, submission or manual unlock remains useful after reordering.
  const through = lessons.findLastIndex(({ completedAt, overridden, homework }) =>
    completedAt || overridden || homework.some(({ status }) => status));
  let accessible = true;
  let previousModule;
  let moduleComplete = true;
  let moduleAccessible = true;
  for (const [index, lesson] of lessons.entries()) {
    if (mode === 'module' && previousModule !== undefined && previousModule !== lesson.moduleId) {
      accessible = moduleAccessible && moduleComplete;
      moduleComplete = true;
      moduleAccessible = accessible;
    }
    const locked = mode !== 'free' && !accessible && index > through;
    const assignmentDone = lesson.homework.length > 0 && lesson.homework.every(({ status }) => status);
    const needsAssignment = mode === 'assignment' && lesson.homework.length > 0 && !assignmentDone;
    access.set(lesson.id, {
      locked,
      lockReason: locked ? lockMessage[mode] : null,
      canComplete: !locked && !needsAssignment,
      homework: locked ? [] : lesson.homework,
    });
    if (!locked) {
      if (mode === 'module') {
        moduleAccessible = true;
        moduleComplete = moduleComplete && Boolean(lesson.completedAt);
      }
      else if (mode !== 'free') accessible = Boolean(lesson.completedAt || (mode === 'assignment' && assignmentDone));
    }
    previousModule = lesson.moduleId;
  }
  return access;
}

export async function studentProgression(client, course, studentId) {
  const { rows } = await client.query(
    `SELECT l.id, m.id AS "moduleId", p.completed_at AS "completedAt",
        (o.lesson_id IS NOT NULL) AS overridden, COALESCE(a.items, '[]'::jsonb) AS homework
      FROM academy.lessons l JOIN academy.modules m ON m.id=l.module_id
      LEFT JOIN academy.lesson_progress p ON p.lesson_id=l.id AND p.user_id=$2
      LEFT JOIN academy.lesson_progression_overrides o ON o.course_id=m.course_id AND o.lesson_id=l.id AND o.student_id=$2
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('id',a.id,'title',a.title,'status',latest.status,
          'hasQuiz',quiz.present,'summary',CASE WHEN quiz.present THEN '10 questions · 100 points' ELSE left(a.instructions,160) END)
          ORDER BY a.created_at,a.id) AS items
        FROM academy.assignments a
        CROSS JOIN LATERAL (
          SELECT EXISTS (SELECT 1 FROM academy.assignment_quiz_versions q WHERE q.assignment_id=a.id) AS present
        ) quiz
        LEFT JOIN LATERAL (
          SELECT x.status FROM academy.assignment_attempts x
          WHERE x.assignment_id=a.id AND x.student_id=$2 ORDER BY x.attempt DESC LIMIT 1
        ) latest ON true
        WHERE a.lesson_id=l.id AND a.course_id=m.course_id
      ) a ON true
      WHERE m.course_id=$1 ORDER BY m.position,l.position`, [course.id, studentId]);
  return progressionAccess(rows, course.progressionMode);
}

export async function requireLessonProgression(client, actor, course, lessonId) {
  if (actor.role !== 'student' || !lessonId || course.progressionMode === 'free') return;
  const state = (await studentProgression(client, course, actor.id)).get(lessonId);
  if (!state) throw new AcademyError(404, 'Lesson not found.');
  if (state.locked) throw new AcademyError(403, state.lockReason);
  return state;
}
