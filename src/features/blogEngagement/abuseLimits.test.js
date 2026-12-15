import test from 'node:test';
import assert from 'node:assert/strict';
import app from '../../app.js';
import { createRecipientThrottle } from '../../lib/recipientThrottle.js';
import { subscriptionConfirmationRecentlySent } from './controllers/blog.controller.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

async function withServer(run) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const { port } = server.address();
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise((done) => server.close(done));
  }
}

test('POST /api/aurel-contact is rate limited per IP (validation failures count, nothing is sent)', async () => {
  await withServer(async (base) => {
    const statuses = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await fetch(`${base}/api/aurel-contact`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clientId: 'bad' }),
      });
      statuses.push(res.status);
    }
    assert.deepEqual(statuses, [400, 400, 400, 400, 400, 429]);
  });
});

test('blog reactions and shares that email the owner are capped per IP', async () => {
  await withServer(async (base) => {
    const statuses = [];
    for (let i = 0; i < 21; i += 1) {
      const res = await fetch(`${base}/api/blog-engagement/example-post/${i % 2 ? 'shares' : 'reaction'}`, {
        method: i % 2 ? 'POST' : 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      statuses.push(res.status);
    }
    assert.ok(statuses.slice(0, 20).every((status) => status === 400), statuses.join(','));
    assert.equal(statuses[20], 429);
  });
});

test('blog subscriptions have their own tighter limit', async () => {
  await withServer(async (base) => {
    const statuses = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await fetch(`${base}/api/blog-engagement/subscriptions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ _hp: 'bot' }),
      });
      statuses.push(res.status);
    }
    assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429], 'honeypot still answers 201 until the limit');
  });
});

test('a pending subscriber is not re-sent a confirmation within the hour', () => {
  const now = Date.UTC(2026, 11, 15, 12);
  const throttle = createRecipientThrottle({ now: () => now });
  const pending = {
    email: 'reader@example.com',
    status: 'pending',
    confirmationTokenHash: 'abc',
    confirmationEmailStatus: 'sent',
    confirmationExpiresAt: new Date(now - 10 * 60 * 1000 + DAY).toISOString(),
  };
  assert.equal(subscriptionConfirmationRecentlySent(pending, { now, throttle }), true);
  assert.equal(subscriptionConfirmationRecentlySent({ ...pending, confirmationExpiresAt: new Date(now - 2 * HOUR + DAY) }, { now, throttle }), false);
  assert.equal(subscriptionConfirmationRecentlySent({ ...pending, confirmationEmailStatus: 'failed' }, { now, throttle }), false, 'a failed send may be retried');
  assert.equal(subscriptionConfirmationRecentlySent({ ...pending, status: 'unsubscribed' }, { now, throttle }), false);
  assert.equal(subscriptionConfirmationRecentlySent(null, { now, throttle }), false);

  const stale = { ...pending, confirmationExpiresAt: null };
  assert.equal(subscriptionConfirmationRecentlySent(stale, { now, throttle }), false);
  throttle.take('reader@example.com');
  assert.equal(subscriptionConfirmationRecentlySent(stale, { now, throttle }), true, 'the in-memory record covers a stale row');
  assert.equal(subscriptionConfirmationRecentlySent({ ...stale, confirmationTokenHash: '' }, { now, throttle }), false, 'never strand a subscriber without a link');
});
