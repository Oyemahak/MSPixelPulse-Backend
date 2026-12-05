CREATE TABLE academy.assignment_quiz_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  questions jsonb NOT NULL CHECK (jsonb_typeof(questions) = 'array' AND jsonb_array_length(questions) = 10),
  created_by text NOT NULL CHECK (trim(created_by) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (assignment_id, version),
  UNIQUE (assignment_id, id),
  FOREIGN KEY (course_id, assignment_id) REFERENCES academy.assignments(course_id, id)
);

ALTER TABLE academy.assignment_attempts ADD UNIQUE (assignment_id, student_id, id);
CREATE TABLE academy.assignment_quiz_attempts (
  attempt_id uuid PRIMARY KEY,
  assignment_id uuid NOT NULL,
  student_id text NOT NULL,
  version_id uuid NOT NULL,
  request_key uuid NOT NULL,
  answers jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'object'),
  feedback jsonb NOT NULL CHECK (jsonb_typeof(feedback) = 'array' AND jsonb_array_length(feedback) = 10),
  UNIQUE (assignment_id, student_id, request_key),
  FOREIGN KEY (assignment_id, student_id, attempt_id) REFERENCES academy.assignment_attempts(assignment_id, student_id, id),
  FOREIGN KEY (assignment_id, version_id) REFERENCES academy.assignment_quiz_versions(assignment_id, id)
);
