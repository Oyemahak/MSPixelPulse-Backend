# Lesson revision videos — local narration and video building

Builds a narrated revision video for a guided lesson on the tutor's own Mac and uploads it as private lesson
files. It uses the free Kokoro-82M voice model. No paid voice service, hosted model or cloud GPU is involved, and
the hosted Academy never runs any of this: there is no "Generate video" button in the product on purpose.

Nothing a build creates belongs in Git: the voice model, the private Python, caches, scratch files, the machine's
own `media.config.json`, and every finished sound or video (see `.gitignore`). Course content (scenes, pictures,
narration) lives in the private Academy workspace, not here.

## Set up once

Copy this folder to a private working folder (for example `~/MSPixelPulse-Academy/media`) or run it in place.

```sh
./setup.sh
```

It installs `uv`, `espeak-ng`, `ffmpeg` and `whisper-cpp` with Homebrew, creates a private Python 3.12 with the
packages pinned in `requirements.lock.txt`, downloads the Kokoro-82M model at the revision named in
`media.config.json` and a small speech-to-text model used only for checking. About 3 GB in total. Safe to run again.

Then edit `media.config.json`: `brand` (name shown in the corner), `logo` (a small PNG), `library` (a folder of
app icons, optional), `playwright` (a `node_modules/playwright` folder) and `chrome`.

Licences: Kokoro-82M is Apache-2.0 (as stated on its model card); the Inter font in `pipeline/fonts` is under the
SIL Open Font License (`OFL.txt`). `espeak-ng` and `phonemizer-fork` are GPL and are used as local tools only.
The voices are American and British English. None is a Canadian accent and none imitates a real person.

## Build a video for a lesson

1. **Get the lesson plan.** For a lesson prepared in AI Course Studio (it writes calm narration into each slide's
   notes), from the backend repository:

   ```sh
   node scripts/academy/media/fetch-lesson-plan.mjs <courseId> <lessonId> <lesson-folder>
   ```

   This saves `deck.json`, a starter `narration.json` (opening and closing words) and the slide preview PDF.
   For a hand-made lesson, write `narration.json` yourself; its layout is described at the top of
   `pipeline/plan-from-deck.mjs`.

2. **Plan the scenes** from the slides and the narration:

   ```sh
   node pipeline/plan-from-deck.mjs <lesson-folder>/deck.json <lesson-folder>/narration.json "<lesson-folder>/<name>-slides.pdf" --use-notes
   ```

3. **Build**:

   ```sh
   node pipeline/build-lesson-video.mjs <lesson-folder>/video/scenes.json <lesson-folder>/video
   ```

   Output: `<name>-video.mp4` (1920×1080), `<name>-video-tall.mp4` (1080×1350, laid out again for upright phones),
   `<name>-captions.vtt`, `<name>-poster.jpg`, `<name>-poster-tall.jpg`, `chapters.json` and `manifest.json`
   (sizes and SHA-256 of every output, voice, speed and model revision). Narration is cached per sentence and
   frames per scene, so a rerun after a small change is quick.

4. **Check, then listen.** `pipeline/check-narration.py` compares what a speech-to-text model hears with the
   script, `pipeline/check-captions.py` checks caption timing and line lengths, and `pipeline/review-sheets.mjs`
   makes contact sheets. These cannot judge whether the voice sounds pleasant: listen to the finished video.
   Fix a mispronounced word in `pronunciation.json` (captions keep the written form).

5. **Upload** through the staff API (asks for a staff sign-in; nothing is saved or printed):

   ```sh
   node scripts/academy/media/upload-lesson-video.mjs <courseId> <lessonId> <lesson-folder>/video
   ```

   Each file goes straight to private storage, replaces the lesson's older version (kept in the file archive) and
   is checked for play-back. MP4 files may be up to 300 MB. `--dry-run` only validates the folder.

6. Check the lesson in **Student view**, then **Release to students**.

## Writing scenes by hand

A `scenes.json` is a list of chapters, each a list of beats: one thing said and one thing shown. A beat can show
a title card, a picture with a heading, key caps, a step list, a highlighted and zoomed part of a picture, or a
built-in drawing. Built-in drawings and word cards are always captioned "Illustration"; a real screenshot must be
captioned as one and must never show personal files, accounts or messages. See the comments at the top of
`pipeline/build-lesson-video.mjs` and `pipeline/scene.js`.

Wording: warm, calm, respectful and professional. Speak keyboard shortcuts in words ("Press and hold Shift and
Command, then press the number four"). Do not say the student's name; the lesson page greets them.
