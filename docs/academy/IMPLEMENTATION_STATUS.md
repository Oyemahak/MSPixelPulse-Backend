# MSPixelPulse Academy implementation status

Updated December 5, 2026. The Academy administration route is
`/admin/training`. Students and tutors use the existing `/login` page.

## Academy workflow

- Every active portal admin can create a student from Academy, enroll a
  student in a course and assign a tutor. Admins and authorized tutors
  manage the course workspace. Students see published courses where
  they have an active enrollment.
- Staff can edit and reorder modules and lessons while a course stays published.
  Students can resume the course, mark lessons complete and see progress.
- Staff can add PowerPoint, PDF, Word, photos, MP4 and supported audio files,
  reorder them and replace managed files. File archives retain prior versions
  for staff to restore.
  Uploads go to the private Academy folder in Google Drive. Each download
  checks the signed-in user's course access.
- New assignments are quizzes with exactly 10 questions and 100 points.
  Grading runs on the server. Students receive feedback after submission
  and can retry. Staff can edit future versions and review attempts.
  Previous written submissions remain available in history.
- The operations screens cover enrollment, tutoring schedules, verified
  attendance, delivered hours, payment records, tutor questions, sample
  certificates and completion certificates. Payments record a transaction
  that has already occurred. Certificate issuance requires course completion
  and an authorized signature.
- Course Studio creates editable drafts under server-side model settings,
  budget caps and a per-staff quota of eight requests an hour. It produces
  editable PowerPoint and PDF files, quiz drafts and structured visual lesson
  blocks. Studio can ask a clarifying question under the same budget. Staff
  review generated material before saving it to the course.
- Digital Life Mastery has ten visual lessons, ten quizzes of ten questions,
  and ten editable PowerPoints with private slide-rendered previews. Teaching
  notes and original presentation files use staff-only access. Enrollment is
  required to access private lessons and slide previews.
- Admins create active student and tutor profiles and issue 24-hour one-use
  password setup links. Portal accounts are stored independently of mailboxes.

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
to enable live drafting. Keep those values out of the frontend. The
initial app caps are USD $1 per day and USD $10 per month. App usage and
the provider credit balance are tracked independently.

## Verification

The backend and frontend suites pass. Local HTTP tests use PostgreSQL and
disposable roles. They cover course visibility, materials authorization,
draft generation quotas, lesson progress, and assignment submission and
review. The staged Neon database passed migration and runtime role checks.
The private Drive upload and download smoke check used a disposable file
and cleaned it up. Frontend lint and the production build pass.

See [ROADMAP.md](ROADMAP.md) for remaining work.

## Student and tutoring refinements

The adjustable course outline remembers its width on the current browser.
The compact editor groups advanced formatting and supports safe theme colours.
Validated lesson blocks include guided steps, checklists, examples, tips,
comparisons and annotated images.

The student sidebar provides courses, learning, classes, homework, progress,
payments, certificates and questions. Lesson materials open as authenticated
slide previews and editable source files stay staff-only. Configurable course
progression is enforced by the API, including on assignments and material
endpoints. Staff can grant an audited progression exception.

Hourly sessions have an attendance-based amount and a manual Interac
ledger. Recurring schedules use Toronto time and a rolling generation
window. Staff can save an unconfirmed draft, activate it with a date and
time, change one session, or manage upcoming sessions as a series.

Studio has recent drafts and a review/approve workflow for selected course,
module, lesson and assignment changes. Text replacements retain a prior
version for restoration until another edit changes the source. Selected
lessons can also be reviewed and updated together. Claude can
propose a ten-question quiz using the existing Studio budget and review step. Optional
Calendar sync uses a separately authorized dedicated calendar.

See the [owner guide](OWNER_GUIDE.md) for the live screens and setup steps.

## Studio and lesson interface

The Studio composer groups the prompt, context and request type. Staff can
attach, replace, restore or discard reviewed visual blocks. Supported visual
formats include walkthroughs, comparisons and checklists. Image generation
requires a separate provider. Quiz review uses the original question version
for earlier attempts.

Digital Life Mastery uses a branded course header, visual lesson cards and
icon cues in the featured PowerPoint walkthroughs. Staff uploads use the
Academy file picker and the existing private Drive authorization path.

## 11 December 2026 — Conversational Studio and friendly revision release

