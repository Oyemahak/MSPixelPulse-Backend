// Builds a narrated lesson video from one scenes.json, entirely on this computer:
//   node build-lesson-video.mjs <scenes.json> <output-folder> [--config media.config.json] [--formats wide,tall] [--work folder]
// Steps: narration (Kokoro, cached per beat) → frames (headless Chrome) → MP4 (ffmpeg) + captions, chapters, posters, manifest.
// Add --captions-only to stop after the narration, captions and chapter files (no frames or video).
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
const captionsOnly = args.includes('--captions-only') && Boolean(args.splice(args.indexOf('--captions-only'), 1));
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
  beat.trim = shift;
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
// Caption timing comes from the voice itself: tts.py saves when every spoken word starts and ends, and each caption
// begins with its first word and ends with its last. Nothing is estimated from the length of the text.
const lineLimit = 42;                                // characters on one caption line; a caption has at most two lines
const plain = (text) => text.toLowerCase().replace(/[’']/g, '').match(/[a-z0-9]+/g) || [];
const dangling = new Set(['a', 'an', 'the', 'of', 'to', 'and', 'or', 'your', 'my', 'our', 'for', 'with', 'from', 'into', 'by', 'is', 'are', 'its']);
const joining = new Set(['and', 'or', 'but', 'then', 'so', 'when', 'if', 'because', 'which', 'that', 'while', 'where', 'with', 'without', 'such', 'unless', 'until', 'after', 'before', 'as', 'to', 'for', 'from', 'in', 'on', 'at']);
const bare = (word) => word.toLowerCase().replace(/[^a-z0-9’']/g, '');
const endsSentence = (word) => /[.!?]["”’)]*$/.test(word);
const endsPhrase = (word) => /[,;:—–]["”’)]*$/.test(word);
// Words that should not end the first line of a caption, because they belong with what follows.
const lineDangling = new Set([...dangling, 'in', 'on', 'at', 'we', 'you', 'i', 'they', 'such', 'than', 'that', 'this', 'these', 'those', 'be', 'can', 'will', 'as', 'when', 'if', 'but', 'then', 'so']);
// Where to break a caption into two lines: both lines fit, the lines are close in length, and the break follows the
// phrasing. Returns the text with its line break and how awkward the best break is (0 = a natural break).
function layout(text) {
  if (text.length <= lineLimit) return [text, 0];
  const parts = text.split(' ');
  let best = -1, cost = Infinity, awkward = 0, left = 0;
  for (let i = 0; i < parts.length - 1; i += 1) {
    left += parts[i].length + (i ? 1 : 0);
    const right = text.length - left - 1;
    const clumsy = (lineDangling.has(bare(parts[i])) && !endsPhrase(parts[i]) && !endsSentence(parts[i]) ? 12 : 0)
      + (i === parts.length - 2 && parts[i + 1].length < 6 ? 6 : 0) + (i === 0 && parts[0].length < 6 ? 6 : 0);
    const penalty = (Math.max(left, right) > lineLimit ? 1000 : 0) + Math.abs(left - right) / 4 + clumsy
      - (endsSentence(parts[i]) || endsPhrase(parts[i]) ? 6 : 0) - (joining.has(bare(parts[i + 1])) ? 2 : 0);
    if (penalty < cost) { cost = penalty; best = left; awkward = clumsy; }
  }
  return best < 0 ? [text, 1000] : [text.slice(0, best) + '\n' + text.slice(best + 1), awkward];
}
const twoLines = (text) => layout(text)[0];
const fits = (text) => layout(text)[0].split('\n').every((line) => line.length <= lineLimit);
// Lines up the written caption words with the spoken words (they differ where a symbol or an address is read aloud).
function wordTimes(written, spoken) {
  const a = written.flatMap((word, w) => plain(word).map((text) => ({ text, w }))), b = spoken.flatMap(([text, start, end]) => plain(text).map((part) => ({ text: part, start, end })));
  const n = a.length, m = b.length, table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) table[i][j] = a[i].text === b[j].text ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const match = new Array(n).fill(-1);
  for (let i = 0, j = 0; i < n && j < m;) { if (a[i].text === b[j].text) { match[i] = j; i += 1; j += 1; } else if (table[i + 1][j] >= table[i][j + 1]) i += 1; else j += 1; }
  // Written words with no spoken twin share the spoken words that sit between their matched neighbours.
  for (let i = 0; i < n; i += 1) {
    if (match[i] >= 0) { a[i].start = b[match[i]].start; a[i].end = b[match[i]].end; continue; }
    let to = i; while (to < n && match[to] < 0) to += 1;
    const before = i ? match[i - 1] : -1, after = to < n ? match[to] : m, free = after - before - 1, run = to - i;
    for (let k = 0; k < run; k += 1) {
      if (free > 0) { const first = before + 1 + Math.floor(k * free / run), last = Math.max(first, before + Math.floor((k + 1) * free / run)); a[i + k].start = b[first].start; a[i + k].end = b[last].end; }
      else { const at = after < m ? b[after].start : b[m - 1]?.end ?? 0; a[i + k].start = at; a[i + k].end = at; }
    }
    i = to - 1;
  }
  const times = written.map(() => null);
  for (const part of a) times[part.w] = times[part.w] ? [times[part.w][0], part.end] : [part.start, part.end];
  return { times, matched: match.filter((j) => j >= 0).length, parts: n };
}
// Divides one beat into captions: whole sentences where they fit, otherwise at commas and natural joins, never a
// word or two alone, and never ending on a word that belongs with what follows ("the", "to", "your" …).
function divide(words) {
  const count = words.length, best = new Array(count + 1).fill(Infinity), back = new Array(count + 1).fill(-1);
  best[0] = 0;
  const sentenceStart = (i) => i === 0 || endsSentence(words[i - 1].text);
  for (let j = 1; j <= count; j += 1) {
    for (let i = j - 1; i >= 0 && j - i <= 26; i -= 1) {
      if (best[i] === Infinity) continue;
      const piece = words.slice(i, j), text = piece.map((word) => word.text).join(' ');
      if (!fits(text)) { if (text.length > lineLimit * 2 + 1) break; continue; }
      const seconds = piece.at(-1).end - piece[0].start;
      if (seconds > 6.2) continue;
      const whole = sentenceStart(i) && endsSentence(words[j - 1].text);
      let cost = 10 + Math.abs(text.length - 50) / 25;
      if (j < count && !endsSentence(words[j - 1].text)) {
        cost += endsPhrase(words[j - 1].text) ? 4 : dangling.has(bare(words[j - 1].text)) ? 40 : joining.has(bare(words[j].text)) ? 9 : 16;
        if (words[j].start - words[j - 1].end >= 0.12) cost -= 4;      // the voice really pauses here
      }
      for (let k = i; k < j - 1; k += 1) {
        if (!endsSentence(words[k].text)) continue;                    // two sentences in one caption: only short whole ones
        const first = words.slice(i, k + 1).map((word) => word.text).join(' ').length, second = text.length - first - 1;
        cost += whole && Math.min(first, second) < 24 ? 2 : 60;
      }
      if (text.length < 16 || piece.length < 2) cost += whole ? 8 : 45; else if (text.length < 24 && !whole) cost += 12;
      if (seconds < 1) cost += 15;
      cost += layout(text)[1] * 6;                                      // an awkward line break: prefer two captions
      if (best[i] + cost < best[j]) { best[j] = best[i] + cost; back[j] = i; }
    }
  }
  if (best[count] === Infinity) throw new Error('A caption could not be divided: ' + words.map((word) => word.text).join(' ').slice(0, 80));
  const pieces = [];
  for (let j = count; j > 0; j = back[j]) pieces.unshift(words.slice(back[j], j));
  return pieces;
}
const cues = [];
let matched = 0, parts = 0;
for (const [index, beat] of beats.entries()) {
  const side = clips[index].words;
  if (!side || !existsSync(side)) throw new Error('Word timings are missing for a narration clip. Run the build again with the current tts.py.');
  const shift = beat.clip - beat.trim;                // from a moment in the clip file to the same moment in the video
  const spoken = JSON.parse(await readFile(side, 'utf8')).map(([text, start, end]) => [text, start + shift, end + shift]);
  const written = (beat.caption || beat.say).split(/\s+/).filter(Boolean);
  const found = wordTimes(written, spoken);
  matched += found.matched; parts += found.parts;
  if (found.parts && found.matched / found.parts < 0.6) throw new Error('The caption does not follow the narration: ' + written.join(' ').slice(0, 80));
  const words = [];
  written.forEach((text, w) => {
    const time = found.times[w];
    if (time) words.push({ text, start: time[0], end: time[1] });
    else if (words.length) words.at(-1).text += ' ' + text;            // a dash or a symbol stays with the word before it
    else words.push({ text, start: spoken[0]?.[1] ?? beat.speech[0], end: spoken[0]?.[1] ?? beat.speech[0] });
  });
  for (const piece of divide(words)) cues.push({ beat: index, voice: [piece[0].start, piece.at(-1).end], text: piece.map((word) => word.text).join(' ') });
}
const captionLead = 0.02;                             // a caption appears this long before its first word, never earlier
cues.forEach((cue) => { cue.start = Math.max(0, cue.voice[0] - captionLead); });
cues.forEach((cue, i) => {
  const next = cues[i + 1];
  cue.end = Math.min(Math.max(cue.voice[1] + 0.3, cue.start + 1.2), next ? next.start - 0.02 : total, cue.start + 6.5);
  cue.lines = twoLines(cue.text);
});
const vtt = 'WEBVTT\n\n' + cues.map((cue, i) => `${i + 1}\n${stamp(cue.start)} --> ${stamp(cue.end)}\n${cue.lines}\n`).join('\n');
const captionsFile = join(output, stem + '-captions.vtt');
await writeFile(captionsFile, vtt);
await writeFile(join(work, 'caption-timing.json'), JSON.stringify(cues.map(({ start, end, voice, text, beat }) => ({ start: Number(start.toFixed(3)), end: Number(end.toFixed(3)), voiceStart: Number(voice[0].toFixed(3)), voiceEnd: Number(voice[1].toFixed(3)), beat, text })), null, 1));
const chapters = data.chapters.map((chapter, c) => ({ title: chapter.title, start: Number(beats.find((beat) => beat.chapter === c).start.toFixed(2)) }));
await writeFile(join(output, 'chapters.json'), JSON.stringify(chapters, null, 1));
// The same chapters as a standard WebVTT chapters file, for a player's chapter list. Together they cover the whole video.
const chaptersFile = join(output, stem + '-chapters.vtt');
await writeFile(chaptersFile, 'WEBVTT\n\n' + chapters.map((chapter, c) => `${c + 1}\n${stamp(chapter.start)} --> ${stamp(chapters[c + 1]?.start ?? total)}\n${chapter.title.replace(/-->/g, '→').replace(/\s+/g, ' ')}\n`).join('\n'));
const meta = join(work, 'chapters.ffmeta');
await writeFile(meta, ';FFMETADATA1\ntitle=' + data.title.replace(/[=;#\\\n]/g, ' ') + '\n' + chapters.map((chapter, c) => `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${Math.round(chapter.start * 1000)}\nEND=${Math.round((chapters[c + 1]?.start ?? total) * 1000)}\ntitle=${chapter.title.replace(/[=;#\\\n]/g, ' ')}\n`).join(''));
log(`captions: ${cues.length} cues, every one timed from the spoken words (${matched} of ${parts} words matched exactly); chapters: ${chapters.length}`);

if (captionsOnly) { log('captions only → ' + output); process.exit(0); }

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
  outputs: await Promise.all([...Object.values(outputs).flatMap((item) => [item.file, item.poster]).filter((file) => existsSync(file)), captionsFile, chaptersFile, join(output, 'chapters.json')].map(entry)),
  videos: Object.fromEntries(Object.entries(outputs).map(([format, item]) => [format, { name: item.file.split('/').pop(), width: item.width, height: item.height, seconds: item.seconds }])),
};
await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 1));
await writeFile(join(work, 'timeline.json'), JSON.stringify(beats.map(({ say, caption, start, end, speech, chapter, quiet }) => ({ chapter, start, end, speech, pauses: quiet.pauses, say, caption })), null, 1));
log('done → ' + output);
