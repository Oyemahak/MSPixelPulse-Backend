import { AcademyError } from './database.js';
import { answerLabel, gradeQuiz, gradeQuizQuestion, studentQuizQuestions, validateQuizQuestions } from './quizQuestions.js';

const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const attemptColumns = `a.id, a.attempt AS "attemptNumber", a.student_id AS "studentId", a.score,
  a.submitted_at AS "submittedAt", q.version_id AS "versionId", q.answers, q.feedback, v.questions`;
const attemptSource = `academy.assignment_quiz_attempts q JOIN academy.assignment_attempts a ON a.id=q.attempt_id
  JOIN academy.assignment_quiz_versions v ON v.id=q.version_id AND v.assignment_id=q.assignment_id`;

function attemptResult({ questions, ...attempt }) {
  const questionById = new Map(questions.map((question) => [question.id, question]));
  const feedback = attempt.feedback.map((item) => {
    const original = questionById.get(item.questionId);
    if (!original) return item;
    const submittedAnswer = attempt.answers[item.questionId];
    const correctAnswer = item.correctAnswer ?? original.answer;
    const image = original.imageUrl ? { imageUrl: original.imageUrl, imageAlt: original.imageAlt } : {};
    const icons = original.type === 'image_choice' ? {
      submittedIcon: original.options.find(({ id }) => id === submittedAnswer)?.icon,
      correctIcon: original.options.find(({ id }) => id === correctAnswer)?.icon,
    } : {};
    return {
      prompt: original.prompt,
      points: original.points,
      explanation: original.explanation,
      correctAnswerLabel: answerLabel(original, correctAnswer),
      submittedAnswerLabel: answerLabel(original, submittedAnswer),
      ...item,
      ...image,
      ...icons,
    };
  });
  return { ...attempt, feedback, totalPoints: 100, completed: true };
}

async function currentQuiz(client, assignmentId) {
  const { rows: [quiz] } = await client.query(`SELECT id,version,questions FROM academy.assignment_quiz_versions
    WHERE assignment_id=$1 ORDER BY version DESC LIMIT 1`, [assignmentId]);
  return quiz ?? null;
}

export async function viewQuiz(client, actor, assignmentId, filterStudent) {
  const quiz = await currentQuiz(client, assignmentId);
  if (!quiz) return { quiz: null, attempts: [] };
  const student = actor.role === 'student';
  const filter = `AND ($2::text IS NULL OR a.student_id=$2) AND ($3::text IS NULL OR EXISTS (
    SELECT 1 FROM academy.enrollments e WHERE e.course_id=a.course_id AND e.user_id=a.student_id
    AND (e.assigned_tutor_id IS NULL OR e.assigned_tutor_id=$3)))`;
  const { rows } = await client.query(`SELECT ${attemptColumns}
    FROM ${attemptSource}
    WHERE q.assignment_id=$1 ${filter} ORDER BY a.submitted_at DESC,a.attempt DESC,a.id`,
    [assignmentId, student ? actor.id : filterStudent || null, actor.role === 'tutor' ? actor.id : null]);
  return {
    quiz: student ? { ...quiz, questions: studentQuizQuestions(quiz.questions) } : quiz,
    attempts: rows.map(attemptResult),
  };
}

export async function checkQuizAnswer(client, assignmentId, input) {
  const { versionId, questionId, answer } = input ?? {};
  if (typeof versionId !== 'string' || !uuidPattern.test(versionId) || typeof questionId !== 'string') {
    throw new AcademyError(400, 'Open the quiz again before checking your answer.');
  }
  const quiz = await currentQuiz(client, assignmentId);
  if (!quiz) throw new AcademyError(404, 'This quiz is not available.');
  if (quiz.id !== versionId) throw new AcademyError(409, 'This quiz was updated. Reopen it to see the latest version.');
  const index = quiz.questions.findIndex(({ id }) => id === questionId);
  if (index < 0) throw new AcademyError(404, 'Question not found.');
  const question = quiz.questions[index];
  const feedback = gradeQuizQuestion(question, answer, index);
  const correctIcon = question.type === 'image_choice' ? question.options.find(({ id }) => id === feedback.correctAnswer)?.icon : undefined;
  return { feedback: { ...feedback, correctIcon } };
}