Live in production:
- Conversational Studio API and UI (migrations 023, 024), change cards with preview, edit, approve, restore; paired PowerPoint and slide preview replacement.
- Visual lesson blocks: icons, diagram, shortcuts, summary, heading, link; fixed visual asset library.
- Completion-only quiz feedback per course; 5–15 question quizzes; optional and archived homework.
- Day 1 revision lesson rebuilt with visual blocks and a six-question friendly check (quiz version 2; version 1 retained).
- Payments list route fixed.
- Studio hourly request allowance raised from 8 to 30; daily USD 1 and monthly USD 10 caps unchanged.

Not done / limits:
- No raster image provider is configured; Studio produces structured visuals only.
- No real Apple screenshots or Apple app artwork are included; lessons link to Apple's and Google's official guides.
- Slide preview generation supports Latin text only.
- Google Calendar is not connected (`calendar-status` reports not configured).
- Lesson and module archiving, a visual Add Block menu, and module accent identities are not built.
- Modules 2–11 keep their existing content; they have not been rewritten in the new visual style.
- (Resolved by the Guided Learning release below.) The backend permitted students to download the two Day 1 editable files.
- The full student journey was exercised with disposable accounts on the local fixture, and view-only on production.

## Guided Learning release — December 2026

Built:
- Course setting `learning_mode` (`standard` or `guided`); migration 025. Digital Life Mastery is guided.
- Lessons have a `released` flag. In guided courses new lessons start as drafts; drafts and their titles are withheld from students. The student outline reports only that more lessons are coming.
- Student lesson page for guided courses: welcome banner, three-stage indicator, slide viewer with remembered position, one-question-at-a-time quiz, celebration, optional feedback, next lesson or "coming soon".
- Server-side file rules for guided courses: a student may only view the slide preview of a lesson's presentation. Editable PowerPoint files, notes, source documents and downloads return 404 for students. Staff access is unchanged. Certificates are unaffected.
- In guided courses only quizzes count toward completing a lesson; written and optional work never blocks progress.
- Optional lesson feedback (`lesson_feedback`), slide position (`lesson_positions`), private picture library (`asset_images`) and an optional per-lesson completion message.
- Reusable slide engine (`guidedDeck.js`, `scripts/academy/build-guided-deck.mjs`): one slide plan produces the editable PowerPoint and the matching PDF preview.
- Studio action `guided_lesson`: from a description of what was taught, one reviewed draft containing slides, preview and quiz. It is created as a private draft and is not restorable from Studio; hold or archive it instead.
- Staff: learning-mode setting, release and hold, Student view preview, feedback summary, classes with confirmed attendance shown as Completed.
- Day 1 presentation rebuilt: 16 slides using app icons taken from the tutor's own Mac, one real Finder screenshot of a fictional demonstration folder (and a crop of its sidebar), and labelled illustrations for the desktop, screenshot toolbar, save menu and Photos export menu.

Not done / limits:
- No revision video. No licensed narration voice or slide-to-video tool is available without a new paid service, and the hosting response limit (about 4.5 MB) rules out private video streaming. The video step is omitted from the student flow.
- The Screenshot toolbar, Photos menus and iPhone Mirroring are shown as labelled illustrations, not real captures.
- App icons are stored privately and shown only to signed-in Academy members. Their use in teaching material has not been cleared with Apple or Google.
- Lessons 2–11 of Digital Life Mastery are drafts with their earlier content. They have not been rebuilt in the guided format.
- The phone layout hides the full-screen button; slides are small in portrait.
- Google Calendar is still not connected.

## Video revision and phone refinement — 12 December 2026

