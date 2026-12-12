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

## Guided Learning — December 2026

Guided Learning is a simple student experience for beginner courses: **Learn → Quick Quiz → Completed**. Digital Life Mastery uses it. Switch it on for any course in **Course → Manage → Edit course details → Student experience**.

What the student sees in a guided course:
- A short welcome ("Welcome back, <first name>!"). When the lesson has a revision video, two large choices follow: **Watch the video** (recommended) or **Read the slides**. One is enough; both lead to the same quiz. Without a video, the presentation opens automatically.
- **Back · Slide 3 of 16 · Next** directly under the slide. The slide is remembered, so the student can sign out and continue later.
- On the last slide, **Ready for my quiz**. The quiz shows one question at a time with **Check My Answer** and a kind explanation. No marks are shown.
- A celebration, an optional three-question feedback card, and either **Start my next lesson** or "Your next lesson is coming soon."

What the student no longer sees: downloads, the PowerPoint, PDF notes, source documents, optional practice, written homework and external links. These stay in **Materials** for staff. The server refuses student requests for them; hiding is not only on the page. Viewing slides in a browser cannot stop someone taking a screenshot.

### Release a lesson
New lessons in a guided course are **drafts**. A draft is invisible to students, including its title.
1. Open the lesson. A **Draft** tag sits beside the title.
2. Use **Student view** to walk through it exactly as the student will. Nothing in the preview is saved.
3. Choose **Release to students**. Choose **Hold as draft** to make it private again.

A released lesson opens for a student as soon as they have finished the quiz of the lesson before it. No written work, minimum score or tutor grading is involved.

### Words shown to the student
- **Edit lesson → Lesson instructions**: a first line of up to 160 characters appears under the welcome.
- **Edit lesson → Completion message**: shown under "You did it!", for example "You've completed your first MacBook lesson."

### Create the next lesson after a class
Lessons follow what you actually taught. Do not release a lesson you have not taught and checked.

**With AI Course Studio (uses Claude credits):**
1. Open **AI Studio** from the course and type what you taught, for example: "Today my student learned how to write an email in Mail and attach a photo. Create Day 2 as a guided lesson."
2. Studio prepares one **Guided lesson** card with the slide plan and 5–8 quiz questions. Preview it, edit slide titles and questions, or regenerate.
3. **Approve** creates the editable PowerPoint, the matching slide preview and the quiz together as a draft lesson. Approving twice does not create a second copy.
4. Open the draft lesson, check it in **Student view**, then **Release to students**.

You may leave the student's name out of the request; the welcome adds it.

**Without AI (no credits used):**
1. Copy `lessons/day-01/deck.json` in the private Academy workspace and edit the slide plan.
2. Build it: `node scripts/academy/build-guided-deck.mjs <plan.json> <pictures-folder> <output-folder>`. This writes the PowerPoint and the `-slides.pdf` preview.
3. In the lesson's **Materials**, upload the PowerPoint, then upload the preview as its slide preview. Add the quiz in **Quizzes**.

Slide layouts: `cover`, `places`, `picture`, `steps`, `shortcut`, `compare`, `flow`, `summary`. A `picture` slide uses a real screenshot (labelled "Real screenshot from a Mac") or a built-in illustration (labelled "Illustration"). Never use a screenshot that shows personal files, accounts or messages.

### Revision video (built on your Mac, no paid service)
A lesson's video is made on your own computer with the free Kokoro-82M voice model and uploaded as private lesson files. Students can watch it when your Mac is off. The hosted Academy cannot run the voice model, so there is deliberately no "Generate video" button; Studio writes the narration and one local command builds the video.

The scripts live in `scripts/academy/media/` (see its README); the working copy, the voice model and all lesson content stay in the private workspace.

One-time setup (about 3 GB in the private workspace, never committed):
```
cd ~/MSPixelPulse-Academy/media && ./setup.sh
```

For each lesson, after you have taught it and its slides exist:
1. **Get the plan.** For a lesson made in AI Studio (Studio writes 2–4 calm sentences of narration into each slide's notes):
   `node scripts/academy/media/fetch-lesson-plan.mjs <courseId> <lessonId> ~/MSPixelPulse-Academy/lessons/day-02`
   For a lesson made without AI, use its `deck.json` and write `narration.json` by hand (the format is described at the top of `media/pipeline/plan-from-deck.mjs`).
2. **Plan the scenes** (run in `~/MSPixelPulse-Academy/media`):
   `node pipeline/plan-from-deck.mjs ../lessons/day-02/deck.json ../lessons/day-02/narration.json "../lessons/day-02/<name>-slides.pdf" --use-notes`
3. **Build the video:** `node pipeline/build-lesson-video.mjs ../lessons/day-02/video/scenes.json ../lessons/day-02/video`
   This writes `-video.mp4` (1920×1080), `-video-tall.mp4` (for phones held upright), `-captions.vtt`, `-chapters.vtt`, `-poster.jpg`, `-poster-tall.jpg`, `chapters.json` and `manifest.json`. Captions are timed from the voice itself. Narration and frames are cached, so a rerun after a small wording change is quick.
   Run `node pipeline/check-safe-area.mjs ../lessons/day-02/video/scenes.json` too: it fails if anything to read sits in the bottom of the picture, where a phone's own full-screen captions appear.
4. **Watch and listen to it** before uploading. Correct a mispronounced word in `media/pronunciation.json`.
5. **Upload it** (asks for your staff sign-in; nothing is saved):
   `node scripts/academy/media/upload-lesson-video.mjs <courseId> <lessonId> ~/MSPixelPulse-Academy/lessons/day-02/video`
   Each file goes straight to private Drive storage, replaces the lesson's older version (which stays in the file archive) and is checked for playback. You can also upload the same files by hand in **Materials → Upload**; the file-name endings are what matter.
6. Check the lesson in **Student view**, then **Release to students**.

**What the student sees.** On a computer or a phone held sideways, the wide video at the full width of the lesson; on a phone held upright, the tall video. Turning the phone switches between them at the same moment. The player has the familiar controls (play, position with chapter marks, sound, chapters, captions, speed, full screen), which fade while watching. Captions are on by default and sit in their own strip under the picture, so they never cover it; in an iPhone's own full-screen player Apple shows them over the bottom of the picture, which is why that area is kept clear. An upright phone shows a small, closable "Want a bigger view? Turn your phone sideways." tip once.

The course and lesson ids are in the address bar of the lesson page (`course=…&lesson=…`). Videos may be up to 300 MB. Students cannot download the video; it plays from a temporary private address that stops working if the lesson is held, the file is archived or the student's enrolment ends. The place where a student stopped, and whether they prefer video or slides, is remembered in their browser on that device.

Wording rule for narration and student pages: warm, calm, respectful and professional. No flirtatious, childish or over-familiar language. Studio is instructed the same way.

### Picture library
Real app icons and other pictures are stored privately in the Academy database, not in the public website. An administrator adds one with `PUT /api/academy/assets/images/<key>` (`png`: the full picture up to 256 KB; `thumb`: a small copy up to 64 KB). Pictures with a small copy appear in lessons and quiz answers; all pictures are available when Studio builds slides. Quiz answers can use any library key as their icon (**Apps and devices** in the quiz builder).

### Student feedback
**Course → Manage → Student feedback** lists what students chose to share after a lesson: how the revision felt, whether they preferred the video or the slides, and whether they are ready for the next lesson. It is optional, private to the assigned tutor and administrators, and is never sent to an AI service.

### Classes
A class with confirmed attendance reads **Completed** (or **Missed** when everyone was absent). The scheduled record itself is unchanged; attendance is the audited source.
