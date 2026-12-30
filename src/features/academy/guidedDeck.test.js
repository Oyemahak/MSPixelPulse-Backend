import test from 'node:test';
import assert from 'node:assert/strict';
import { validatedDeck, markBadgeSpots } from './guidedDeck.js';

test('a drawn teaching picture is kept apart from a real screenshot', () => {
  const deck = validatedDeck({ title: 'Day 2', slides: [
    { layout: 'picture', title: 'Gmail settings', image: 'gmail-settings', drawn: true },
    { layout: 'picture', title: 'Chrome startup', image: 'chrome-startup' },
    { layout: 'picture', title: 'Not a flag', image: 'chrome-tabs', drawn: 'yes' },
  ] });
  assert.deepEqual(deck.slides.map((slide) => slide.drawn ?? false), [true, false, false]);
});

test('independent tips can be shown without arrows between them', () => {
  const deck = validatedDeck({ title: 'Day 1', slides: [
    { layout: 'steps', title: 'Bonus tips', separate: true, items: [{ label: 'Spotlight' }, { label: 'Quick Look' }] },
    { layout: 'steps', title: 'Make a folder', items: [{ label: 'New folder' }, { label: 'Name it' }] },
    { layout: 'steps', title: 'Not a flag', separate: 'yes', items: [{ label: 'One' }, { label: 'Two' }] },
  ] });
  assert.deepEqual(deck.slides.map((slide) => slide.separate ?? false), [true, false, false]);
});

test('numbers beside highlighted boxes never sit on top of each other', () => {
  const area = { x: 0, y: 0, w: 700, h: 460 };
  const overlaps = (a, b) => Math.abs(a[0] - b[0]) < 40 && Math.abs(a[1] - b[1]) < 40;
  // Three tabs side by side at the top of a screenshot, and a column of short menu rows.
  for (const boxes of [[[40, 10, 16, 14], [60, 10, 16, 14], [80, 10, 260, 16]], [[200, 100, 320, 14], [200, 118, 320, 14], [200, 136, 320, 14]]]) {
    const spots = markBadgeSpots(boxes, area);
    spots.forEach((spot, i) => {
      assert.ok(spot[0] >= 0 && spot[1] >= 0 && spot[0] + 40 <= 700 && spot[1] + 40 <= 460, 'stays inside the picture');
      spots.slice(i + 1).forEach((other) => assert.ok(!overlaps(spot, other), `numbers ${i + 1} and others are apart`));
    });
  }
  // A roomy box keeps its number on its top-left corner, as before.
  assert.deepEqual(markBadgeSpots([[100, 100, 200, 120]], area), [[80, 80]]);
});
