import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecipientThrottle } from './recipientThrottle.js';

test('one send per recipient per window, case-insensitive, then allowed again', () => {
  let now = 1_000_000;
  const throttle = createRecipientThrottle({ windowMs: 60_000, now: () => now });
  assert.equal(throttle.take('Person@Example.com'), true);
  assert.equal(throttle.recentlySent('person@example.com'), true);
  assert.equal(throttle.take('person@example.com '), false);
  assert.equal(throttle.take('other@example.com'), true, 'other recipients are independent');
  now += 60_000;
  assert.equal(throttle.recentlySent('person@example.com'), false);
  assert.equal(throttle.take('person@example.com'), true);
});

test('memory stays bounded under a flood of distinct addresses', () => {
  const now = 5_000;
  const throttle = createRecipientThrottle({ windowMs: 60_000, maxEntries: 50, now: () => now });
  for (let i = 0; i < 500; i += 1) throttle.take(`flood-${i}@example.com`);
  assert.ok(throttle.size() <= 50);
  assert.equal(throttle.recentlySent('flood-499@example.com'), true, 'newest entries are kept');
});
