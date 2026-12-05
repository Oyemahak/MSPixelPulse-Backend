# Manage MSPixelPulse Academy

## Open the workspace

- [Admin Academy](https://mspixelpulse.com/admin/training)
- [Student and tutor sign-in](https://mspixelpulse.com/login)
- [AI Course Studio](https://mspixelpulse.com/admin/training/studio)
- [People and enrollments](https://mspixelpulse.com/admin/training/operations?section=enrollments)
- [Schedule](https://mspixelpulse.com/admin/training/operations?section=schedule)
- [Attendance](https://mspixelpulse.com/admin/training/operations?section=attendance)
- [Payments](https://mspixelpulse.com/admin/training/operations?section=payments)
- [Certificates](https://mspixelpulse.com/admin/training/operations?section=certificates)

## Courses and lessons

Choose **Create manually** to make a draft. Open **Lessons** to add modules
and lessons. The up and down controls change their order. Open **Assignments**
to add or edit homework and optionally attach it to a lesson. The lesson's
material controls upload, rename, order, replace, or remove an item.

Open **Manage** to publish or archive a course and set when the next lesson
opens. In assignment mode, submitting practice or tutor-confirmed
completion unlocks the next lesson. For an exception, open the target
lesson, choose **Unlock for a student**, and enter a reason.

Students can read a private PDF directly in **Lesson materials**. Provide a
PDF guide when uploading an editable PowerPoint for staff. Certificate PDF
downloads remain available to their recipients.

## Draft with Claude

Open **AI Course Studio**, choose a course or select the new course option,
and describe the content you want. The quick actions select output formats.
For an existing course, choose a lesson for context. Review and edit the draft.

- **Save as private course draft** creates a new unpublished course.
- **PowerPoint** or **PDF** exports a generated document. **Attach** adds the
  chosen document to a lesson.
- **Use this draft in the course** previews supported text changes and
  additions. **Apply reviewed change** writes the selection. For text
  replacements, **Restore previous text** is available after applying while
  the current editor still contains that change.
- Draft actions inside lesson and homework editors let you review text
  before inserting it. Save the editor to publish your edits to a live course.

Open **Settings → AI settings** to check the provider, choose a model, and
change spending or hourly request caps. The existing Academy caps are USD
$1 per day and USD $10 per month. Studio history opens recent drafts.

## Enroll and schedule

Use **People → Students** or **Tutors** to add an account and prepare its
one-use setup link. In **Enrollments**, select the student and course, then
set the tutor and price if known. Choose an hourly rate or a fixed amount.
After confirmation, use **Set up a schedule** to preselect the enrollment.

Use **Schedule a class** for one class or **Set up a repeat schedule** for
weekly or multi-week classes. Select weekdays, duration and format. Enter
both the Toronto start date and time to activate. Leave both blank to save
a draft. Leave the end date and class count blank for a running schedule.

Use **Change this class** for one occurrence. Use **Change future classes**,
**Pause**, or **End schedule** for the series. Delivered sessions and their
attendance remain in the records.

## Record payments and certificates

Record confirmed attendance and actual minutes under **Attendance**.
For a completed hourly class, **Payments** calculates the charge from the
actual duration and the rate recorded for that class. Use **Paid** for
the remaining balance or **Partially paid** to enter the amount received
by Interac e-Transfer. Select the date the money was received. To correct a
record, **Mark unpaid** reverses the recorded transfers with an audit reason.
Students can see their own session dates, recorded transfers, and balance
under **My Payments**.

Save the authorized signature PNG under **Settings**. In **Certificates**,
choose a qualifying enrollment and use **Check and issue**. Attendance and
the configured course requirements determine eligibility.

## Optional Google Calendar connection

Create a dedicated Academy calendar while signed in to the approved
MSPixelPulse Workspace account. Authorize an OAuth client with the
`calendar.events.owned` scope and configure the backend production
environment with `ACADEMY_CALENDAR_ID`, `ACADEMY_CALENDAR_CLIENT_ID`,
`ACADEMY_CALENDAR_CLIENT_SECRET` and `ACADEMY_CALENDAR_REFRESH_TOKEN`.
Use the dedicated calendar’s group address and redeploy the API. The existing
Drive credentials are separate. [Google Calendar API scopes](https://developers.google.com/workspace/calendar/api/auth)

After authorization, choose **Sync to Google Calendar** on the individual
class. Reuse the same action after a reschedule or cancellation. It records
the event ID and sends no invitations. Academy stays the source of truth
for attendance and payments.

## Deploy or roll back

Keep content backups and credentials outside Git. Use a feature branch and
test with disposable accounts. Apply checksummed schema migrations in
staging before production. Deploy backend first, then frontend, and verify
the branded URLs. If rollback is required, switch the frontend deployment
first and leave additive schema migrations in place. The private curriculum
refinement script can restore its backup only while the refined text still
matches the release.
