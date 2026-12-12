import test from 'node:test';
import assert from 'node:assert/strict';
import { validatedDeck } from './guidedDeck.js';

test('a drawn teaching picture is kept apart from a real screenshot', () => {
  const deck = validatedDeck({ title: 'Day 2', slides: [
    { layout: 'picture', title: 'Gmail settings', image: 'gmail-settings', drawn: true },
    { layout: 'picture', title: 'Chrome startup', image: 'chrome-startup' },
    { layout: 'picture', title: 'Not a flag', image: 'chrome-tabs', drawn: 'yes' },
  ] });
  assert.deepEqual(deck.slides.map((slide) => slide.drawn ?? false), [true, false, false]);
});
