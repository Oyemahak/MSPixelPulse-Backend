# MSPixelPulse Academy implementation status

Updated December 5, 2026. The Academy administration route is
`/admin/training`. Students and tutors use the existing `/login` page.

## Academy workflow

- Every active portal admin can create a student from Academy, enroll a
  student in a course and assign a tutor. Admins and authorized tutors
  manage the course workspace. Students see published courses where
  they have an active enrollment.
- Staff can add modules and edit lessons while a course stays published.
  Students can resume the course, mark lessons complete and see progress.
- Staff can add PDFs, photos, MP4 video and supported audio up to 50 MB.
  Uploads go to the private Academy folder in Google Drive. Each download
  checks the signed-in user's course access.
- Students can save and submit text assignments and revise when requested.
  Tutors and admins can review, grade and write feedback.
- Optional Claude drafting sends the staff-entered topic. It returns
  editable text and requires an explicit save. Each staff account can
  generate up to eight drafts per hour.
- Digital Life Mastery is an initial private draft outline. The administrator
  supplies lesson content, publishes the course and enrolls the student.

## Hosting and storage

Google Sheets remains the account store. The isolated `academy` PostgreSQL
schema stores Academy records and references stable account IDs. Production
and staging use separate Neon branches. The Vercel runtime role can use the
schema but cannot change it or delete audit records.

`ACADEMY_DATABASE_URL` is the runtime connection. Apply checksum-tracked
migrations with `ACADEMY_MIGRATION_DATABASE_URL` using the owning database
role. Add a new migration to correct an applied schema. Roll back Vercel
deployments independently if needed. Additive migrations can remain in
place during a code rollback.

The app uses the existing Drive OAuth identity and a managed Academy folder
under the agency's private Drive root. Set `ACADEMY_DRIVE_FOLDER_ID` only
when there is a dedicated private folder that the existing identity can
read and write. `supportsAllDrives` enables Workspace shared-drive file
access. Switching the upload folder leaves older material records intact.

Set `ANTHROPIC_API_KEY` and `ACADEMY_CLAUDE_MODEL` in the backend deployment
to enable live drafting. Keep those values out of the frontend.

## Verification

The backend and frontend suites pass. Local HTTP tests use PostgreSQL and
disposable roles. They cover course visibility, materials authorization,
draft generation quotas, lesson progress, and assignment submission and
review. The staged Neon database passed migration and runtime role checks.
The private Drive upload and download smoke check used a disposable file
and cleaned it up. Frontend lint and the production build pass.

See [ROADMAP.md](ROADMAP.md) for remaining work.
