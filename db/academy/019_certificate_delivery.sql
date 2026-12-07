ALTER TABLE academy.certificates
  DROP CONSTRAINT certificates_completed_minutes_check,
  ADD CHECK (completed_minutes >= 0),
  ADD COLUMN completion_method text NOT NULL DEFAULT 'attendance'
    CHECK (completion_method IN ('attendance','quiz'));

CREATE TABLE academy.certificate_deliveries (
  course_id uuid NOT NULL,
  student_id text NOT NULL,
  certificate_id uuid REFERENCES academy.certificates(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','blocked','cancelled')),
  queued_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  leased_until timestamptz,
  first_send_at timestamptz,
  sent_at timestamptz,
  provider_id text,
  recipient_email text,
  suggestions jsonb,
  PRIMARY KEY (course_id,student_id),
  FOREIGN KEY (course_id,student_id) REFERENCES academy.enrollments(course_id,user_id)
);
