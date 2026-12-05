ALTER TABLE academy.enrollments
  ADD COLUMN assigned_tutor_id text,
  ADD COLUMN hourly_rate_cents integer CHECK (hourly_rate_cents BETWEEN 0 AND 1000000),
  ADD COLUMN fixed_price_cents integer CHECK (fixed_price_cents BETWEEN 0 AND 10000000),
  ADD COLUMN planned_minutes integer CHECK (planned_minutes BETWEEN 15 AND 60000),
  ADD CONSTRAINT enrollments_single_price CHECK (hourly_rate_cents IS NULL OR fixed_price_cents IS NULL);

CREATE TABLE academy.tutor_profiles (
  user_id text PRIMARY KEY,
  biography text NOT NULL DEFAULT '' CHECK (length(biography) <= 2400),
  specialties text NOT NULL DEFAULT '' CHECK (length(specialties) <= 400)
);

CREATE TABLE academy.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES academy.courses(id),
  module_id uuid REFERENCES academy.modules(id),
  tutor_id text NOT NULL,
  starts_at timestamptz NOT NULL,
  scheduled_minutes integer NOT NULL CHECK (scheduled_minutes BETWEEN 15 AND 720),
  delivery text NOT NULL CHECK (delivery IN ('in_person', 'online')),
  location text NOT NULL DEFAULT '' CHECK (length(location) <= 500),
  state text NOT NULL DEFAULT 'scheduled' CHECK (state IN ('scheduled', 'rescheduled', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, course_id)
);
CREATE INDEX academy_sessions_tutor_time ON academy.sessions (tutor_id, starts_at);
CREATE INDEX academy_sessions_course_time ON academy.sessions (course_id, starts_at);

CREATE TABLE academy.session_attendees (
  session_id uuid NOT NULL,
  course_id uuid NOT NULL,
  student_id text NOT NULL,
  attendance text NOT NULL DEFAULT 'pending' CHECK (attendance IN ('pending', 'present', 'absent')),
  actual_minutes integer CHECK (actual_minutes BETWEEN 1 AND 720),
  confirmed_at timestamptz,
  confirmed_by text,
  CHECK ((attendance = 'present') = (actual_minutes IS NOT NULL)),
  CHECK ((attendance = 'pending') = (confirmed_at IS NULL)),
  CHECK ((attendance = 'pending') = (confirmed_by IS NULL)),
  PRIMARY KEY (session_id, student_id),
  FOREIGN KEY (session_id, course_id) REFERENCES academy.sessions(id, course_id),
  FOREIGN KEY (course_id, student_id) REFERENCES academy.enrollments(course_id, user_id)
);
CREATE INDEX academy_attendees_student ON academy.session_attendees (student_id, course_id);

CREATE TABLE academy.payments (
  id uuid PRIMARY KEY,
  course_id uuid NOT NULL,
  student_id text NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents BETWEEN 1 AND 10000000),
  paid_at date NOT NULL,
  method text NOT NULL CHECK (method IN ('cash', 'e_transfer', 'card', 'other')),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 500),
  recorded_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by text,
  void_reason text CHECK (length(void_reason) BETWEEN 1 AND 500),
  CHECK ((voided_at IS NULL) = (voided_by IS NULL)),
  CHECK ((voided_at IS NULL) = (void_reason IS NULL)),
  FOREIGN KEY (course_id, student_id) REFERENCES academy.enrollments(course_id, user_id)
);
CREATE INDEX academy_payments_enrollment ON academy.payments (course_id, student_id, paid_at);

CREATE TABLE academy.certificate_template (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  signer_name text NOT NULL CHECK (length(signer_name) BETWEEN 1 AND 120),
  signer_title text NOT NULL DEFAULT 'Authorized signatory' CHECK (length(signer_title) BETWEEN 1 AND 80),
  signature_png bytea NOT NULL CHECK (octet_length(signature_png) BETWEEN 1 AND 250000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL
);

CREATE TABLE academy.certificates (
  id uuid PRIMARY KEY,
  number text NOT NULL UNIQUE,
  verification_code text NOT NULL UNIQUE CHECK (length(verification_code) = 32),
  course_id uuid NOT NULL,
  student_id text NOT NULL,
  recipient_name text NOT NULL,
  course_title text NOT NULL,
  tutor_name text NOT NULL,
  completed_minutes integer NOT NULL CHECK (completed_minutes > 0),
  completed_at date NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  issued_by text NOT NULL,
  pdf bytea NOT NULL,
  replaced_certificate_id uuid REFERENCES academy.certificates(id),
  revoked_at timestamptz,
  revoked_by text,
  revoke_reason text CHECK (length(revoke_reason) BETWEEN 1 AND 500),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL)),
  FOREIGN KEY (course_id, student_id) REFERENCES academy.enrollments(course_id, user_id)
);
CREATE UNIQUE INDEX academy_active_certificates ON academy.certificates (course_id, student_id) WHERE revoked_at IS NULL;
CREATE INDEX academy_certificates_student ON academy.certificates (student_id, issued_at);

CREATE TABLE academy.course_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL,
  student_id text NOT NULL,
  question text NOT NULL CHECK (length(trim(question)) BETWEEN 1 AND 2000),
  answer text CHECK (length(trim(answer)) BETWEEN 1 AND 3000),
  asked_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  answered_by text,
  CHECK ((answer IS NULL) = (answered_at IS NULL)),
  CHECK ((answer IS NULL) = (answered_by IS NULL)),
  FOREIGN KEY (course_id, student_id) REFERENCES academy.enrollments(course_id, user_id)
);
CREATE INDEX academy_questions_course ON academy.course_questions (course_id, asked_at);
