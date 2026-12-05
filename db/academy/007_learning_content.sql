ALTER TABLE academy.courses ADD COLUMN description_html text;
ALTER TABLE academy.modules ADD COLUMN description_html text;
ALTER TABLE academy.lessons ADD COLUMN instructions_html text;

ALTER TABLE academy.assignments
  ALTER COLUMN max_marks DROP NOT NULL,
  ADD COLUMN instructions_html text,
  ADD COLUMN lesson_id uuid REFERENCES academy.lessons(id);
CREATE INDEX assignments_lesson_idx ON academy.assignments(lesson_id);

ALTER TABLE academy.assignment_drafts ADD COLUMN draft_html text;
ALTER TABLE academy.assignment_attempts
  ADD COLUMN answer_html text,
  ADD COLUMN feedback_html text,
  DROP CONSTRAINT assignment_attempts_status_check;
ALTER TABLE academy.assignment_attempts
  ADD CONSTRAINT assignment_attempts_status_check
  CHECK (status IN ('submitted','needs_revision','graded','completed'));

CREATE TABLE academy.assignment_files (
  id uuid PRIMARY KEY,
  course_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id text NOT NULL,
  attempt_id uuid REFERENCES academy.assignment_attempts(id),
  drive_file_id text NOT NULL UNIQUE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 180),
  mime_type text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 52428800),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (course_id, assignment_id) REFERENCES academy.assignments(course_id, id),
  FOREIGN KEY (course_id, student_id) REFERENCES academy.enrollments(course_id, user_id)
);
CREATE INDEX assignment_files_owner_idx ON academy.assignment_files(assignment_id, student_id, attempt_id);

ALTER TABLE academy.materials ALTER COLUMN drive_file_id DROP NOT NULL;
ALTER TABLE academy.materials ALTER COLUMN mime_type DROP NOT NULL;
ALTER TABLE academy.materials ALTER COLUMN size_bytes DROP NOT NULL;
ALTER TABLE academy.materials ADD COLUMN url text;
ALTER TABLE academy.materials ADD COLUMN position integer CHECK (position > 0);
ALTER TABLE academy.materials
  ADD CONSTRAINT academy_material_file_or_link
  CHECK (
    (url IS NULL AND drive_file_id IS NOT NULL AND mime_type IS NOT NULL AND size_bytes IS NOT NULL)
    OR
    (url IS NOT NULL AND drive_file_id IS NULL AND mime_type IS NULL AND size_bytes IS NULL)
  );
CREATE INDEX academy_material_order_idx ON academy.materials(lesson_id,position,created_at);
