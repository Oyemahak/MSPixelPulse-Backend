CREATE TABLE academy.materials (
  id uuid PRIMARY KEY,
  lesson_id uuid NOT NULL REFERENCES academy.lessons(id),
  drive_file_id text NOT NULL UNIQUE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 180),
  mime_type text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 52428800),
  uploaded_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX materials_lesson_idx ON academy.materials(lesson_id, created_at);

CREATE TABLE academy.generation_budget (
  user_id text PRIMARY KEY,
  hour_bucket timestamptz NOT NULL,
  requests integer NOT NULL CHECK (requests BETWEEN 1 AND 8)
);
