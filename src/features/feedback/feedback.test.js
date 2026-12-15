import test from 'node:test';
import assert from 'node:assert/strict';
import app from '../../app.js';
import { feedbackHandler, feedbackReplyTo, FEEDBACK_LIMITS } from './feedback.js';

function fakeResponse() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

// The exact payload the home-page Feedback component sends today.
const componentPayload = {
  name: 'Example Visitor',
  email: 'visitor@example.com',
  message: 'New Feedback\n\nFrom: Example Visitor\nEmail: visitor@example.com\nBusiness: Example Bakery\n\nMessage:\nLovely site.',
};

function spy(status = 'sent') {
  const calls = [];
  return { calls, deliver: async (input) => { calls.push(input); return { status }; } };
}

test('feedback notifies the owner only, with the visitor as reply-to', async () => {
  const { calls, deliver } = spy();
  const res = fakeResponse();
  await feedbackHandler({ deliver, ownerRecipient: () => 'owner@example.com' })({ body: componentPayload }, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.ok, true);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(calls.length, 1, 'exactly one email: no confirmation to the submitter');
  assert.deepEqual(calls[0].recipients, ['owner@example.com']);
  assert.equal(calls[0].type, 'feedback_notification');
  assert.match(calls[0].message.replyTo, /visitor@example\.com/);
  assert.match(calls[0].message.text, /Lovely site\./);
  assert.match(calls[0].dedupeKey, /^feedback:[a-f0-9]{32}$/);
  assert.deepEqual(calls[0].metadata, { source: 'home-feedback' }, 'no submitted text in the log row');
});

test('reply-to is always a single recipient', () => {
  assert.equal(feedbackReplyTo('Example Visitor', 'visitor@example.com'), '"Example Visitor" <visitor@example.com>');
  assert.equal(feedbackReplyTo('', 'visitor@example.com'), 'visitor@example.com');
  assert.equal(
    feedbackReplyTo('Evil <attacker@example.net>, Bob', 'visitor@example.com'),
    '"Evil attacker@example.net Bob" <visitor@example.com>',
  );
  assert.equal(feedbackReplyTo('Bob', 'a>,b@example.com'), undefined);
});

test('the same feedback twice uses the same dedupe key; different text does not', async () => {
  const { calls, deliver } = spy();
  const handler = feedbackHandler({ deliver, ownerRecipient: () => 'owner@example.com' });
  await handler({ body: componentPayload }, fakeResponse());
  await handler({ body: { ...componentPayload, email: 'VISITOR@example.com' } }, fakeResponse());
  await handler({ body: { ...componentPayload, message: 'Something else entirely.' } }, fakeResponse());
  assert.equal(calls[0].dedupeKey, calls[1].dedupeKey);
  assert.notEqual(calls[0].dedupeKey, calls[2].dedupeKey);
});

test('honeypot, validation and length limits never send', async () => {
  const { calls, deliver } = spy();
  const handler = feedbackHandler({ deliver, ownerRecipient: () => 'owner@example.com' });
  const bot = fakeResponse();
  await handler({ body: { ...componentPayload, _hp: 'filled' } }, bot);
  assert.equal(bot.statusCode, 201);
  for (const body of [
    { ...componentPayload, email: 'not-an-email' },
    { ...componentPayload, name: '' },
    { ...componentPayload, message: '' },
    { ...componentPayload, message: 'x'.repeat(FEEDBACK_LIMITS.message + 1) },
    null,
  ]) {
    const res = fakeResponse();
    await handler({ body }, res);
    assert.equal(res.statusCode, 400);
  }
  assert.equal(calls.length, 0);
});

test('an email failure is reported honestly instead of claiming success', async () => {
  for (const status of ['failed', 'skipped']) {
    const res = fakeResponse();
    await feedbackHandler({ deliver: spy(status).deliver, ownerRecipient: () => 'owner@example.com' })({ body: componentPayload }, res);
    assert.equal(res.statusCode, 503);
    assert.match(res.body.error, /info@mspixelpulse\.com/);
  }
  const res = fakeResponse();
  await feedbackHandler({ deliver: async () => { throw new Error('boom'); }, ownerRecipient: () => 'o@example.com' })({ body: componentPayload }, res);
  assert.equal(res.statusCode, 503);
});

test('POST /api/feedback is mounted, CORS-enabled for the site and rate limited', async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const { port } = server.address();
  try {
    const preflight = await fetch(`http://127.0.0.1:${port}/api/feedback`, {
      method: 'OPTIONS',
      headers: { origin: 'https://mspixelpulse.com', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://mspixelpulse.com');
    const statuses = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await fetch(`http://127.0.0.1:${port}/api/feedback`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://mspixelpulse.com' },
        body: JSON.stringify({ ...componentPayload, _hp: 'bot' }),
      });
      statuses.push(res.status);
    }
    assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429]);
  } finally {
    server.closeAllConnections?.();
    await new Promise((done) => server.close(done));
  }
});
