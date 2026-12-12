-- Courses can present quizzes as friendly completion checks. Scores are still stored for staff.
ALTER TABLE academy.courses ADD COLUMN quiz_feedback text NOT NULL DEFAULT 'scored'
  CHECK (quiz_feedback IN ('scored', 'completion'));
UPDATE academy.courses SET quiz_feedback = 'completion' WHERE slug = 'digital-life-mastery';

-- Homework can be optional practice, or archived without losing its attempts and grades.
ALTER TABLE academy.assignments
  ADD COLUMN optional boolean NOT NULL DEFAULT false,
  ADD COLUMN archived_at timestamptz;

-- Short revision quizzes: five to fifteen questions.
ALTER TABLE academy.assignment_quiz_versions
  DROP CONSTRAINT assignment_quiz_versions_questions_check,
  ADD CONSTRAINT assignment_quiz_versions_questions_check
  CHECK (jsonb_typeof(questions) = 'array' AND jsonb_array_length(questions) BETWEEN 5 AND 15);
ALTER TABLE academy.assignment_quiz_attempts
  DROP CONSTRAINT assignment_quiz_attempts_feedback_check,
  ADD CONSTRAINT assignment_quiz_attempts_feedback_check
  CHECK (jsonb_typeof(feedback) = 'array' AND jsonb_array_length(feedback) BETWEEN 5 AND 15);
