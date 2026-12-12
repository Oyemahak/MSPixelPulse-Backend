// Saves one built-in drawing (art.js, art-web.js) as a PNG, so the same drawing can be used on a slide and in the video:
//   node render-art.mjs <art> "<state words>" <output.png> [--spots] [--config media.config.json]
// --spots outlines every named region, to check that highlights will land in the right place.
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from './render-frames.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => { const at = args.indexOf('--' + name); if (at < 0) return false; args.splice(at, 1); return true; };
const option = (name, fallback) => { const at = args.indexOf('--' + name); return at < 0 ? fallback : args.splice(at, 2)[1]; };
const outline = flag('spots');
const config = await loadConfig(resolve(option('config', join(here, '..', 'media.config.json'))));
const [name, state = '', output] = args;
if (!output) { console.error('Usage: render-art.mjs <art> "<state words>" <output.png> [--spots] [--config file]'); process.exit(1); }
const { chromium } = createRequire(import.meta.url)(config.playwright);
const browser = await chromium.launch({ executablePath: config.chrome, headless: true, args: ['--force-color-profile=srgb', '--font-render-hinting=none'] });
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(join(here, 'scene.html')).href);
  const size = await page.evaluate(async ({ name, state, library, outline }) => {
    if (!window.ART[name]) throw new Error('There is no drawing called ' + name + '. Known: ' + Object.keys(window.ART).join(', '));
    const art = window.ART[name](library);
    document.body.innerHTML = '<div id="one" style="position:relative;overflow:hidden;width:' + art.width + 'px;height:' + art.height + 'px">' + art.html + '</div>';
    document.querySelector('.art').dataset.state = state;
    if (outline) for (const [key, [x, y, w, h]] of Object.entries(art.spots)) {
      const box = document.createElement('div');
      box.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;outline:3px solid #f0f;font:600 15px Arial;color:#f0f;z-index:99`;
      box.textContent = key; document.getElementById('one').append(box);
    }
    await document.fonts.ready;
    await Promise.all([...document.images].map((image) => image.decode().catch(() => {})));
    for (const animation of document.getAnimations()) animation.finish();
    return { width: art.width, height: art.height };
  }, { name, state, library: pathToFileURL(config.library).href, outline });
  await page.setViewportSize(size);
  await page.locator('#one').screenshot({ path: resolve(output) });
  console.log(name, '[' + state + ']', '→', resolve(output));
} finally { await browser.close(); }
