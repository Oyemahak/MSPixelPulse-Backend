ALTER TABLE academy.course_questions
  ADD COLUMN lesson_id uuid REFERENCES academy.lessons(id) ON DELETE SET NULL,
  ADD COLUMN resolved_at timestamptz;

CREATE TABLE academy.course_question_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL REFERENCES academy.course_questions(id) ON DELETE CASCADE,
  author_role text NOT NULL CHECK (author_role IN ('student', 'tutor')),
  message text NOT NULL CHECK (length(trim(message)) BETWEEN 1 AND 3000),
  position integer NOT NULL CHECK (position > 0),
  posted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (question_id, position),
  UNIQUE (question_id, id)
);

CREATE TABLE academy.course_question_files (
  id uuid PRIMARY KEY,
  question_id uuid NOT NULL REFERENCES academy.course_questions(id) ON DELETE CASCADE,
  reply_id uuid,
  drive_file_id text NOT NULL,
  name text NOT NULL,
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif')),
  FOREIGN KEY (question_id, reply_id) REFERENCES academy.course_question_replies (question_id, id) ON DELETE CASCADE
);
CREATE INDEX course_question_files_question ON academy.course_question_files(question_id);
