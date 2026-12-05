# MSPixelPulse Academy implementation status

Updated December 5, 2026. Backend and frontend work is on the local
`feature/academy-foundation` branches.

## Working locally

- Existing login, session checks and administrator provisioning support the
  tutor and student roles. The existing agency role checks still apply.
- Administrators can enroll a student and assign a tutor. Tutors and
  administrators can create draft courses. A student can open a published
  course with an active enrollment. Tutors can open courses they own or are
  assigned to.
- Staff can add modules and written lessons to a draft. Students can resume
  the course, mark lessons complete and see their completion count.
- Staff can set text assignments. Students can save drafts, submit work and
  revise when requested. Tutors and administrators can review, grade and
  write feedback. Revision tokens protect against stale edits and submitted
  attempts are retained.
- The Digital Life Mastery outline can be imported as a private draft.
  Assignment, lesson and enrollment checks use disposable local data.

## Data and permissions

Google Sheets remains the account store. Academy course, membership,
progress, assignment and audit records use the isolated `academy` PostgreSQL
schema. Academy records refer to the existing stable account IDs. This
milestone uses written content and submissions. Google Drive integration for
Academy materials and attachments is pending.

`ACADEMY_DATABASE_URL` is for application runtime. The migration script uses
`ACADEMY_MIGRATION_DATABASE_URL` for the intended database. Migrations are
applied in order, in a transaction, and checked against recorded checksums.
Add a new migration to correct an applied schema. The local verification
used embedded PostgreSQL fixtures. Hosted database permissions, provider
access, migration backups and rollback are still to be verified in staging.

## Verification

- Backend 159/159 tests passed, including real HTTP requests through the
  Academy router against an embedded PostgreSQL fixture. The auth tests
  cover account provisioning, suspension, password reset and role change.
- Frontend 35/35 tests passed. ESLint and the Vite production build passed.
- Local browser verification covered admin enrollment, tutor grading,
  student lesson progress, draft persistence after reload, text submission,
  grade visibility after signing in again and an unenrolled account with an
  empty course list. The tutor assignment page had no horizontal overflow in
  light or dark mode at 1440, 1024, 768, 430, 390 and 375 pixels.

No Academy code was pushed or deployed in this milestone. No hosted database
or student record was changed. See [ROADMAP.md](ROADMAP.md) for the next slice.
