// Turns a lesson deck into a video plan (scenes.json) without hand-authoring the scenes:
//   node plan-from-deck.mjs <deck.json> <narration.json> <slides.pdf> [--out folder] [--config media.config.json] [--use-notes]
// The slide pictures come from the slide preview PDF (drawn with pdf.js in headless Chrome), so the video shows the
// same slides the student sees in the lesson. The words come from narration.json:
//   {
//     "title": "Let's Revise — …",                 optional; otherwise made from the deck title
//     "kicker": "Day 1 · Let's revise",            optional
//     "subtitle": "…",                             optional
//     "opening": ["Welcome back! …"],              spoken over the title card
//     "slides": { "2": ["First sentence.", { "say": "…", "caption": "…", "focus": [x, y, w, h], "label": "…" }], "3": [ … ] },
//     "chapters": { "2": "Your desktop" },         optional chapter names; otherwise the slide title is used
//     "closing": ["Wonderful! …"],                 spoken over the closing card
//     "closingTitle": "Well done"                  optional
//   }
// "focus" is a part of the slide to zoom in on, as fractions of its width and height. Slides with no words are left
// out, unless --use-notes is given, in which case the slide's own speaker notes are spoken.
// Then: node build-lesson-video.mjs <folder>/scenes.json <output-folder>
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './render-frames.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => { const at = args.indexOf('--' + name); if (at < 0) return false; args.splice(at, 1); return true; };
const option = (name, fallback) => { const at = args.indexOf('--' + name); return at < 0 ? fallback : args.splice(at, 2)[1]; };
const useNotes = flag('use-notes');
const config = await loadConfig(resolve(option('config', join(here, '..', 'media.config.json'))));
const outOption = option('out', null);
const [deckPath, narrationPath, pdfPath] = args.map((item) => resolve(item));
if (!pdfPath) { console.error('Usage: plan-from-deck.mjs <deck.json> <narration.json> <slides.pdf> [--out folder] [--config file] [--use-notes]'); process.exit(1); }
const out = resolve(outOption || join(dirname(deckPath), 'video'));
const deck = JSON.parse(await readFile(deckPath, 'utf8'));
const narration = JSON.parse(await readFile(narrationPath, 'utf8'));
await mkdir(join(out, 'slides'), { recursive: true });

