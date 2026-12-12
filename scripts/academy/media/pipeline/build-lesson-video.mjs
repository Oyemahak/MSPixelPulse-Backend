// Builds a narrated lesson video from one scenes.json, entirely on this computer:
//   node build-lesson-video.mjs <scenes.json> <output-folder> [--config media.config.json] [--formats wide,tall] [--work folder]
// Steps: narration (Kokoro, cached per beat) → frames (headless Chrome) → MP4 (ffmpeg) + captions, chapters, posters, manifest.
// Every step is repeatable; unchanged narration and frames are reused, so a rerun after a small edit is quick.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, renderFrames, formats, fps, transitionFrames } from './render-frames.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => { const at = args.indexOf('--' + name); return at < 0 ? fallback : args.splice(at, 2)[1]; };
const configPath = resolve(option('config', join(here, '..', 'media.config.json')));
const wanted = option('formats', 'wide,tall').split(',');
const workOption = option('work', null);
const [scenesArg, outputArg] = args;
if (!scenesArg || !outputArg) { console.error('Usage: build-lesson-video.mjs <scenes.json> <output-folder> [--config file] [--formats wide,tall] [--work folder]'); process.exit(1); }
const scenesPath = resolve(scenesArg), output = resolve(outputArg);
const work = resolve(workOption || join(output, '.work'));
const config = await loadConfig(configPath);
const data = JSON.parse(await readFile(scenesPath, 'utf8'));
const voice = data.voice || config.voice, speed = data.speed || config.speed;
const stem = data.fileStem || data.title;
await mkdir(work, { recursive: true }); await mkdir(output, { recursive: true });
const log = (text) => console.log('[' + new Date().toISOString().slice(11, 19) + '] ' + text);
const sha = async (file) => createHash('sha256').update(await readFile(file)).digest('hex');
const run = (command, list) => { const result = spawnSync(command, list, { encoding: 'utf8', maxBuffer: 1 << 28 }); if (result.status !== 0) throw new Error(command + ' failed: ' + (result.stderr || '').slice(-1500)); return result; };

// 1. Narration ---------------------------------------------------------------------------------------------------------
const pronunciation = existsSync(config.pronunciation) ? JSON.parse(await readFile(config.pronunciation, 'utf8')).replace : [];
const spoken = (text) => pronunciation.reduce((line, [from, to]) => line.split(from).join(to), text).replace(/[“”]/g, '"').replace(/’/g, "'");
const beats = data.chapters.flatMap((chapter, c) => chapter.beats.map((beat, b) => ({ ...beat, chapter: c, last: b === chapter.beats.length - 1 })));
const jobsFile = join(work, 'tts-jobs.json');
await writeFile(jobsFile, JSON.stringify(beats.map((beat) => ({ text: spoken(beat.say), voice, speed }))));
log(`narration: ${beats.length} beats, voice ${voice}, speed ${speed}`);
const tts = run(config.python, [join(here, 'tts.py'), jobsFile, config.model, config.cache]);
const clips = tts.stdout.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line));
if (clips.length !== beats.length) throw new Error('Narration is incomplete.');
log(`narration ready (${clips.filter((clip) => !clip.cached).length} new clips)`);

