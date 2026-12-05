CREATE TABLE academy.assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES academy.courses(id),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  instructions text NOT NULL CHECK (length(trim(instructions)) BETWEEN 1 AND 12000),
  max_marks integer NOT NULL CHECK (max_marks BETWEEN 1 AND 10000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(course_id, id)
);
CREATE INDEX assignments_course_idx ON academy.assignments(course_id, created_at);
CREATE TABLE academy.assignment_drafts (
  course_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id text NOT NULL,
  draft_text text NOT NULL CHECK (length(draft_text) <= 30000),
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(assignment_id, student_id),
  FOREIGN KEY(course_id, assignment_id) REFERENCES academy.assignments(course_id, id),
  FOREIGN KEY(course_id, student_id) REFERENCES academy.enrollments(course_id, user_id)
);
CREATE TABLE academy.assignment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id text NOT NULL,
  attempt integer NOT NULL CHECK (attempt > 0),
  answer text NOT NULL CHECK (length(trim(answer)) BETWEEN 1 AND 30000),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','needs_revision','graded')),
  score integer CHECK (score >= 0),
  feedback text NOT NULL DEFAULT '' CHECK (length(feedback) <= 12000),
  reviewer_id text,
  reviewed_at timestamptz,
  CHECK ((status = 'graded') = (score IS NOT NULL)),
  CHECK ((status = 'submitted') = (reviewed_at IS NULL)),
  CHECK ((status = 'submitted') = (reviewer_id IS NULL)),
  UNIQUE(assignment_id, student_id, attempt),
  FOREIGN KEY(course_id, assignment_id) REFERENCES academy.assignments(course_id, id),
  FOREIGN KEY(course_id, student_id) REFERENCES academy.enrollments(course_id, user_id)
);
