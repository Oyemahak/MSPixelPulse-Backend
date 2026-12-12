// Checks that nothing a student needs to read or see sits in the bottom band of the frame, where the phone's own
// full-screen player draws captions and a video player shows its controls. Backgrounds, the decorative circles and
// the thin chapter progress line may sit there.
//   node check-safe-area.mjs <scenes.json> [--formats wide,tall] [--band 0.16] [--config media.config.json]
// Uses scenes.json "safeBottom" as the band when --band is not given. Exits with status 1 when anything is inside it.
import { join, dirname, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig, openStage, formats } from './render-frames.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => { const at = args.indexOf('--' + name); return at < 0 ? fallback : args.splice(at, 2)[1]; };
const configPath = resolve(option('config', join(here, '..', 'media.config.json')));
const wanted = option('formats', 'wide,tall').split(',');
const bandOption = option('band', null);
const [scenesArg] = args;
if (!scenesArg) { console.error('Usage: check-safe-area.mjs <scenes.json> [--formats wide,tall] [--band 0.16]'); process.exit(1); }
const scenesPath = resolve(scenesArg);
const config = await loadConfig(configPath);
const data = JSON.parse(await readFile(scenesPath, 'utf8'));
const band = Number(bandOption ?? data.safeBottom ?? 0.16);
const problems = [];
for (const format of wanted) {
  const { browser, page, count } = await openStage(config, scenesPath, format, data);
  const limit = Math.floor(formats[format].height * (1 - band));
  let lowest = 0;
  try {
    for (let index = 0; index < count; index += 1) {
      await page.evaluate((i) => window.apply(i), index);
      await page.evaluate(() => window.settle());
      const found = await page.evaluate((line) => {
        const seen = (node) => { const style = getComputedStyle(node); return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05; };
        const shown = (node) => { for (let at = node; at && at.id !== 'frame'; at = at.parentElement) if (!seen(at)) return false; return true; };
        const selectors = ['.scene.on .visual', '.scene.on .vcap', '.panel.on h2', '.panel.on p', '.panel.on .appicon', '.panel.on .key', '.panel.on .list > div',
          '.scene.on.title .kicker', '.scene.on.title h1', '.scene.on.title p', '.scene.on.title .icons img', '.scene.on.title .items > div', '.header .chapter', '.header .brand'];
        const out = [];
        let lowest = 0;
        for (const selector of selectors) for (const node of document.querySelectorAll(selector)) {
          if (!shown(node) || (node.classList.contains('vcap') && !node.textContent.trim())) continue;
          const box = node.getBoundingClientRect();
          if (!box.height) continue;
          lowest = Math.max(lowest, box.bottom);
          if (box.bottom > line + 0.5) out.push(`${selector} reaches ${Math.round(box.bottom)} px: ${(node.textContent || node.getAttribute('src') || '').trim().replace(/\s+/g, ' ').slice(0, 50)}`);
        }
        return { out, lowest };
      }, limit);
      lowest = Math.max(lowest, found.lowest);
      for (const text of found.out) problems.push(`${format} beat ${index + 1}: ${text} (limit ${limit} px)`);
    }
  } finally { await browser.close(); }
  console.log(`${format}: ${count} beats, lowest content ends at ${Math.round(lowest)} px of ${formats[format].height} (band starts at ${limit} px)`);
}
console.log(problems.length ? problems.join('\n') : `nothing inside the bottom ${Math.round(band * 100)}%`);
process.exit(problems.length ? 1 : 0);
