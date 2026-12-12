// Turns a lesson deck into a video plan (scenes.json) without hand-authoring the scenes:
//   node plan-from-deck.mjs <deck.json> <narration.json> <slides.pdf> [--out folder] [--config media.config.json] [--use-notes]
//   node build-lesson-video.mjs <folder>/scenes.json <output-folder>
//
// The quick way (a lesson prepared in AI Course Studio): fetch-lesson-plan.mjs writes deck.json, a starter narration.json
// and the slide preview PDF. With --use-notes every slide's speaker notes are spoken, one or two sentences at a time,
// over that slide's picture (drawn from the PDF with pdf.js in headless Chrome, so the video shows the same slides the
// student sees). The cover slide's notes are spoken over a title card, and nothing else needs to be written.
//
// narration.json (every part is optional):
//   {
//     "title": "Let's Revise — …",                 otherwise made from the deck title
//     "kicker": "Day 2 · Let's revise",  "subtitle": "…",  "icons": ["chrome", "symbols/email"]     the title card and poster
//     "opening": ["Welcome back! …"],              spoken over the title card (otherwise the cover slide's notes, with --use-notes)
//     "slides": { "2": ["First sentence.", { "say": "…", "caption": "…", "focus": [x, y, w, h], "label": "…" }] },
//                                                  words for a slide, instead of its notes. "focus" is a part of the slide
//                                                  picture to zoom in on, as fractions of its width and height.
//     "chapters": { "2": "Your desktop" },         chapter names; slides that share a name form one chapter. Otherwise the slide title.
//     "spoken": { "gemini.google.com": "gemini dot google dot com" },
//                                                  how to say something; captions and slides keep the written form.
//     "define": { "window": { "image": "screenshots/chrome-window", "width": 2880, "height": 1718, "label": "Real Chrome window", "spots": { … } } },
//                                                  pictures and lists used more than once; refer to one as "@window".
//     "visuals": { "2": [ { "at": "click the three dots", "show": { "visual": "@window", "focus": "menu", "heading": "Open Settings" } } ] },
//                                                  richer pictures than the slide itself. Each step starts at the sentence that
//                                                  contains "at" (it must match exactly one sentence on that slide) and stays
//                                                  until the next step. "show" is what build-lesson-video.mjs draws: a screenshot
//                                                  or drawing with a highlighted, zoomed part, key caps, a step list, a word card
//                                                  or a title card (see scene.js). A step may also set "pause" (seconds after it)
//                                                  and "caption". Sentences before the first step show the slide picture.
//     "safeBottom": 0.16                          keep the bottom 16% of every frame free of anything to read (background
//                                                  only): a phone's own full-screen captions and the player's controls cover it.
//     "closing": ["Wonderful! …"], "closingTitle": "Well done"          spoken over a closing card (or use "visuals" on the last slide)
//   }
// Slides with no words are left out. The plan is rebuilt from these files every time, so edit them, never scenes.json.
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
const narration = existsSync(narrationPath) ? JSON.parse(await readFile(narrationPath, 'utf8')) : {};
await mkdir(join(out, 'slides'), { recursive: true });

