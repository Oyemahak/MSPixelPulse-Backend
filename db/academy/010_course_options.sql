ALTER TABLE academy.courses
  ADD COLUMN cover_url text,
  ADD COLUMN require_all_lessons boolean NOT NULL DEFAULT true,
  ADD COLUMN require_all_assignments boolean NOT NULL DEFAULT true,
  ADD COLUMN certificate_enabled boolean NOT NULL DEFAULT true;
