ALTER TABLE academy.audit_events
  ADD COLUMN subject_user_id text CHECK (trim(subject_user_id) <> '');
