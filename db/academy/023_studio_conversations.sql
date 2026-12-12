CREATE TABLE academy.ai_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id text NOT NULL CHECK (trim(actor_id) <> ''),
  course_id uuid REFERENCES academy.courses(id),
  context jsonb NOT NULL DEFAULT '{}'::jsonb,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
  summary text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX ai_conversations_actor_idx ON academy.ai_conversations(actor_id, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE academy.ai_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES academy.ai_conversations(id),
  role text NOT NULL CHECK (role IN ('user','assistant')),
  content text NOT NULL,
  question text NOT NULL DEFAULT '',
  mode text,
  generation_id uuid REFERENCES academy.ai_generations(id),
  superseded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_messages_conversation_idx ON academy.ai_messages(conversation_id, created_at);
CREATE UNIQUE INDEX ai_messages_generation_idx ON academy.ai_messages(generation_id) WHERE generation_id IS NOT NULL;

CREATE TABLE academy.ai_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES academy.ai_conversations(id),
  message_id uuid NOT NULL REFERENCES academy.ai_messages(id),
  actor_id text NOT NULL CHECK (trim(actor_id) <> ''),
  course_id uuid REFERENCES academy.courses(id),
  position integer NOT NULL DEFAULT 1,
  kind text NOT NULL CHECK (kind IN (
    'create_course','add_module','add_lesson','improve_lesson','lesson_visuals','quiz','presentation',
    'rename','describe','move_lesson','archive_materials'
  )),
  target jsonb NOT NULL DEFAULT '{}'::jsonb,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  instruction text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT 'planned' CHECK (state IN (
    'planned','preparing','ready','applied','restored','discarded','failed'
  )),
  payload jsonb,
  previous jsonb,
  outcome jsonb,
  generation_id uuid REFERENCES academy.ai_generations(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  prepared_at timestamptz,
  applied_at timestamptz,
  restored_at timestamptz
);
CREATE INDEX ai_actions_conversation_idx ON academy.ai_actions(conversation_id, created_at, position);

-- A conversation turn can prepare several reviewed drafts, so the per-staff hourly request
-- allowance grows where it still has the original default. Daily and monthly budgets are unchanged.
UPDATE academy.ai_settings SET hourly_request_limit = 30 WHERE hourly_request_limit = 8;
ALTER TABLE academy.ai_settings ALTER COLUMN hourly_request_limit SET DEFAULT 30;
