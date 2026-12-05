CREATE TABLE academy.ai_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  generation_id uuid NOT NULL REFERENCES academy.ai_generations(id),
  course_id uuid NOT NULL REFERENCES academy.courses(id),
  actor_id text NOT NULL,
  operation text NOT NULL CHECK (operation IN (
    'course-description', 'module-description', 'lesson', 'assignment', 'add-lessons', 'add-modules'
  )),
  target_id uuid NOT NULL,
  fingerprint text NOT NULL,
  previous jsonb NOT NULL,
  proposed jsonb NOT NULL,
  state text NOT NULL DEFAULT 'review' CHECK (state IN ('review', 'applied', 'restored')),
  created_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz,
  restored_at timestamptz,
  UNIQUE (generation_id, fingerprint)
);

CREATE INDEX ai_proposals_actor_history ON academy.ai_proposals(actor_id, created_at DESC);

ALTER TABLE academy.ai_settings
  ADD COLUMN hourly_request_limit integer NOT NULL DEFAULT 8 CHECK (hourly_request_limit BETWEEN 1 AND 60);
