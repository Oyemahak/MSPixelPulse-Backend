// Uploads a lesson's revision video files to its private lesson files, through the Academy API as a signed-in staff member.
//
//   node scripts/academy/media/upload-lesson-video.mjs <courseId> <lessonId> <folder> [--dry-run] [--force]
//
// The folder holds files whose names end in -video.mp4, -video-tall.mp4, -captions.vtt, -chapters.vtt, -poster.jpg and -poster-tall.jpg.
// Each file goes straight to private Drive storage and replaces the lesson's current file of the same kind; the older
// version stays in the lesson's archive. A file that is already there with the same name and size is skipped.
// Sign-in: see staff-api.mjs. ACADEMY_API chooses the server (default: the live Academy).
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { api, request, signIn } from './staff-api.mjs';

const kinds = [
  ['video', /-video\.mp4$/i, 'video/mp4'], ['video-tall', /-video-tall\.mp4$/i, 'video/mp4'],
  ['captions', /-captions\.vtt$/i, 'text/vtt'], ['chapters', /-chapters\.vtt$/i, 'text/vtt'], ['poster', /-poster\.jpe?g$/i, 'image/jpeg'], ['poster-tall', /-poster-tall\.jpe?g$/i, 'image/jpeg'],
];
const flags = process.argv.slice(2).filter((value) => value.startsWith('--'));
const [courseId, lessonId, folder] = process.argv.slice(2).filter((value) => !value.startsWith('--'));
const dryRun = flags.includes('--dry-run');
const megabytes = (bytes) => (bytes / 1024 / 1024).toFixed(1) + ' MB';

if (!courseId || !lessonId || !folder) {
  console.error('Usage: node scripts/academy/media/upload-lesson-video.mjs <courseId> <lessonId> <folder> [--dry-run] [--force]');
  process.exit(1);
}

const names = (await readdir(folder)).sort();
const files = [];
for (const [kind, pattern, mimeType] of kinds) {
  const matches = names.filter((name) => pattern.test(name));
  if (matches.length > 1) throw new Error('More than one file ends like a ' + kind + ' file: ' + matches.join(', '));
  if (matches.length) files.push({ kind, name: matches[0], mimeType, bytes: await readFile(join(folder, matches[0])) });
}
if (!files.some(({ kind }) => kind === 'video' || kind === 'video-tall')) throw new Error('No file ending in -video.mp4 or -video-tall.mp4 was found in ' + folder);
for (const file of files) {
  const limit = (file.mimeType === 'video/mp4' ? 300 : 50) * 1024 * 1024;
  if (!file.bytes.length || file.bytes.length > limit) throw new Error(file.name + ' is ' + megabytes(file.bytes.length) + '; the limit is ' + megabytes(limit) + '.');
  if (file.mimeType === 'video/mp4' && file.bytes.subarray(4, 8).toString() !== 'ftyp') throw new Error(file.name + ' is not an MP4 file.');
  if (['captions', 'chapters'].includes(file.kind) && !file.bytes.subarray(0, 12).toString().includes('WEBVTT')) throw new Error(file.name + ' is not a WebVTT captions file.');
  console.log('Found ' + file.kind.padEnd(11) + megabytes(file.bytes.length).padStart(9) + '  ' + file.name);
}
if (dryRun) {
  console.log('Dry run: the files are valid. Nothing was uploaded.');
  process.exit(0);
}

const token = await signIn();
const base = '/courses/' + courseId + '/lessons/' + lessonId + '/materials';

const { materials } = await request(token, base);
for (const file of files) {
  const current = materials.find((item) => item.role === file.kind);
  if (current && current.name === file.name && Number(current.size) === file.bytes.length && !flags.includes('--force')) {
    file.id = current.id;
    console.log('Already there: ' + file.name);
    continue;
  }
  const upload = await request(token, base + '/upload', 'POST', { name: file.name, size: file.bytes.length, ...(current ? { replaceId: current.id } : {}) });
  const sent = await fetch(upload.url, { method: 'PUT', headers: { 'content-type': upload.mimeType }, body: file.bytes });
  const stored = await sent.json().catch(() => null);
  if (!sent.ok || !stored?.id) throw new Error('Storage did not accept ' + file.name + ' (' + sent.status + ').');
  const saved = await request(token, base + '/complete', 'POST', { token: upload.token, driveId: stored.id });
  file.id = saved.id;
  console.log((current ? 'Replaced: ' : 'Uploaded: ') + file.name);
}

// Play-back check: ask for a private address, then read the first and the last piece and compare them with the local file.
for (const file of files.filter(({ mimeType }) => mimeType === 'video/mp4')) {
  const link = await request(token, base + '/' + file.id + '/stream', 'POST', {});
  const address = api + link.path;
  const size = file.bytes.length;
  const first = await fetch(address, { headers: { range: 'bytes=0-' } });
  const head = Buffer.from(await first.arrayBuffer());
  const total = Number((first.headers.get('content-range') || '').split('/')[1]);
  const tailStart = Math.max(0, size - 65536);
  const last = await fetch(address, { headers: { range: 'bytes=' + tailStart + '-' + (size - 1) } });
  const tail = Buffer.from(await last.arrayBuffer());
  const same = (a, b) => createHash('sha256').update(a).digest('hex') === createHash('sha256').update(b).digest('hex');
  const ok = first.status === 206 && last.status === 206 && total === size
    && same(head, file.bytes.subarray(0, head.length)) && same(tail, file.bytes.subarray(tailStart));
  console.log((ok ? 'Plays back: ' : 'CHECK FAILED: ') + file.name + ' (' + megabytes(size) + ', first piece ' + megabytes(head.length) + ')');
  if (!ok) process.exitCode = 1;
}
const after = await request(token, base);
console.log('Lesson video files now: ' + after.materials.filter((item) => item.role).map((item) => item.role).join(', '));
