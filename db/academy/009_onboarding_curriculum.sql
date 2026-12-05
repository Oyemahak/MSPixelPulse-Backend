CREATE TABLE academy.password_setup (
  user_id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  established_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE academy.lesson_teaching_notes (
  lesson_id uuid PRIMARY KEY REFERENCES academy.lessons(id),
  notes text NOT NULL DEFAULT '',
  criteria jsonb NOT NULL DEFAULT '[]'::jsonb,
  quiz jsonb NOT NULL DEFAULT '[]'::jsonb,
  revision_script text NOT NULL DEFAULT ''
);

CREATE TABLE academy.curriculum_import_items (
  course_id uuid NOT NULL REFERENCES academy.courses(id),
  item_key text NOT NULL,
  module_id uuid NOT NULL REFERENCES academy.modules(id),
  lesson_id uuid NOT NULL REFERENCES academy.lessons(id),
  assignment_id uuid NOT NULL REFERENCES academy.assignments(id),
  PRIMARY KEY (course_id,item_key)
);