// 1. Slide pictures -----------------------------------------------------------------------------------------------------
const requireFrom = createRequire(import.meta.url);
const pdfjs = config.pdfjs || join(dirname(config.playwright), 'pdfjs-dist');
if (!existsSync(join(pdfjs, 'build', 'pdf.mjs'))) throw new Error('pdf.js was not found. Set "pdfjs" in the config to a pdfjs-dist folder.');
const { chromium } = requireFrom(config.playwright);
const browser = await chromium.launch({ executablePath: config.chrome, headless: true, args: ['--force-color-profile=srgb'] });
const pictures = [];
let pageCount = 0;
try {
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
  pageCount = await page.evaluate(async () => {
    const lib = await import('/pdfjs/build/pdf.mjs');
    lib.GlobalWorkerOptions.workerSrc = '/pdfjs/build/pdf.worker.mjs';
    window.pdf = await lib.getDocument({ url: '/slides.pdf', cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/' }).promise;
    return window.pdf.numPages;
  });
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
} finally { await browser.close(); }
if (pageCount !== deck.slides.length) console.warn(`Note: the PDF has ${pageCount} pages but the deck has ${deck.slides.length} slides.`);

// 2. Words --------------------------------------------------------------------------------------------------------------
const stop = (message) => { console.error(message); process.exit(1); };
// Whole sentences: a full stop inside a web address or a time does not end one.
const sentencesOf = (text) => String(text).replace(/\s+/g, ' ').trim().split(/(?<=[.!?]["”’]?)\s+(?=["“‘]?[A-Z0-9])/).filter(Boolean);
const spokenPairs = Object.entries(narration.spoken || {});
// What is said and what is shown as the caption differ only where narration.json gives a spoken form.
function worded(text, caption) {
  const say = spokenPairs.reduce((line, [written, said]) => line.split(written).join(said), text);
  return { say, ...(caption || say !== text ? { caption: caption || text } : {}) };
}
const defined = narration.define || {};
// "@name" stands for an entry of "define", for the picture and for any list a step shows.
function expanded(show) {
  const result = { ...show };
  for (const [key, value] of Object.entries(result)) {
    if (typeof value !== 'string' || !value.startsWith('@')) continue;
    if (!(value.slice(1) in defined)) stop(`narration.json: "${value}" is used but "define" has no entry called ${value.slice(1)}.`);
    result[key] = defined[value.slice(1)];
  }
  return result;
}
const shortSentence = 45, longBeat = 230;

// 3. Scenes -------------------------------------------------------------------------------------------------------------
const lessonName = deck.title.replace(/^\s*(Day|Lesson|Week)\s+\d+\s*[—–:-]\s*/i, '');
const lessonTag = deck.title.match(/^\s*((?:Day|Lesson|Week)\s+\d+)/i)?.[1];
const title = narration.title || 'Let’s Revise — ' + lessonName;
const kicker = narration.kicker || [lessonTag, 'Let’s revise'].filter(Boolean).join(' · ');
const cover = deck.slides[0]?.layout === 'cover' ? deck.slides[0] : null;
const card = { type: 'title', kicker, title: lessonName, subtitle: narration.subtitle ?? cover?.subtitle ?? '', ...(narration.icons?.length ? { icons: narration.icons } : {}) };
const asBeat = (item) => typeof item === 'string' ? { say: item } : item;
const chapters = [];
const add = (name, beats) => { if (chapters.length && chapters.at(-1).title === name) chapters.at(-1).beats.push(...beats); else chapters.push({ title: name, beats }); };
const chapterName = (number, fallback) => narration.chapters?.[number] ?? narration.chapters?.[String(number)] ?? fallback;
const wordsFor = (number) => narration.slides?.[number] ?? narration.slides?.[String(number)];
const stepsFor = (number) => narration.visuals?.[number] ?? narration.visuals?.[String(number)];

let firstSlide = 0;
const opening = narration.opening?.length ? narration.opening.map(asBeat)
  : useNotes && cover?.notes && !wordsFor(1) && !stepsFor(1) ? sentencesOf(cover.notes).map((say) => ({ say })) : null;
if (opening) {
  if (!narration.opening?.length) firstSlide = 1;       // the cover has been used for the title card
  const beats = [];
  for (const item of opening) {
    const last = beats.at(-1);
    if (last && !item.caption && (item.say.length < shortSentence || last.say.length < shortSentence) && (last.say + ' ' + item.say).length <= longBeat) last.say += ' ' + item.say;
    else beats.push({ ...item });
  }
  add(narration.openingTitle || chapterName(1, 'Welcome'), beats.map((beat) => ({ ...worded(beat.say, beat.caption), show: card })));
}
const skipped = [];
deck.slides.forEach((slide, index) => {
  if (index < firstSlide) return;
  const number = index + 1, picture = pictures[index];
  const written = wordsFor(number);
  const steps = (stepsFor(number) || []).map((step) => ({ ...step }));
  const entries = written ? written.map(asBeat) : useNotes && slide.notes ? sentencesOf(slide.notes).map((say) => ({ say })) : [];
  if (!entries.length || (!picture && !steps.length)) { skipped.push(number); return; }
  // Where each visual step begins.
  for (const step of steps) {
    const found = entries.map((entry, at) => entry.say.includes(step.at) ? at : -1).filter((at) => at >= 0);
    if (found.length !== 1) stop(`narration.json, visuals for slide ${number}: "${step.at}" matches ${found.length} sentences; it must match exactly one. The sentences are:\n` + entries.map((entry) => '  ' + entry.say).join('\n'));
    step.index = found[0];
  }
  const startsAt = new Map(steps.map((step) => [step.index, step]));
  if (startsAt.size !== steps.length) stop(`narration.json, visuals for slide ${number}: two steps begin at the same sentence.`);
  const spots = {};
  entries.forEach((beat, at) => { if (beat.focus) spots['part' + at] = [...beat.focus.slice(0, 4), beat.label || '']; });
  const slideVisual = picture ? { image: picture.name, width: picture.width, height: picture.height, label: 'Lesson slide', ...(Object.keys(spots).length ? { spots } : {}) } : null;
  const beats = [];
  let step = null, last = null;
  entries.forEach((entry, at) => {
    const begins = startsAt.get(at);
    if (begins) step = begins;
    // Short sentences are spoken together with their neighbour, so the voice does not stop and start too often.
    const own = Boolean(written) && typeof written[at] !== 'string';
    if (last && !begins && !own && !last.own && (entry.say.length < shortSentence || last.text.length < shortSentence) && (last.text + ' ' + entry.say).length <= longBeat) { last.text += ' ' + entry.say; return; }
    const show = step ? expanded(step.show)
      : { ...(beats.length === 0 || entry.focus ? { visual: slideVisual } : {}), ...(entry.focus ? { focus: 'part' + at, label: entry.label || false, zoom: entry.zoom ?? 1.3 } : { zoom: false }),
          heading: entry.heading || slide.title, text: entry.text ?? slide.subtitle ?? '' };
    if (!step && !slideVisual) stop(`Slide ${number} has no picture in the PDF and no visual step for “${entry.say.slice(0, 40)}…”.`);
    last = { text: entry.say, own, show, caption: entry.caption ?? (begins ? step.caption : undefined), pause: entry.pause ?? (begins ? step.pause : undefined) };
    beats.push(last);
  });
  add(chapterName(number, slide.title), beats.map((beat) => ({ ...worded(beat.text, beat.caption), ...(beat.pause != null ? { pause: beat.pause } : {}), show: beat.show })));
});
if (narration.closing?.length) {
  const closing = { type: 'title', kicker: narration.closingKicker || lessonTag || '', title: narration.closingTitle || 'Well done', subtitle: narration.closingSubtitle || '' };
  chapters.push({ title: closing.title, beats: narration.closing.map(asBeat).map((beat, at, all) => ({ ...worded(beat.say, beat.caption), pause: at === all.length - 1 ? 1.2 : 0.5, show: closing })) });
}
if (!chapters.length) stop('There is nothing to say: add words to narration.json or use --use-notes.');
// Every picture beat needs a picture: its own, or the one named by an earlier beat.
let showing = false;
for (const beat of chapters.flatMap((chapter) => chapter.beats)) {
  if (beat.show.type === 'title') continue;
  if (beat.show.visual) showing = true;
  else if (!showing) stop(`“${beat.say.slice(0, 50)}…” has no picture: give its step a "visual".`);
}
const pptx = pdfPath.replace(/-slides\.pdf$/i, '.pptx');
const scenes = {
  title, fileStem: deck.title, ...(narration.voice ? { voice: narration.voice } : {}), ...(narration.speed ? { speed: narration.speed } : {}), ...(narration.theme ? { theme: narration.theme } : {}), ...(narration.safeBottom ? { safeBottom: narration.safeBottom } : {}),
  poster: narration.poster || card, assets: '.', ...(pictures[0] ? { visualAspect: narration.visualAspect || `${pictures[0].width} / ${pictures[0].height}` } : {}),
  sources: [existsSync(pptx) ? pptx : null, pdfPath, deckPath, existsSync(narrationPath) ? narrationPath : null].filter(Boolean).map((file) => relative(out, file)), chapters,
};
await writeFile(join(out, 'scenes.json'), JSON.stringify(scenes, null, 1));
const all = chapters.flatMap((chapter) => chapter.beats);
const words = all.reduce((sum, beat) => sum + (beat.caption || beat.say).split(/\s+/).length, 0);
console.log(`${pageCount} slide pictures, ${chapters.length} chapters, ${all.length} beats, ${words} words (about ${Math.round(words / 160 * 10) / 10} min) → ${join(out, 'scenes.json')}`);
if (skipped.length) console.log('Slides left out because they have no words: ' + skipped.join(', '));
