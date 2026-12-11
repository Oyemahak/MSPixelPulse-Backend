ALTER TABLE academy.assignment_quiz_versions
  DROP CONSTRAINT assignment_quiz_versions_questions_check,
  ADD CONSTRAINT assignment_quiz_versions_questions_check
  CHECK (jsonb_typeof(questions) = 'array' AND jsonb_array_length(questions) BETWEEN 10 AND 15);

ALTER TABLE academy.assignment_quiz_attempts
  DROP CONSTRAINT assignment_quiz_attempts_feedback_check,
  ADD CONSTRAINT assignment_quiz_attempts_feedback_check
  CHECK (jsonb_typeof(feedback) = 'array' AND jsonb_array_length(feedback) BETWEEN 10 AND 15);