// 1. Slide pictures -----------------------------------------------------------------------------------------------------
const requireFrom = createRequire(import.meta.url);
const pdfjs = config.pdfjs || join(dirname(config.playwright), 'pdfjs-dist');
if (!existsSync(join(pdfjs, 'build', 'pdf.mjs'))) throw new Error('pdf.js was not found. Set "pdfjs" in the config to a pdfjs-dist folder.');
const { chromium } = requireFrom(config.playwright);
const browser = await chromium.launch({ executablePath: config.chrome, headless: true, args: ['--force-color-profile=srgb'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
const types = { mjs: 'text/javascript', pdf: 'application/pdf', html: 'text/html', wasm: 'application/wasm' };
await page.route('http://lesson.local/**', async (route) => {   // nothing leaves this computer: every address is answered from disk
  const path = decodeURIComponent(new URL(route.request().url()).pathname);
  if (path === '/') return route.fulfill({ contentType: types.html, body: '<!doctype html><body style="margin:0;background:#fff"><canvas id="c"></canvas>' });
  const file = path === '/slides.pdf' ? pdfPath : join(pdfjs, path.replace(/^\/pdfjs\//, ''));
  if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
  return route.fulfill({ contentType: types[file.split('.').pop()] || 'application/octet-stream', body: await readFile(file) });
});
await page.goto('http://lesson.local/');
const pageCount = await page.evaluate(async () => {
  const lib = await import('/pdfjs/build/pdf.mjs');
  lib.GlobalWorkerOptions.workerSrc = '/pdfjs/build/pdf.worker.mjs';
  window.pdf = await lib.getDocument({ url: '/slides.pdf', cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/' }).promise;
  return window.pdf.numPages;
});
const pictures = [];
for (let number = 1; number <= pageCount; number += 1) {
  const size = await page.evaluate(async (n) => {
    const sheet = await window.pdf.getPage(n);
    const viewport = sheet.getViewport({ scale: 1600 / sheet.getViewport({ scale: 1 }).width });
    const canvas = document.getElementById('c');
    canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
    await sheet.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    return { width: canvas.width, height: canvas.height };
  }, number);
  const name = `slides/slide-${String(number).padStart(2, '0')}.png`;
  await page.locator('#c').screenshot({ path: join(out, name) });
  pictures.push({ name, ...size });
}
await browser.close();
if (pageCount !== deck.slides.length) console.warn(`Note: the PDF has ${pageCount} pages but the deck has ${deck.slides.length} slides.`);

// 2. Scenes -------------------------------------------------------------------------------------------------------------
const lessonName = deck.title.replace(/^\s*(Day|Lesson|Week)\s+\d+\s*[—–:-]\s*/i, '');
const lessonTag = deck.title.match(/^\s*((?:Day|Lesson|Week)\s+\d+)/i)?.[1];
const title = narration.title || 'Let’s Revise — ' + lessonName;
const kicker = narration.kicker || [lessonTag, 'Let’s revise'].filter(Boolean).join(' · ');
const card = { type: 'title', kicker, title: lessonName, subtitle: narration.subtitle || '' };
const asBeat = (item) => typeof item === 'string' ? { say: item } : item;
const chapters = [];
if (narration.opening?.length) chapters.push({ title: narration.openingTitle || 'Welcome', beats: narration.opening.map(asBeat).map((beat) => ({ say: beat.say, ...(beat.caption ? { caption: beat.caption } : {}), show: card })) });
const skipped = [];
deck.slides.forEach((slide, index) => {
  const number = index + 1, picture = pictures[index];
  let lines = narration.slides?.[number] ?? narration.slides?.[String(number)];
  if (!lines && useNotes && slide.notes) lines = slide.notes.match(/[^.!?]+[.!?]+/g)?.map((line) => line.trim()) || [slide.notes];
  if (!lines?.length || !picture) { skipped.push(number); return; }
  const entries = lines.map(asBeat);
  const spots = {};
  entries.forEach((beat, at) => { if (beat.focus) spots['part' + at] = [...beat.focus.slice(0, 4), beat.label || '']; });
  const visual = { image: picture.name, width: picture.width, height: picture.height, label: 'Lesson slide', ...(Object.keys(spots).length ? { spots } : {}) };
  const beats = entries.map((beat, at) => ({
    say: beat.say, ...(beat.caption ? { caption: beat.caption } : {}), ...(beat.pause != null ? { pause: beat.pause } : {}),
    show: {
      ...(at === 0 ? { visual } : {}),
      ...(beat.focus ? { focus: 'part' + at, label: beat.label || false, zoom: beat.zoom ?? 1.3 } : { zoom: false }),
      heading: beat.heading || slide.title, text: beat.text ?? slide.subtitle ?? '',
    },
  }));
  const name = narration.chapters?.[number] ?? narration.chapters?.[String(number)] ?? slide.title;
  if (chapters.length && chapters.at(-1).title === name) chapters.at(-1).beats.push(...beats); else chapters.push({ title: name, beats });
});
if (narration.closing?.length) {
  const closing = { type: 'title', kicker: narration.closingKicker || lessonTag || '', title: narration.closingTitle || 'Well done', subtitle: narration.closingSubtitle || '' };
  chapters.push({ title: closing.title, beats: narration.closing.map(asBeat).map((beat, at, all) => ({ say: beat.say, pause: at === all.length - 1 ? 1.2 : 0.5, show: closing })) });
}
if (!chapters.length) throw new Error('There is nothing to say: add words to narration.json or use --use-notes.');
const pptx = pdfPath.replace(/-slides\.pdf$/i, '.pptx');
const scenes = {
  title, fileStem: deck.title, ...(narration.voice ? { voice: narration.voice } : {}), ...(narration.speed ? { speed: narration.speed } : {}), ...(narration.theme ? { theme: narration.theme } : {}),
  poster: card, assets: '.', ...(pictures[0] ? { visualAspect: `${pictures[0].width} / ${pictures[0].height}` } : {}), sources: [existsSync(pptx) ? pptx : null, pdfPath].filter(Boolean).map((file) => relative(out, file)), chapters,
};
await writeFile(join(out, 'scenes.json'), JSON.stringify(scenes, null, 1));
const words = chapters.flatMap((chapter) => chapter.beats).reduce((sum, beat) => sum + beat.say.split(/\s+/).length, 0);
console.log(`${pageCount} slide pictures, ${chapters.length} chapters, ${chapters.reduce((sum, chapter) => sum + chapter.beats.length, 0)} beats, ${words} words (about ${Math.round(words / 140)} min) → ${join(out, 'scenes.json')}`);
if (skipped.length) console.log('Slides left out because they have no words: ' + skipped.join(', '));
