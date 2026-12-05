CREATE TABLE academy.recurring_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL,
  student_id text NOT NULL,
  tutor_id text NOT NULL,
  weekdays smallint[] NOT NULL CHECK (cardinality(weekdays) BETWEEN 1 AND 7 AND weekdays <@ ARRAY[0,1,2,3,4,5,6]::smallint[]),
  interval_weeks integer NOT NULL CHECK (interval_weeks BETWEEN 1 AND 12),
  start_date date,
  start_time time,
  end_date date,
  occurrences integer CHECK (occurrences BETWEEN 1 AND 260),
  scheduled_minutes integer NOT NULL CHECK (scheduled_minutes BETWEEN 15 AND 720),
  delivery text NOT NULL CHECK (delivery IN ('in_person','online')),
  location text NOT NULL DEFAULT '',
  state text NOT NULL CHECK (state IN ('draft','active','paused','ended')),
  version integer NOT NULL DEFAULT 1,
  next_refresh_date date,
  last_conflict_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (course_id,student_id) REFERENCES academy.enrollments(course_id,user_id),
  CHECK ((start_date IS NULL) = (start_time IS NULL)),
  CHECK (state<>'active' OR start_date IS NOT NULL),
  CHECK (end_date IS NULL OR end_date>=start_date)
);
CREATE UNIQUE INDEX recurring_schedule_membership ON academy.recurring_schedules(course_id,student_id)
  WHERE state<>'ended';
ALTER TABLE academy.sessions
  ADD COLUMN recurring_schedule_id uuid REFERENCES academy.recurring_schedules(id),
  ADD COLUMN recurrence_date date,
  ADD COLUMN recurrence_version integer,
  ADD UNIQUE(recurring_schedule_id,recurrence_date,recurrence_version);
