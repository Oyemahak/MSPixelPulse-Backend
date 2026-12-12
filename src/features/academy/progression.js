import { AcademyError } from './database.js';

export const progressionModes = ['free', 'lesson', 'assignment', 'module'];

const lockMessage = {
  lesson: 'Mark the current lesson complete to open the next one.',
  assignment: 'Complete the quiz to unlock the next lesson.',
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
    // Optional practice never holds a learner back. Only required work gates the next lesson.
    const required = lesson.homework.filter(({ optional }) => !optional);
    const assignmentDone = required.length > 0 && required.every(({ status }) => status);
    const needsAssignment = mode === 'assignment' && required.length > 0 && !assignmentDone;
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
          'hasQuiz',quiz.question_count IS NOT NULL,'optional',a.optional,
          'summary',CASE WHEN quiz.question_count IS NOT NULL THEN quiz.question_count || ' questions' || CASE WHEN $3 THEN '' ELSE ' · 100 points' END
            WHEN a.optional THEN 'Optional practice' ELSE a.max_marks || ' marks' END)
          ORDER BY a.created_at,a.id) AS items
        FROM academy.assignments a
        LEFT JOIN LATERAL (
          SELECT jsonb_array_length(q.questions) AS question_count FROM academy.assignment_quiz_versions q
          WHERE q.assignment_id=a.id ORDER BY q.version DESC LIMIT 1
        ) quiz ON true
        LEFT JOIN LATERAL (
          SELECT x.status FROM academy.assignment_attempts x
          WHERE x.assignment_id=a.id AND x.student_id=$2 ORDER BY x.attempt DESC LIMIT 1
        ) latest ON true
        WHERE a.lesson_id=l.id AND a.course_id=m.course_id AND a.archived_at IS NULL
      ) a ON true
      WHERE m.course_id=$1 AND l.released ORDER BY m.position,l.position`, [course.id, studentId, course.quizFeedback === 'completion']);
  // Guided courses show students one quiz per lesson; written work stays with staff.
  if (course.learningMode === 'guided') for (const row of rows) row.homework = row.homework.filter(({ hasQuiz }) => hasQuiz);
  return progressionAccess(rows, course.progressionMode);
}

export async function completeSubmittedLesson(client, course, lessonId, studentId) {
  if (!lessonId || course.progressionMode !== 'assignment') return;
  await client.query(`INSERT INTO academy.lesson_progress(lesson_id,user_id)
    SELECT $2,$3 WHERE NOT EXISTS (
      SELECT 1 FROM academy.assignments a WHERE a.course_id=$1 AND a.lesson_id=$2
        AND a.archived_at IS NULL AND NOT a.optional
        AND (NOT $4 OR EXISTS (SELECT 1 FROM academy.assignment_quiz_versions q WHERE q.assignment_id=a.id))
        AND NOT EXISTS (
        SELECT 1 FROM academy.assignment_attempts p WHERE p.assignment_id=a.id AND p.student_id=$3
      )
    ) ON CONFLICT DO NOTHING`, [course.id, lessonId, studentId, course.learningMode === 'guided']);
}

export async function requireLessonProgression(client, actor, course, lessonId) {
  if (actor.role !== 'student' || !lessonId) return;
  if (course.progressionMode === 'free') {
    // Draft lessons stay private to staff whatever the progression rule.
    const { rows: [lesson] } = await client.query('SELECT released FROM academy.lessons WHERE id=$1', [lessonId]);
    if (!lesson?.released) throw new AcademyError(404, 'Lesson not found.');
    return;
  }
  const state = (await studentProgression(client, course, actor.id)).get(lessonId);
  if (!state) throw new AcademyError(404, 'Lesson not found.');
  if (state.locked) throw new AcademyError(403, state.lockReason);
  return state;
}
