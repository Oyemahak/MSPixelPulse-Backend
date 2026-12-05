ALTER TABLE academy.courses ADD COLUMN progression_mode text NOT NULL DEFAULT 'free'
  CHECK (progression_mode IN ('free', 'lesson', 'assignment', 'module'));

CREATE TABLE academy.lesson_progression_overrides (
  course_id uuid NOT NULL,
  student_id text NOT NULL,
  lesson_id uuid NOT NULL REFERENCES academy.lessons(id) ON DELETE CASCADE,
  granted_by text NOT NULL CHECK (trim(granted_by) <> ''),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 300),
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (course_id, student_id, lesson_id),
  FOREIGN KEY (course_id, student_id) REFERENCES academy.enrollments(course_id, user_id)
);

UPDATE academy.courses SET progression_mode = 'assignment' WHERE slug = 'digital-life-mastery';
