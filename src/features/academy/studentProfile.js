import { AcademyError } from './database.js';
import { enrollments, identifier, payments, sessions } from './operationsData.js';
import { listTutorQuestions } from './questions.js';

function assessmentSummary({ quiz_feedback, quiz_questions, ...item }) {
  if (!quiz_feedback?.length) return { ...item, practice_prompts: [] };
  const missed = new Set(quiz_feedback.filter(({ correct }) => !correct).map(({ questionId }) => questionId));
  const practicePrompts = (quiz_questions || []).filter(({ id }) => missed.has(id)).map(({ prompt }) => prompt);
  return { ...item, practice_prompts: practicePrompts };
}

export async function studentProfile(db, users, actor, rawId) {
  if (!['admin', 'tutor'].includes(actor.role)) throw new AcademyError(403, 'Staff access required.');
  const studentId = identifier(rawId, 'student');
  const courses = await enrollments(db, actor, studentId);
  if (actor.role === 'tutor' && !courses.length) throw new AcademyError(404, 'Student not found.');
  const student = await users.findById(studentId, { fresh: true });
  if (student?.role !== 'student') throw new AcademyError(404, 'Student not found.');
  const courseIds = courses.map(({ course_id }) => course_id);
  const [lessons, assessments, classes, receipts, questions] = await Promise.all([
    db.query(`SELECT m.course_id, l.id, l.title, p.completed_at
      FROM academy.lessons l JOIN academy.modules m ON m.id=l.module_id
      LEFT JOIN academy.lesson_progress p ON p.lesson_id=l.id AND p.user_id=$2
      WHERE m.course_id=ANY($1::uuid[]) ORDER BY m.position,l.position,l.id`, [courseIds, studentId]),
    db.query(`SELECT a.course_id, a.id, a.title, a.max_marks, l.title AS lesson_title,
      EXISTS(SELECT 1 FROM academy.assignment_quiz_versions q WHERE q.assignment_id=a.id) AS quiz,
      latest.status, latest.score, latest.attempts, latest.submitted_at, latest.quiz_feedback, latest.quiz_questions,
      COALESCE(latest.attachment_count, 0) AS attachment_count
      FROM academy.assignments a LEFT JOIN academy.lessons l ON l.id=a.lesson_id
      LEFT JOIN LATERAL (
        SELECT p.status,p.score,p.submitted_at,count(*) OVER()::int AS attempts,
          q.feedback AS quiz_feedback,qv.questions AS quiz_questions,
          (SELECT count(*)::int FROM academy.assignment_files f WHERE f.attempt_id=p.id) AS attachment_count
        FROM academy.assignment_attempts p
        LEFT JOIN academy.assignment_quiz_attempts q ON q.attempt_id=p.id
        LEFT JOIN academy.assignment_quiz_versions qv ON qv.id=q.version_id
        WHERE p.assignment_id=a.id AND p.student_id=$2
        ORDER BY p.attempt DESC LIMIT 1
      ) latest ON TRUE WHERE a.course_id=ANY($1::uuid[])
      ORDER BY a.created_at,a.id`, [courseIds, studentId]),
    sessions(db, actor, studentId),
    actor.role === 'admin' ? payments(db, actor, studentId) : null,
    listTutorQuestions(db, actor, { studentId }),
  ]);
  return {
    student: { id: studentId, name: student.name || 'Student' },
    courses,
    lessons: lessons.rows,
    assessments: assessments.rows.map(assessmentSummary),
    sessions: classes.filter(({ course_id }) => courseIds.includes(course_id)),
    payments: receipts,
    questions: questions.map(({ id, course_id, lesson_title, status, question }) => ({ id, course_id, lesson_title, status, question })),
  };
}

export function registerStudentProfile(router, database, handle, users) {
  router.get('/operations/students/:studentId/profile', handle(async (req, res) => {
    res.json(await studentProfile(database(), users, req.academyActor, req.params.studentId));
  }));
}
