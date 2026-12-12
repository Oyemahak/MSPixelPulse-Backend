-- Guided Learning: a simple Learn → Quick Quiz → Completed experience that a course can switch on.
ALTER TABLE academy.courses ADD COLUMN learning_mode text NOT NULL DEFAULT 'standard'
  CHECK (learning_mode IN ('standard', 'guided'));

-- A lesson stays a private draft until the tutor releases it. Existing lessons remain available.
ALTER TABLE academy.lessons ADD COLUMN released boolean NOT NULL DEFAULT true;

-- An optional line the tutor writes for the moment a student finishes the lesson.
ALTER TABLE academy.lessons ADD COLUMN completion_message text NOT NULL DEFAULT ''
  CHECK (length(completion_message) <= 200);

UPDATE academy.courses SET learning_mode = 'guided' WHERE slug = 'digital-life-mastery';

-- Digital Life Mastery follows what is actually taught. Only Day 1 has been taught, so the
-- prepared future lessons become drafts. Lessons a student has already completed are never hidden.
UPDATE academy.lessons l SET released = false
FROM academy.modules m JOIN academy.courses c ON c.id = m.course_id
WHERE l.module_id = m.id AND c.slug = 'digital-life-mastery'
  AND l.title <> 'Day 1 — Getting Comfortable with Your MacBook'
  AND NOT EXISTS (SELECT 1 FROM academy.lesson_progress p WHERE p.lesson_id = l.id);

-- Where each student stopped in a lesson's slides, so they can continue later.
CREATE TABLE academy.lesson_positions (
  lesson_id uuid NOT NULL REFERENCES academy.lessons(id) ON DELETE CASCADE,
  student_id text NOT NULL CHECK (trim(student_id) <> ''),
  slide integer NOT NULL CHECK (slide BETWEEN 1 AND 500),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lesson_id, student_id)
);

-- Optional, private feedback a student may leave after finishing a lesson.
CREATE TABLE academy.lesson_feedback (
  lesson_id uuid NOT NULL REFERENCES academy.lessons(id) ON DELETE CASCADE,
  student_id text NOT NULL CHECK (trim(student_id) <> ''),
  course_id uuid NOT NULL REFERENCES academy.courses(id),
  feeling text CHECK (feeling IN ('loved', 'helpful', 'practice')),
  next_session text CHECK (next_session IN ('excited', 'looking_forward', 'question')),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lesson_id, student_id)
);
CREATE INDEX lesson_feedback_course ON academy.lesson_feedback(course_id, updated_at DESC);

-- Pictures for the visual library (app icons, symbols), kept private and served only to signed-in people.
-- data is the full picture used when slides are built; thumb is the small copy shown in lessons and quizzes.
CREATE TABLE academy.asset_images (
  key text PRIMARY KEY CHECK (key ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  data bytea NOT NULL CHECK (octet_length(data) BETWEEN 8 AND 262144),
  thumb bytea CHECK (thumb IS NULL OR octet_length(thumb) BETWEEN 8 AND 65536),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Studio can prepare a complete guided lesson (slides, preview and quiz) as one reviewed draft.
ALTER TABLE academy.ai_actions DROP CONSTRAINT ai_actions_kind_check;
ALTER TABLE academy.ai_actions ADD CONSTRAINT ai_actions_kind_check CHECK (kind IN (
  'create_course','add_module','add_lesson','improve_lesson','lesson_visuals','quiz','presentation',
  'rename','describe','move_lesson','archive_materials','guided_lesson'
));
