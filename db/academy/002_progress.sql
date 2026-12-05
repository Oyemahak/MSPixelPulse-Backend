CREATE TABLE academy.lesson_progress (
  lesson_id uuid NOT NULL REFERENCES academy.lessons(id) ON DELETE CASCADE,
  user_id text NOT NULL CHECK (trim(user_id) <> ''),
  completed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lesson_id, user_id)
);
CREATE INDEX lesson_progress_user_idx ON academy.lesson_progress(user_id, lesson_id);
