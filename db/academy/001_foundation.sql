-- Applied inside a transaction by scripts/academy/migrate.mjs.
CREATE TABLE academy.courses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  slug text NOT NULL UNIQUE CHECK (length(slug) <= 160 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('public','private')),
  description text NOT NULL DEFAULT '',
  estimated_minutes integer CHECK (estimated_minutes > 0),
  hourly_rate_cents integer CHECK (hourly_rate_cents >= 0),
  currency char(3) NOT NULL DEFAULT 'CAD',
  created_by text NOT NULL CHECK (trim(created_by) <> ''),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX courses_creator_idx ON academy.courses(created_by);
CREATE TABLE academy.course_tutors (
  course_id uuid NOT NULL REFERENCES academy.courses(id),
  user_id text NOT NULL CHECK (trim(user_id) <> ''),
  PRIMARY KEY (course_id, user_id)
);
CREATE INDEX tutors_user_idx ON academy.course_tutors(user_id, course_id);
CREATE TABLE academy.enrollments (
  course_id uuid NOT NULL REFERENCES academy.courses(id),
  user_id text NOT NULL CHECK (trim(user_id) <> ''),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','withdrawn')),
  enrolled_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (course_id, user_id)
);
CREATE INDEX enrollments_user_idx ON academy.enrollments(user_id, status);
CREATE TABLE academy.modules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES academy.courses(id),
  position integer NOT NULL CHECK (position > 0),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '',
  estimated_minutes integer CHECK (estimated_minutes > 0),
  UNIQUE (course_id, position) DEFERRABLE INITIALLY IMMEDIATE
);
CREATE TABLE academy.lessons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module_id uuid NOT NULL REFERENCES academy.modules(id),
  position integer NOT NULL CHECK (position > 0),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  instructions text NOT NULL DEFAULT '',
  UNIQUE (module_id, position) DEFERRABLE INITIALLY IMMEDIATE
);
CREATE TABLE academy.audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id text NOT NULL CHECK (trim(actor_id) <> ''),
  action text NOT NULL,
  course_id uuid REFERENCES academy.courses(id),
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_course_idx ON academy.audit_events(course_id, recorded_at);
