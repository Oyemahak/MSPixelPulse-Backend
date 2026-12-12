// Makes contact sheets from a finished video so a person can look over every chapter quickly:
//   node review-sheets.mjs <video.mp4> <chapters.json> <output-folder> <name> [frames-per-chapter]
// Each chapter gives one row of frames spread evenly through it. Three chapters go on each sheet.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

const [video, chaptersPath, output, name, perChapter = '4'] = process.argv.slice(2);
if (!name) { console.error('Usage: review-sheets.mjs <video.mp4> <chapters.json> <output-folder> <name> [frames-per-chapter]'); process.exit(1); }
const chapters = JSON.parse(await readFile(chaptersPath, 'utf8'));
const probe = (entries) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', entries, '-of', 'csv=p=0', video], { encoding: 'utf8' }).trim();
const total = Number(probe('format=duration'));
const [width, height] = probe('stream=width,height').split(',').map(Number);
const count = Number(perChapter), cell = width >= height ? 480 : 330, temp = join(output, '.frames-' + name);
await mkdir(temp, { recursive: true });
const rows = 3;
for (let sheet = 0; sheet * rows < chapters.length; sheet += 1) {
  const inputs = [];
  for (const [index, chapter] of chapters.slice(sheet * rows, sheet * rows + rows).entries()) {
    const end = chapters[sheet * rows + index + 1]?.start ?? total;
    for (let frame = 0; frame < count; frame += 1) {
      const at = chapter.start + 1.2 + (end - chapter.start - 2.2) * frame / Math.max(1, count - 1);
      const file = join(temp, `${sheet}-${index}-${frame}.png`);
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', at.toFixed(2), '-i', video, '-frames:v', '1', '-vf', `scale=${cell}:-2:flags=lanczos`, file]);
      inputs.push(file);
    }
  }
  const lines = Math.ceil(inputs.length / count);
  const file = join(output, `${name}-${String(sheet + 1).padStart(2, '0')}.jpg`);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...inputs.flatMap((input) => ['-i', input]), '-filter_complex', `${inputs.map((_, i) => `[${i}:v]`).join('')}xstack=inputs=${inputs.length}:layout=${inputs.map((_, i) => `${(i % count) ? Array.from({ length: i % count }, (_, k) => 'w' + k).join('+') : 0}_${Math.floor(i / count) ? Array.from({ length: Math.floor(i / count) }, (_, k) => 'h' + k * count).join('+') : 0}`).join('|')}:fill=white`, '-frames:v', '1', '-q:v', '3', file]);
  console.log(file, `(${lines} chapters)`);
}
await rm(temp, { recursive: true });
