// Fetches what the local video build needs for a lesson that AI Course Studio prepared:
//
//   node scripts/academy/media/fetch-lesson-plan.mjs <courseId> <lessonId> <folder>
//
// Writes into the folder: deck.json (the slide plan, with the narration Studio wrote in each slide's notes),
// narration.json (opening and closing words, ready to edit) and the lesson's slide preview PDF.
// Then, in the private media workspace:
//   node pipeline/plan-from-deck.mjs <folder>/deck.json <folder>/narration.json "<folder>/<name>-slides.pdf" --use-notes
//   node pipeline/build-lesson-video.mjs <folder>/video/scenes.json <folder>/video
// Sign-in: see staff-api.mjs.
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { request, send, signIn } from './staff-api.mjs';

const [courseId, lessonId, folder] = process.argv.slice(2);
if (!courseId || !lessonId || !folder) {
  console.error('Usage: node scripts/academy/media/fetch-lesson-plan.mjs <courseId> <lessonId> <folder>');
  process.exit(1);
}
const token = await signIn();
const lessonPath = '/courses/' + courseId + '/lessons/' + lessonId;
const plan = await request(token, lessonPath + '/media-plan');
const silent = plan.narration.map((words, index) => words.trim() ? null : index + 1).filter(Boolean);
await mkdir(folder, { recursive: true });
await writeFile(join(folder, 'deck.json'), JSON.stringify({ title: plan.title, ...plan.deck }, null, 1));
const narrationFile = join(folder, 'narration.json');
if (!existsSync(narrationFile)) {
  await writeFile(narrationFile, JSON.stringify({
    opening: ['Welcome back!', 'Let’s take a calm look at what we learned together.'],
    closing: ['Well done. You have revised the whole lesson.', 'When you are ready, try the short quiz.'],
    // Keeps the bottom of every frame free of anything to read: phone captions and the player's controls sit there.
    safeBottom: 0.16,
  }, null, 1));
}
const preview = plan.materials.find((file) => file.mimeType === 'application/pdf' && /-slides\.pdf$/i.test(file.name));
if (preview) {
  const response = await send(token, lessonPath + '/materials/' + preview.id + '/preview');
  if (!response.ok) throw new Error('The slide preview could not be read (' + response.status + ').');
  await writeFile(join(folder, preview.name), Buffer.from(await response.arrayBuffer()));
}
console.log('Saved the plan for “' + plan.title + '”: ' + plan.deck.slides.length + ' slides' + (preview ? ' and ' + preview.name : '') + '.');
if (!preview) console.log('No slide preview was found in the lesson files. Export the PowerPoint as a PDF named …-slides.pdf first.');
if (silent.length) console.log('Slides without narration (they will be left out of the video): ' + silent.join(', '));
