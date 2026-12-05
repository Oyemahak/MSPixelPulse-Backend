ALTER TABLE academy.session_attendees
  ADD COLUMN billing_hourly_rate_cents integer CHECK (billing_hourly_rate_cents BETWEEN 0 AND 1000000),
  ADD UNIQUE (session_id, course_id, student_id);

UPDATE academy.session_attendees a SET billing_hourly_rate_cents=coalesce(e.hourly_rate_cents,c.hourly_rate_cents)
FROM academy.enrollments e JOIN academy.courses c ON c.id=e.course_id
WHERE a.course_id=e.course_id AND a.student_id=e.user_id AND a.attendance='present' AND e.fixed_price_cents IS NULL;

ALTER TABLE academy.payments
  ADD COLUMN session_id uuid,
  ADD FOREIGN KEY (session_id, course_id, student_id) REFERENCES academy.session_attendees(session_id, course_id, student_id),
  DROP CONSTRAINT payments_amount_cents_check,
  ADD CONSTRAINT payments_amount_cents_check CHECK (amount_cents BETWEEN 1 AND 12000000);
CREATE INDEX academy_payments_session ON academy.payments (session_id, student_id) WHERE session_id IS NOT NULL;

CREATE TABLE academy.session_payment_updates (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL,
  student_id text NOT NULL,
  actor_id text NOT NULL,
  request jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (session_id, student_id) REFERENCES academy.session_attendees(session_id, student_id)
);

CREATE VIEW academy.hourly_session_bills AS
SELECT a.session_id, a.course_id, a.student_id, s.starts_at, c.title, a.actual_minutes,
  effective.rate AS hourly_rate_cents,
  ((a.actual_minutes * effective.rate + 30) / 60)::int AS billed_cents
FROM academy.session_attendees a
JOIN academy.sessions s ON s.id=a.session_id
JOIN academy.enrollments e ON e.course_id=a.course_id AND e.user_id=a.student_id
JOIN academy.courses c ON c.id=a.course_id
CROSS JOIN LATERAL (SELECT coalesce(a.billing_hourly_rate_cents,
  CASE WHEN e.fixed_price_cents IS NULL THEN coalesce(e.hourly_rate_cents,c.hourly_rate_cents) END) AS rate) effective
WHERE a.attendance='present' AND s.state<>'cancelled' AND effective.rate IS NOT NULL;