Built (no database migration; the existing tables are used):
- Student journey in guided courses: **Welcome → choose how to revise → Learn → Quick Quiz → Completed**. A lesson with a revision video offers **Watch the video** (recommended) and **Read the slides**. Either one leads to the same quiz; neither is required twice. A lesson without a video opens its slides directly, as before.
- Lesson video files are ordinary private lesson files recognised by the ending of their name: `-video.mp4` (wide), `-video-tall.mp4` (phones held upright), `-captions.vtt`, `-poster.jpg`, `-poster-tall.jpg`. Students of a guided course are offered the slide preview and these files only.
- Private video delivery: a signed-in member asks for a temporary address (`POST …/materials/:id/stream`, valid six hours). The address (`GET /api/academy/media/<token>`) checks on every request that the file is not archived, the lesson is released and the student is still enrolled, then passes on one byte range of at most 2 MB from private Drive storage. Seeking works; the Drive address never reaches the browser; holding a lesson or archiving the file stops playback at once. Students cannot download the video file.
- Lesson MP4 files may be up to 300 MB (they go from the browser straight to Drive). Other files stay at 50 MB. WebVTT captions are accepted.
- Player: large Play button, no autoplay, captions on by default with an on/off button, three speeds, full screen, "Continue the video" from where the student stopped, and one clear action after the end: **Ready for my short quiz?**
- Phone layout: compact top bar (menu, page name, avatar; theme and sign out moved into the menu), small Day label and short title, three-step indicator, safe-area padding, sticky quiz action bar, and a sideways **Bigger** slide view that uses the long edge of the phone.
- Quiz: calmer wording and a picture reminder of the correct answer in the explanation. Six questions, one at a time, no marks, no minimum score; the server-side rules are unchanged.
- Celebration with a drawn checkmark and a small confetti effect (off when the device asks for reduced motion). Optional feedback now has three choices: how the revision felt, which way of learning was preferred, and readiness for the next lesson.
- Dark theme for students uses a deep blue layered backdrop instead of black; the phone menu is solid.
- Studio: the `notes` of each generated slide are now written as narration for the revision video. `GET …/lessons/:id/media-plan` (staff) returns the slide plan and narration of a Studio lesson for the local video build.
- Local media pipeline (tutor's Mac, no paid service): Kokoro-82M narration, frames drawn in headless Chrome, ffmpeg MP4, WebVTT captions, posters, chapters and a manifest with checksums. `scripts/academy/media/upload-lesson-video.mjs` uploads the result through the staff API and checks that it plays back.

Limits:
- The stopping point of the video and the preferred way of learning are kept in the browser on each device, not in the account. The slide position is still kept in the account.
- The preferred-way answer is stored as a fixed sentence in the existing feedback note.
- Videos are built on the tutor's computer. The hosted Studio cannot run Kokoro, so there is no "Generate video" button in the product; Studio prepares the narration and the local command builds the video.
- Chapters are embedded in the MP4 and listed in `chapters.json`; the lesson page does not show a chapter list. (Changed in the next release: the player now has a chapter list.)
- The narration was checked by automatic speech recognition, not by ear, before the owner's review.

## Video player and Day 2 preparation — 12 December 2026

Built (no database migration):
- The lesson page always uses the wide 16:9 video on computers, tablets held sideways and phones held sideways, at the full width of the lesson column; the tall video only on a narrow screen held upright. The choice follows the screen as it changes, and turning a phone switches files at the same moment, keeping play state, speed and captions. Before, the shape was chosen once when the page opened, and the player's width was tied to the window height (in a 1440×780 window it was 790 px wide inside a 1095 px column).
- Player controls on the picture: play/pause, position with chapter marks and loaded range, sound with volume, time, chapter list, captions, three speeds and full screen. They fade while the video plays and return on mouse movement, a tap or the keyboard (Space or K, arrows, Home, M, C, F). Every control is at least 44 px and named for screen readers.
- Captions are drawn by the player in their own strip under the picture, in the page and in full screen, so they never cover the video. Large warm-white text, at most two lines, sized with the player. In an iPhone's own full-screen player the browser's captions are used; videos keep the bottom 16% of the picture free of anything to read for that reason.
- `-chapters.vtt` is a new lesson-video file kind; students may preview it like captions.
- The stopping point on a device belongs to one version of the video; a replaced video starts from the beginning.
- A one-time, closable suggestion under the player of an upright phone: "Want a bigger view? Turn your phone sideways."
- Slide decks: a picture slide can be marked `drawn: true` so a teaching drawing is captioned "Illustration", not "Real screenshot from a Mac".
- Local video tools: caption timing from Kokoro's own word timings, stricter caption checks, an opt-in bottom safe area with a check, richer scene options in `plan-from-deck.mjs`, and more drawings.

Limits:
- Captions cannot be moved inside an iPhone's own full-screen player; the videos keep that area clear instead.
- Orientation lock on entering full screen is used only where the browser supports it.

