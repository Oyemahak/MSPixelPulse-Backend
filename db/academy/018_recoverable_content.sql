ALTER TABLE academy.materials
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN version_group_id uuid;
CREATE UNIQUE INDEX academy_material_active_revision
  ON academy.materials(lesson_id,coalesce(version_group_id,id))
  WHERE archived_at IS NULL;

ALTER TABLE academy.ai_proposals DROP CONSTRAINT ai_proposals_operation_check;
ALTER TABLE academy.ai_proposals ADD CHECK (operation IN (
  'course-description', 'module-description', 'lesson', 'assignment', 'add-lessons', 'add-modules', 'update-lessons'
));
