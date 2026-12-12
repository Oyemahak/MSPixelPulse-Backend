// Renders the frames of a lesson video with headless Chrome. One still is kept for each beat, plus the frames of the
// short eased transition into it. Imported by build-lesson-video.mjs; can also be run alone for a quick look:
//   node render-frames.mjs <config.json> <scenes.json> <output-folder> <wide|tall> [--stills]
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

export const formats = { wide: { width: 1920, height: 1080 }, tall: { width: 1080, height: 1350 } };
export const fps = 30, transitionFrames = 24;
const here = dirname(fileURLToPath(import.meta.url));

export async function loadConfig(path) {
  const config = JSON.parse(await readFile(path, 'utf8'));
  const base = dirname(resolve(path));
  for (const key of ['python', 'model', 'cache', 'pronunciation', 'library', 'logo', 'whisper']) if (config[key]) config[key] = resolve(base, config[key]);
  return config;
}

export async function openStage(config, scenesPath, format, data) {
  const { chromium } = createRequire(import.meta.url)(config.playwright);
  const browser = await chromium.launch({ executablePath: config.chrome, headless: true, args: ['--force-color-profile=srgb', '--font-render-hinting=none'] });
  const page = await browser.newPage({ viewport: formats[format], deviceScaleFactor: 1 });
  page.on('pageerror', (error) => { throw error; });
  await page.goto(pathToFileURL(join(here, 'scene.html')).href);
  const count = await page.evaluate((options) => window.setup(options), {
    format, data: { ...data, theme: data.theme || config.theme, brand: config.brand },
    assets: pathToFileURL(resolve(dirname(scenesPath), data.assets || '.')).href, library: pathToFileURL(config.library).href, logo: pathToFileURL(config.logo).href,
  });
  return { browser, page, count };
}

// Returns, for every beat, the list of frame files: transition frames first, the still last.
export async function renderFrames(config, scenesPath, output, format, { stillsOnly = false, log = () => {} } = {}) {
  const data = JSON.parse(await readFile(scenesPath, 'utf8'));
  const template = createHash('sha256');
  for (const name of ['scene.html', 'scene.css', 'scene.js', 'art.css', 'art.js']) template.update(await readFile(join(here, name)));
  // Extra sets of drawings (art-<name>.js / art-<name>.css, loaded by scene.html) count towards the frame cache as well.
  for (const name of (await readdir(here)).filter((file) => /^art-[\w-]+\.(css|js)$/.test(file)).sort()) template.update(await readFile(join(here, name)));
  const stamp = template.digest('hex').slice(0, 12);
  const folder = join(output, 'frames-' + format);
  await mkdir(folder, { recursive: true });
  const { browser, page, count } = await openStage(config, scenesPath, format, data);
  const shows = data.chapters.flatMap((chapter) => chapter.beats.map((beat) => JSON.stringify([chapter.title, beat.show])));
  const beats = [];
  try {
    for (let index = 0; index < count; index += 1) {
      const key = createHash('sha256').update(stamp + format + (shows[index - 1] || '') + shows[index] + (data.theme || config.theme) + (data.safeBottom || '')).digest('hex').slice(0, 16);
      const name = (suffix) => join(folder, `b${String(index).padStart(3, '0')}-${key}-${suffix}.jpg`);
      const files = [...Array(stillsOnly ? 0 : transitionFrames).keys()].map((frame) => name('t' + String(frame + 1).padStart(2, '0'))).concat(name('still'));
      const cached = files.every((file) => existsSync(file));
      await page.evaluate((i) => window.apply(i), index);
      if (!cached) {
        for (let frame = 1; frame <= (stillsOnly ? 0 : transitionFrames); frame += 1) {
          await page.evaluate((ms) => window.step(ms), frame * 1000 / fps);
          await page.screenshot({ path: files[frame - 1], type: 'jpeg', quality: 93 });
        }
        await page.evaluate(() => window.settle());
        await page.screenshot({ path: files.at(-1), type: 'jpeg', quality: 95 });
      } else await page.evaluate(() => window.settle());
      beats.push(files);
      if (index % 10 === 0) log(`${format}: beat ${index + 1} of ${count}${cached ? ' (cached)' : ''}`);
    }
    if (data.poster) {
      await page.evaluate((show) => window.poster(show), data.poster);
      await page.screenshot({ path: join(folder, 'poster.jpg'), type: 'jpeg', quality: 92 });
    }
  } finally { await browser.close(); }
  // Frames from earlier versions of a beat are no longer needed.
  const keep = new Set(beats.flat().concat(join(folder, 'poster.jpg')));
  for (const file of await readdir(folder)) if (!keep.has(join(folder, file)) && !stillsOnly) await import('node:fs/promises').then(({ rm }) => rm(join(folder, file)));
  return { beats, poster: data.poster ? join(folder, 'poster.jpg') : null };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [configPath, scenesPath, output, format = 'wide', flag] = process.argv.slice(2);
  const config = await loadConfig(configPath);
  const result = await renderFrames(config, resolve(scenesPath), resolve(output), format, { stillsOnly: flag === '--stills', log: console.log });
  await writeFile(join(resolve(output), `frames-${format}.json`), JSON.stringify(result));
  console.log('rendered', result.beats.length, 'beats');
}
