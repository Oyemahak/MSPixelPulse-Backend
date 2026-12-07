ALTER TABLE academy.materials
  ADD COLUMN presentation_id uuid,
  ADD CONSTRAINT academy_material_preview_requires_pdf
    CHECK (presentation_id IS NULL OR (mime_type IS NOT NULL AND mime_type = 'application/pdf'));

CREATE UNIQUE INDEX academy_material_lesson_file
  ON academy.materials(lesson_id, id);

ALTER TABLE academy.materials
  ADD CONSTRAINT academy_material_preview_lesson
    FOREIGN KEY (lesson_id, presentation_id) REFERENCES academy.materials(lesson_id, id);

WITH pairs AS (
  SELECT source.id AS presentation_id, preview.id AS preview_id,
    count(*) OVER (PARTITION BY source.id) AS previews,
    count(*) OVER (PARTITION BY preview.id) AS presentations
  FROM academy.materials source
  JOIN academy.materials preview ON preview.lesson_id = source.lesson_id
    AND lower(preview.name) = regexp_replace(lower(source.name), '[.]pptx$', '') || '-slides.pdf'
  WHERE source.mime_type = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    AND preview.mime_type = 'application/pdf'
    AND source.archived_at IS NULL AND preview.archived_at IS NULL
)
UPDATE academy.materials AS preview SET presentation_id = pairs.presentation_id
FROM pairs
WHERE preview.id = pairs.preview_id AND pairs.previews = 1 AND pairs.presentations = 1;

CREATE UNIQUE INDEX academy_material_active_slide_preview
  ON academy.materials(presentation_id)
  WHERE presentation_id IS NOT NULL AND archived_at IS NULL;