export async function publishQuiz(client, actor, courseId, assignmentId, input) {
  const questions = validateQuizQuestions(input?.questions);
  const serialized = JSON.stringify(questions);
  const { rows: [current] } = await client.query(`SELECT id,version,questions,questions=$2::jsonb AS unchanged
    FROM academy.assignment_quiz_versions WHERE assignment_id=$1 ORDER BY version DESC LIMIT 1`, [assignmentId, serialized]);
  if (current?.unchanged) return { id: current.id, version: current.version, questions: current.questions };
  if (input.versionId !== undefined && input.versionId !== (current?.id ?? null)) {
    throw new AcademyError(409, 'This quiz changed while you were editing. Reopen it for the latest version.');
  }
  const { rows: [quiz] } = await client.query(`INSERT INTO academy.assignment_quiz_versions
    (course_id,assignment_id,version,questions,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id,version,questions`,
    [courseId, assignmentId, (current?.version ?? 0) + 1, serialized, actor.id]);
  await client.query('INSERT INTO academy.audit_events(actor_id,course_id,action) VALUES($1,$2,$3)',
    [actor.id, courseId, 'quiz.published']);
  return quiz;
}

export async function submitQuiz(client, actor, courseId, assignmentId, input) {
  const { versionId, idempotencyKey, answers } = input ?? {};
  if (typeof versionId !== 'string' || !uuidPattern.test(versionId) ||
      typeof idempotencyKey !== 'string' || !uuidPattern.test(idempotencyKey)) {
    throw new AcademyError(400, 'Open the quiz again before submitting.');
  }
  if (!answers || typeof answers !== 'object' || Array.isArray(answers) || JSON.stringify(answers).length > 12000) {
    throw new AcademyError(400, 'Check your quiz answers.');
  }
  const key = [assignmentId, actor.id, idempotencyKey];
  const serialized = JSON.stringify(answers);
  const { rows: [previous] } = await client.query(`SELECT ${attemptColumns}, q.answers=$4::jsonb AS unchanged
    FROM ${attemptSource}
    WHERE q.assignment_id=$1 AND q.student_id=$2 AND q.request_key=$3`, [...key, serialized]);
  if (previous) {
    const { unchanged, ...attempt } = previous;
    if (!unchanged || attempt.versionId !== versionId) throw new AcademyError(409, 'Start a new attempt to submit different answers.');
    return { attempt: attemptResult(attempt) };
  }
  const quiz = await currentQuiz(client, assignmentId);
  if (!quiz) throw new AcademyError(404, 'This quiz is not available.');
  if (quiz.id !== versionId) throw new AcademyError(409, 'This quiz was updated. Reopen it to see the latest version.');
  const { score, feedback } = gradeQuiz(quiz.questions, answers);
  const { rows: [saved] } = await client.query(`INSERT INTO academy.assignment_attempts
    (course_id,assignment_id,student_id,attempt,answer,status,score,reviewer_id,reviewed_at)
    SELECT $1,$2,$3,coalesce(max(attempt),0)+1,'Quiz submitted.','graded',$4,'academy.quiz',now()
    FROM academy.assignment_attempts WHERE assignment_id=$2 AND student_id=$3
    RETURNING id, attempt AS "attemptNumber", student_id AS "studentId", submitted_at AS "submittedAt", score`,
    [courseId, assignmentId, actor.id, score]);
  await client.query(`INSERT INTO academy.assignment_quiz_attempts
    (attempt_id,assignment_id,student_id,version_id,request_key,answers,feedback) VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [saved.id, assignmentId, actor.id, versionId, idempotencyKey, serialized, JSON.stringify(feedback)]);
  await client.query('INSERT INTO academy.audit_events(actor_id,course_id,action,subject_user_id) VALUES($1,$2,$3,$1)',
    [actor.id, courseId, 'quiz.submitted']);
  return { attempt: attemptResult({ ...saved, versionId, answers, feedback, questions: quiz.questions }) };
}

// Completion-only courses show learners what they got right and why, without marks or percentages.
// Scores stay in the database for staff and for any later change back to scored feedback.
export function friendlyFeedback({ points, earnedPoints, ...item }) {
  void points; void earnedPoints;
  return item;
}

export function friendlyAttempt({ score, totalPoints, feedback, ...attempt }) {
  void score; void totalPoints;
  return { ...attempt, completionOnly: true, questionCount: feedback.length,
    correctCount: feedback.filter(({ correct }) => correct).length, feedback: feedback.map(friendlyFeedback) };
}

export function friendlyQuiz({ quiz, attempts }) {
  return {
    quiz: quiz && { ...quiz, completionOnly: true, questions: quiz.questions.map(({ points, ...question }) => { void points; return question; }) },
    attempts: attempts.map(friendlyAttempt),
  };
}
