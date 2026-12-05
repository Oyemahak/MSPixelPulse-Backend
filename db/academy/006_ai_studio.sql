CREATE TABLE academy.ai_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled boolean NOT NULL DEFAULT true,
  model text,
  daily_cents integer NOT NULL DEFAULT 100 CHECK (daily_cents BETWEEN 1 AND 50000),
  monthly_cents integer NOT NULL DEFAULT 1000 CHECK (monthly_cents BETWEEN 1 AND 100000),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (daily_cents <= monthly_cents)
);
INSERT INTO academy.ai_settings DEFAULT VALUES;

CREATE TABLE academy.ai_generations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id text NOT NULL,
  course_id uuid REFERENCES academy.courses(id),
  source_hash text NOT NULL,
  request_key uuid NOT NULL,
  model text NOT NULL,
  kind text NOT NULL,
  status text NOT NULL CHECK (status IN ('reserved','succeeded','rejected','uncertain')),
  billed_nanos bigint NOT NULL CHECK (billed_nanos >= 0),
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  result jsonb,
  saved_course_id uuid REFERENCES academy.courses(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (actor_id, request_key)
);
CREATE INDEX ai_generations_period_idx ON academy.ai_generations(created_at);
CREATE INDEX ai_generations_actor_hash_idx ON academy.ai_generations(actor_id,source_hash,created_at DESC);

CREATE TABLE academy.ai_files (
  generation_id uuid NOT NULL REFERENCES academy.ai_generations(id),
  lesson_id uuid NOT NULL REFERENCES academy.lessons(id),
  module_index integer NOT NULL,
  format text NOT NULL CHECK (format IN ('pdf','pptx')),
  material_id uuid NOT NULL REFERENCES academy.materials(id) ON DELETE CASCADE,
  PRIMARY KEY (generation_id,lesson_id,module_index,format)
);
