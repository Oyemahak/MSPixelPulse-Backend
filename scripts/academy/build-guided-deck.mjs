// Builds a guided lesson deck (editable PowerPoint + matching slide preview) from a slide plan.
// Usage: node scripts/academy/build-guided-deck.mjs <plan.json> <pictures-folder> <output-folder>
// Every PNG below the pictures folder is available to the plan by its file name without ".png".
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { join, basename, resolve } from 'node:path';
import { guidedDeckPair } from '../../src/features/academy/guidedDeck.js';

const [planPath, pictures, output] = process.argv.slice(2);
if (!planPath || !pictures || !output) throw new Error('Usage: build-guided-deck.mjs <plan.json> <pictures-folder> <output-folder>');
const images = new Map();
for (const entry of await readdir(pictures, { recursive: true })) {
  if (entry.endsWith('.png')) images.set(basename(entry, '.png'), await readFile(join(pictures, entry)));
}
const pair = await guidedDeckPair(JSON.parse(await readFile(planPath, 'utf8')), images);
await mkdir(output, { recursive: true });
await writeFile(join(output, pair.deck.name), pair.deck.buffer);
await writeFile(join(output, pair.preview.name), pair.preview.buffer);
console.log(`${pair.slideCount} slides → ${resolve(output, pair.deck.name)} (${Math.round(pair.deck.buffer.length / 1024)} KB) and preview (${Math.round(pair.preview.buffer.length / 1024)} KB)`);