// 2. Timeline ----------------------------------------------------------------------------------------------------------
const rate = 24000;
// Quiet between spoken parts, in seconds: before the voice in each beat, after a beat, and after the last beat of a chapter.
const quietTime = { lead: 0.25, beat: 0.45, chapter: 0.95, ...(config.pause || {}) };
const lead = quietTime.lead;
// Finds the quiet stretches in one narration clip: where the voice starts and stops, and the pauses in between.
function quietRuns(samples, sampleRate) {
  const size = sampleRate / 100, count = Math.floor(samples.length / 2 / size), level = new Float64Array(count);
  for (let i = 0; i < count; i += 1) { let sum = 0; for (let k = 0; k < size; k += 1) { const value = samples.readInt16LE((i * size + k) * 2); sum += value * value; } level[i] = Math.sqrt(sum / size); }
  const floor = Math.max(Float64Array.from(level).sort()[Math.floor(count * 0.9)] * 0.05, 60);
  const runs = [];
  for (let i = 0, from = -1; i <= count; i += 1) { const quiet = i < count && level[i] < floor; if (quiet && from < 0) from = i; if (!quiet && from >= 0) { runs.push([from / 100, i / 100]); from = -1; } }
  const length = count / 100;
  const from = runs[0]?.[0] === 0 ? runs[0][1] : 0, to = runs.at(-1)?.[1] === length ? runs.at(-1)[0] : length;
  // The clip is cut at a much lower level than the one used to find pauses, so soft first and last sounds are kept whole.
  const faint = Math.max(floor / 12, 8);
  let head = 0, tail = count; while (head < count && level[head] < faint) head += 1; while (tail > head && level[tail - 1] < faint) tail -= 1;
  return { from, to, audible: [head / 100, tail / 100], pauses: runs.filter(([a, b]) => a > from && b < to && b - a >= 0.1) };
}
let cursor = 0.5;                                    // a moment of quiet before the first words
const pcm = [Buffer.alloc(Math.round(cursor * rate) * 2)];
for (const [index, beat] of beats.entries()) {
  const wav = await readFile(clips[index].file);
  const at = wav.indexOf(Buffer.from('data')) + 8;
  const whole = wav.subarray(at), found = quietRuns(whole, rate);
  // Keep only the spoken part of the clip (the model leaves uneven quiet at both ends), with a short fade so the cut is clean.
  const first = Math.max(0, Math.round((found.audible[0] - 0.03) * rate)), final = Math.min(whole.length / 2, Math.round((found.audible[1] + 0.05) * rate));
  const samples = Buffer.from(whole.subarray(first * 2, final * 2));
  for (let k = 0, fade = Math.min(rate / 200, samples.length / 4); k < fade; k += 1) { samples.writeInt16LE(Math.round(samples.readInt16LE(k * 2) * k / fade), k * 2); const end = samples.length - 2 - k * 2; samples.writeInt16LE(Math.round(samples.readInt16LE(end) * k / fade), end); }
  const shift = first / rate;
  const gap = beat.pause ?? (beat.last ? quietTime.chapter : quietTime.beat);
  beat.start = index ? cursor : 0;
  beat.clip = cursor + lead;
  beat.quiet = { from: found.from - shift, to: found.to - shift, pauses: found.pauses.map(([a, b]) => [a - shift, b - shift]) };
  beat.speech = [beat.clip + beat.quiet.from, beat.clip + beat.quiet.to];
  pcm.push(Buffer.alloc(Math.round(lead * rate) * 2), samples, Buffer.alloc(Math.round(gap * rate) * 2));
  cursor = beat.clip + samples.length / 2 / rate + gap;
  beat.end = cursor;
}
const total = cursor;
const raw = join(work, 'narration.pcm'), narration = join(work, 'narration.wav');
await writeFile(raw, Buffer.concat(pcm));
const measure = run('ffmpeg', ['-hide_banner', '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', raw, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-']);
const report = measure.stderr.slice(measure.stderr.lastIndexOf('{'));
const measured = JSON.parse(report.slice(0, report.indexOf('}') + 1));
run('ffmpeg', ['-hide_banner', '-y', '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', raw, '-af',
  `loudnorm=I=-16:TP=-1.5:LRA=11:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true`,
  '-ar', '48000', '-ac', '1', narration]);
log(`timeline: ${total.toFixed(1)} s (${Math.floor(total / 60)} min ${Math.round(total % 60)} s)`);

// 3. Captions and chapters -------------------------------------------------------------------------------------------
const stamp = (seconds) => { const ms = Math.round(seconds * 1000); const pad = (n, w = 2) => String(n).padStart(w, '0'); return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`; };
// Splits display text into caption-sized pieces: whole sentences where they fit, otherwise even parts broken at a comma or a space.
function breakAt(text, target) {
  let best = -1, cost = Infinity;
  for (let i = 1; i < text.length - 1; i += 1) {
    if (text[i] !== ' ') continue;
    const penalty = Math.abs(i - target) - (/[,;:—]/.test(text[i - 1]) ? 9 : 0) + (/^(a|an|the|to|of|and|or|your|in|on|at|for)$/i.test(text.slice(0, i).split(' ').pop()) ? 4 : 0);
    if (penalty < cost) { cost = penalty; best = i; }
  }
  return best;
}
const sentencesOf = (text) => text.split(/(?<=[.!?]["”’]?)\s+/).map((item) => item.trim()).filter(Boolean);
const letters = (text) => text.replace(/[^A-Za-z0-9]/g, '').length + 4;
function twoLines(text) {
  if (text.length <= 42) return text;
  let best = -1, cost = Infinity;
  for (let i = 1; i < text.length - 1; i += 1) {
    if (text[i] !== ' ') continue;
    const longest = Math.max(i, text.length - i - 1);
    const penalty = (longest > 42 ? 100 + longest : Math.abs(i - text.length / 2)) - (/[,;:—]/.test(text[i - 1]) ? 6 : 0);
    if (penalty < cost) { cost = penalty; best = i; }
  }
  return best < 0 ? text : text.slice(0, best) + '\n' + text.slice(best + 1);
}
// Caption timing follows the voice: sentences start and end at the real pauses in the clip, and a long sentence is
// divided in proportion to its letters, moved to a nearby pause when there is one.
const limit = 78, cues = [];
let estimated = 0;
for (const beat of beats) {
  const sentences = sentencesOf(beat.caption || beat.say);
  const [from, to] = beat.speech, span = to - from;
  const weights = sentences.map(letters), sum = weights.reduce((a, b) => a + b, 0);
  // The pause after each sentence but the last: the one nearest to where the letters say it should be, favouring longer pauses.
  const edges = [];
  let anchor = from, guessed = false;
  for (let i = 0; i < sentences.length - 1; i += 1) {
    const expected = anchor + (to - anchor) * weights[i] / weights.slice(i).reduce((a, b) => a + b, 0);
    const reach = Math.max(0.7, (to - anchor) * 0.25);
    const pick = beat.quiet.pauses.map(([a, b]) => [beat.clip + a, beat.clip + b]).filter(([a, b]) => a > anchor + 0.25 && Math.abs((a + b) / 2 - expected) < reach)
      .sort((x, y) => (Math.abs((x[0] + x[1]) / 2 - expected) - 1.5 * (x[1] - x[0])) - (Math.abs((y[0] + y[1]) / 2 - expected) - 1.5 * (y[1] - y[0])))[0];
    if (!pick) guessed = true;
    edges.push(pick || [expected, expected]);
    anchor = edges.at(-1)[1];
  }
  if (guessed) estimated += 1;
  const local = [];
  sentences.forEach((sentence, i) => {
    const start = i ? edges[i - 1][1] : from, end = i < edges.length ? edges[i][0] : to;
    const pieces = [];
    let rest = sentence, count = Math.ceil(sentence.length / limit);
    while (count > 1) { const cut = breakAt(rest, rest.length / count); if (cut < 0) break; pieces.push(rest.slice(0, cut)); rest = rest.slice(cut + 1); count -= 1; }
    pieces.push(rest);
    const total = pieces.map(letters).reduce((a, b) => a + b, 0);
    let at = start, used = 0;
    pieces.forEach((piece, p) => {
      used += letters(piece);
      let stop = p === pieces.length - 1 ? end : start + (end - start) * used / total, next = stop;
      if (p < pieces.length - 1) {
        const near = beat.quiet.pauses.map(([a, b]) => [beat.clip + a, beat.clip + b]).filter(([a, b]) => Math.abs((a + b) / 2 - stop) < 0.6 && a > at + 0.8 && b < end - 0.8).sort((x, y) => Math.abs((x[0] + x[1]) / 2 - stop) - Math.abs((y[0] + y[1]) / 2 - stop))[0];
        if (near) [stop, next] = near;
      }
      const last = local.at(-1);
      if (last && pieces.length === 1 && last.whole && (last.text.length < 24 || piece.length < 24) && (last.text + ' ' + piece).length <= limit) { last.text += ' ' + piece; last.end = stop; }
      else local.push({ start: at, end: stop, text: piece, whole: pieces.length === 1 });
      at = next;
    });
  });
  cues.push(...local);
}
cues.forEach((cue, i) => {
  const next = cues[i + 1];
  cue.start = Math.max(0, cue.start - 0.08);        // a touch early reads better than a touch late
  cue.end = Math.min(Math.max(cue.end + 0.25, cue.start + 1.2), next ? next.start - 0.12 : total, cue.start + 6.5);
  cue.text = twoLines(cue.text);
});
const vtt = 'WEBVTT\n\n' + cues.map((cue, i) => `${i + 1}\n${stamp(cue.start)} --> ${stamp(cue.end)}\n${cue.text}\n`).join('\n');
const captionsFile = join(output, stem + '-captions.vtt');
await writeFile(captionsFile, vtt);
const chapters = data.chapters.map((chapter, c) => ({ title: chapter.title, start: Number(beats.find((beat) => beat.chapter === c).start.toFixed(2)) }));
await writeFile(join(output, 'chapters.json'), JSON.stringify(chapters, null, 1));
const meta = join(work, 'chapters.ffmeta');
await writeFile(meta, ';FFMETADATA1\ntitle=' + data.title.replace(/[=;#\\\n]/g, ' ') + '\n' + chapters.map((chapter, c) => `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${Math.round(chapter.start * 1000)}\nEND=${Math.round((chapters[c + 1]?.start ?? total) * 1000)}\ntitle=${chapter.title.replace(/[=;#\\\n]/g, ' ')}\n`).join(''));
log(`captions: ${cues.length} cues (${beats.length - estimated} of ${beats.length} beats timed from the pauses in the voice); chapters: ${chapters.length}`);

// 4. Frames and video --------------------------------------------------------------------------------------------------
const outputs = {};
for (const format of wanted) {
  log(`${format}: drawing frames`);
  const frames = await renderFrames(config, scenesPath, work, format, { log });
  const quote = (file) => "file '" + file.replace(/'/g, "'\\''") + "'";
  const lines = [];
  beats.forEach((beat, index) => {
    const count = Math.round(beat.end * fps) - Math.round(beat.start * fps);
    const files = frames.beats[index], moving = index === 0 ? 0 : Math.min(transitionFrames, count - 1);
    for (let frame = 0; frame < moving; frame += 1) lines.push(quote(files[frame]), 'duration ' + (1 / fps).toFixed(6));
    lines.push(quote(files.at(-1)), 'duration ' + ((count - moving) / fps).toFixed(6));
  });
  lines.push(quote(frames.beats.at(-1).at(-1)));
  const list = join(work, `frames-${format}.txt`);
  await writeFile(list, lines.join('\n') + '\n');
  const suffix = format === 'wide' ? '-video.mp4' : `-video-${format}.mp4`;
  const file = join(output, stem + suffix);
  const encode = ['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-i', narration, '-i', meta, '-map', '0:v', '-map', '1:a', '-map_metadata', '2', '-map_chapters', '2',
    '-vf', `fps=${fps},scale=${formats[format].width}:${formats[format].height}:flags=lanczos:in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p`,
    '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.1', '-preset', 'slow', '-crf', String(config.crf ?? 22), '-g', String(fps * 5), '-keyint_min', String(fps),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-t', total.toFixed(3), '-movflags', '+faststart', file];
  const keyFile = join(work, `encode-${format}.key`);
  const key = createHash('sha256').update(lines.join('\n')).update(await readFile(narration)).update(await readFile(meta)).update(encode.join(' ')).digest('hex');
  if (existsSync(file) && existsSync(keyFile) && (await readFile(keyFile, 'utf8')) === key) log(`${format}: video is already up to date`);
  else { log(`${format}: encoding`); run('ffmpeg', encode); await writeFile(keyFile, key); }
  const poster = join(output, stem + (format === 'wide' ? '-poster.jpg' : `-poster-${format}.jpg`));
  if (frames.poster) run('ffmpeg', ['-hide_banner', '-y', '-i', frames.poster, '-vf', format === 'wide' ? 'scale=1280:720:flags=lanczos' : 'scale=1080:1350:flags=lanczos', '-q:v', '3', poster]);
  const [width, height, seconds] = run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'csv=p=0', file]).stdout.split(/[,\s]+/).filter(Boolean).map(Number);
  outputs[format] = { file, poster, width, height, seconds };
  log(`${format}: ${(await stat(file)).size / 1048576 | 0} MB`);
}

// 5. Manifest ----------------------------------------------------------------------------------------------------------
const entry = async (file) => ({ name: file.split('/').pop(), bytes: (await stat(file)).size, sha256: await sha(file) });
const revision = existsSync(join(config.model, 'FILES.md')) ? (await readFile(join(config.model, 'FILES.md'), 'utf8')).match(/Revision[^`]*`([^`]+)`/)?.[1] : null;
const manifest = {
  title: data.title, built: new Date().toISOString(), voice, speed, model: 'hexgrad/Kokoro-82M', modelRevision: revision, seconds: Number(total.toFixed(2)), beats: beats.length, cues: cues.length, chapters,
  scenes: await entry(scenesPath),
  sources: await Promise.all((data.sources || []).map((file) => entry(resolve(dirname(scenesPath), file)))),
  outputs: await Promise.all([...Object.values(outputs).flatMap((item) => [item.file, item.poster]).filter((file) => existsSync(file)), captionsFile, join(output, 'chapters.json')].map(entry)),
  videos: Object.fromEntries(Object.entries(outputs).map(([format, item]) => [format, { name: item.file.split('/').pop(), width: item.width, height: item.height, seconds: item.seconds }])),
};
await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 1));
await writeFile(join(work, 'timeline.json'), JSON.stringify(beats.map(({ say, caption, start, end, speech, chapter, quiet }) => ({ chapter, start, end, speech, pauses: quiet.pauses, say, caption })), null, 1));
log('done → ' + output);
