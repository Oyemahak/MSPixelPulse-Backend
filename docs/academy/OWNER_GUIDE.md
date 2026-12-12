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
and lessons. Use the up and down controls to change their order. Drag the
course outline divider, or focus the divider and use the arrow keys. Choose
**Focus view** to maximize the workspace and **Reset course layout** to restore
the default. Smaller screens use the **Course outline** button.

Use **Edit lesson** for rich text. Use **Add lesson blocks** or **Manage lesson
blocks** for visual steps, a checklist, a tip, a comparison, an example, or
an image with optional annotations. Use the block controls to move, copy or
remove an item. Save blocks to update the lesson. Practice checkboxes and
steps do not affect grades or progression.

Open **Edit course** from the searchable **Course library** to add sections,
edit lessons, and open **Course members**. Use **New student profile** there
to create a student before enrolling them.

Use the eye beside a presentation to open its slides inside the lesson.
When you upload or replace a PowerPoint, choose **Add slide preview** and
attach a PDF exported from that deck. The editable file stays private.

Use the file actions menu to replace or archive a file. Open **File archive**
to restore a prior version. When a replacement is active, restoring an older
version moves the current one to the archive.

## Manage quizzes

Open **Quizzes**, choose a lesson, and add or edit a quiz. Every quiz needs
10 questions and exactly 100 points. Start with 10 points per question.
Choose single answer, multiple answers, true or false, image or icon
choice, ordered steps, matching or a short answer. Add an explanation for
each answer. Choose **Draft with Claude** for a proposal you can review and
edit before publishing. Manual entry remains available.

Students see the correct answer and explanation as soon as they pick one option.
For questions with several selections, ordered steps, matched pairs, or a written
answer, students select **Check answer**. **Submit quiz** records their final score.
Each review card shows the selected answer, correct answer, points and explanation.
**Continue learning** opens
the next available lesson. A submitted quiz opens the next
lesson in assignment progression mode. Existing work remains under
submission history. If a student needs access ahead of the sequence, open
the target lesson and choose **Unlock for a student** with a reason.

## Draft with Claude

Open **AI Course Studio**, choose a context and request type, then describe
what you want. Studio can ask one clarifying question when the request leaves
a consequential choice open. Answer it, then review and edit the draft.

- **Visuals** drafts interactive step cards, comparisons and checklists.
  Review and edit the blocks before attaching them to a lesson. The reviewed
  draft also supports replacing and restoring a block. Course and slide
  images need an approved image source.
- **Quiz** drafts questions for review in the quiz builder. Publishing
  remains a staff action.
- **Save as private course draft** creates a new unpublished course.
- **PowerPoint** or **PDF** exports a generated document. **Attach** adds the
  chosen document to a lesson.
- **Use this draft in the course** previews supported text changes and
  additions. **Apply reviewed change** writes the selection. For text
  replacements, **Restore previous text** is available after applying while
  the current editor still contains that change.
- **Update several lessons** matches each generated module to an existing
  lesson in the course. Expand the lesson names to compare each change,
  then apply or restore the group as a single operation.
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

For certificate-enabled quiz courses, students can see a sample in **My
Certificates** from the start. The Academy issues a certificate after the
student submits all quizzes and completes any lessons without a quiz.
The completion email includes the PDF and up to three other published courses
the student is already enrolled in, if you enable recommendations in those
courses' settings. Monitor email delivery under **Certificates**.

The landscape Letter PDF lists the tutor, completion date, certificate ID,
and verification QR code. It includes quiz submissions and recorded training
hours when available. The sample uses grey placeholders with a review label.
Digital Life Mastery names Mahak Patel as tutor for the current enrollment.
The sample and newly issued certificates include the Academy logo and footer
links for mspixelpulse.com and ceo@mspixelpulse.com.

To add a signature to future certificates, save an authorized PNG under
**Settings**. For courses without quizzes, use **Check and issue** and follow
the course's requirements.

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
first and leave additive schema migrations in place. Keep a backend version
that filters archived materials whenever the file archive contains data. The private curriculum
release tools save the previous assignment copy, lesson instructions, and
Drive file identifiers in restricted local backup files. Original teaching
files stay in Drive. Check for subsequent edits before restoring a backup.

## AI Course Studio (conversational) — December 2026

Open **Academy → AI Course Studio**. Type what you want in plain words, for example "Make the Day 2 lesson more visual and add a short quiz".

1. Studio replies and lists **change cards** (lesson update, visuals, quiz, presentation, rename, move, archive files, new module or course).
2. Each card prepares a draft. Use the eye to preview, the pencil to edit, the arrows to regenerate, the bin to discard.
3. **Approve** publishes that one change. Anything that replaces published content asks you to confirm first.
4. **Restore previous** undoes an applied change. Student attempts and progress are never removed.

Conversations are private to you and can be renamed or deleted from the left rail. Studio creates structured visuals (icons, diagrams, keyboard keys, step cards). It does not generate photographs or real screenshots.

### Friendly quizzes and optional homework
- **Course → Edit course details → What students see after a quiz**: "Friendly check" hides marks from students; scores are still saved for you. Digital Life Mastery uses the friendly check.
- On any homework item, tick **Optional practice** so it never blocks the next lesson, or **Archive** to hide it from students. Earlier work is kept and Archive can be undone.
- The next lesson opens when the student finishes the lesson's quiz. There is no pass mark.

### Password help for a student
There is no self-service "forgot password". In **Academy → Operations → the student's account**, create a one-use setup link (valid 24 hours) and send it to the student privately.
