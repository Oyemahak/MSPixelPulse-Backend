ALTER TABLE academy.lessons
  ADD COLUMN learning_blocks jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(learning_blocks) = 'array'),
  ADD COLUMN learning_blocks_version integer NOT NULL DEFAULT 0
    CHECK (learning_blocks_version >= 0);
