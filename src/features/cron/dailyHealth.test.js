import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import app from '../../app.js';
import {
  API_HEALTH_URL,
  dailyHealthHandler,
  INDEXNOW_KEY,
  isAuthorizedCron,
  runDailyHealth,
  sitemapChildren,
  SITE_ORIGIN,
} from './dailyHealth.js';

const SECRET = 'unit-test-cron-secret-0123456789abcdef';
const now = new Date(Date.UTC(2026, 11, 15, 13));

const sitemapIndex = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>${SITE_ORIGIN}/sitemap-pages.xml</loc></sitemap>
  <sitemap><loc>${SITE_ORIGIN}/sitemap-blog.xml</loc></sitemap>
  <sitemap><loc>https://elsewhere.example/sitemap.xml</loc></sitemap>
</sitemapindex>`;
const urlset = '<?xml version="1.0"?><urlset><url><loc>https://mspixelpulse.com/</loc></url></urlset>';

function healthySite(overrides = {}) {
  const pages = {
    [`${SITE_ORIGIN}/`]: { type: 'text/html', body: '<!doctype html><html><body>ok</body></html>' },
    [`${SITE_ORIGIN}/sitemap.xml`]: { type: 'application/xml', body: sitemapIndex },
    [`${SITE_ORIGIN}/sitemap-pages.xml`]: { type: 'application/xml', body: urlset },
    [`${SITE_ORIGIN}/sitemap-blog.xml`]: { type: 'application/xml', body: urlset },
    [`${SITE_ORIGIN}/robots.txt`]: { type: 'text/plain', body: 'User-agent: *\nAllow: /\n' },
    [`${SITE_ORIGIN}/BingSiteAuth.xml`]: { type: 'application/xml', body: '<?xml version="1.0"?><users><user>ED6FAE04</user></users>' },
    [`${SITE_ORIGIN}/${INDEXNOW_KEY}.txt`]: { type: 'text/plain', body: INDEXNOW_KEY },
    [API_HEALTH_URL]: { type: 'application/json', body: JSON.stringify({ success: true }) },
    ...overrides,
  };
  const requested = [];
  const fetchImpl = async (url, options) => {
    requested.push({ url, method: options.method, redirect: options.redirect });
    const page = pages[url];
    if (page instanceof Error) throw page;
    if (!page) return { status: 404, headers: new Headers(), text: async () => '' };
    return { status: page.status || 200, headers: new Headers({ 'content-type': page.type }), text: async () => page.body };
  };
  return { fetchImpl, requested };
}

const quietLeads = async () => ({ totals: { last24Hours: 2, unrepliedOverOneBusinessDay: 0, recentlyUnreplied: 0 } });

function spyDeliver(status = 'sent') {
  const calls = [];
  return { calls, deliver: async (input) => { calls.push(input); return { status }; } };
}

test('the cron secret is required and compared exactly', () => {
  assert.equal(isAuthorizedCron({ headers: { authorization: `Bearer ${SECRET}` } }, SECRET), true);
  assert.equal(isAuthorizedCron({ headers: { authorization: `Bearer ${SECRET}x` } }, SECRET), false);
  assert.equal(isAuthorizedCron({ headers: { authorization: SECRET } }, SECRET), false);
  assert.equal(isAuthorizedCron({ headers: {} }, SECRET), false);
  assert.equal(isAuthorizedCron({ headers: { authorization: 'Bearer ' } }, ''), false, 'unset secret rejects everything');
  assert.equal(isAuthorizedCron({ headers: { authorization: 'Bearer short' } }, 'short'), false, 'too-short secrets are refused');
});

test('child sitemaps come from the index and stay on the site origin', () => {
  assert.deepEqual(sitemapChildren(sitemapIndex), [`${SITE_ORIGIN}/sitemap-pages.xml`, `${SITE_ORIGIN}/sitemap-blog.xml`]);
  assert.deepEqual(sitemapChildren(urlset), []);
});

test('a healthy day only logs: every check passes and no email is sent', async () => {
  const { fetchImpl, requested } = healthySite();
  const { calls, deliver } = spyDeliver();
  const result = await runDailyHealth({ fetchImpl, loadStats: quietLeads, deliver, ownerRecipient: () => 'owner@example.com', now });
  assert.equal(result.ok, true);
  assert.equal(result.checks.length, 8);
  assert.ok(result.checks.every((check) => check.ok && check.status === 200));
  assert.equal(result.email.status, 'not-needed');
  assert.equal(calls.length, 0);
  assert.ok(requested.every((r) => r.method === 'GET' && r.redirect === 'manual'));
  assert.ok(!requested.some((r) => r.url.includes('elsewhere.example')));
  assert.deepEqual(result.leads, { last24Hours: 2, unrepliedOverOneBusinessDay: 0, recentlyUnreplied: 0 });
  assert.ok(!JSON.stringify(result).includes('<html'), 'bodies are not returned');
});

test('a failing check emails the owner once, dated, with counts only', async () => {
  const { fetchImpl } = healthySite({
    [`${SITE_ORIGIN}/sitemap-blog.xml`]: { status: 500, type: 'text/html', body: 'oops' },
    [`${SITE_ORIGIN}/${INDEXNOW_KEY}.txt`]: { type: 'text/plain', body: 'wrong' },
    [API_HEALTH_URL]: new Error('network'),
  });
  const { calls, deliver } = spyDeliver();
  const result = await runDailyHealth({ fetchImpl, loadStats: quietLeads, deliver, ownerRecipient: () => 'owner@example.com', now });
  assert.equal(result.ok, false);
  assert.deepEqual(result.checks.filter((c) => !c.ok).map((c) => c.name).sort(), ['API health', 'IndexNow key file', 'Sitemap /sitemap-blog.xml']);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].recipients, ['owner@example.com']);
  assert.equal(calls[0].dedupeKey, 'daily-health:2026-12-15');
  assert.match(calls[0].message.subject, /^\[MSP:HEALTH\] 2026-12-15 - 3 checks failed$/);
  assert.equal(result.email.status, 'sent');
});

test('recent unreplied leads alone trigger the owner email; lead details never appear', async () => {
  const { fetchImpl } = healthySite();
  const { calls, deliver } = spyDeliver();
  const loadStats = async () => ({ totals: { last24Hours: 1, unrepliedOverOneBusinessDay: 5, recentlyUnreplied: 2 } });
  const result = await runDailyHealth({ fetchImpl, loadStats, deliver, ownerRecipient: () => 'owner@example.com', now });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].message.subject, /2 unreplied leads/);
  assert.match(calls[0].message.text, /Still "new" after 1 business day: 5/);
});

test('an old backlog of open leads never sends an email on its own', async () => {
  const { fetchImpl } = healthySite();
  const { calls, deliver } = spyDeliver();
  const loadStats = async () => ({ totals: { last24Hours: 0, unrepliedOverOneBusinessDay: 36, recentlyUnreplied: 0 } });
  const result = await runDailyHealth({ fetchImpl, loadStats, deliver, ownerRecipient: () => 'owner@example.com', now });
  assert.equal(calls.length, 0);
  assert.equal(result.email.status, 'not-needed');
  assert.equal(result.leads.unrepliedOverOneBusinessDay, 36);
});

test('an unreadable Leads sheet is reported, and dry runs never send', async () => {
  const { fetchImpl } = healthySite();
  const { calls, deliver } = spyDeliver();
  const loadStats = async () => { throw new Error('quota'); };
  const dry = await runDailyHealth({ fetchImpl, loadStats, deliver, ownerRecipient: () => 'owner@example.com', now, dryRun: true });
  assert.equal(dry.ok, false);
  assert.equal(dry.leadError, 'Could not read the Leads sheet');
  assert.equal(dry.email.status, 'dry-run');
  assert.equal(calls.length, 0);
});

function fakeResponse() {
  return {
    statusCode: 200, body: null, headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

test('handler: 401 without the secret, one run per UTC day, failed email retried, no overlap', async () => {
  const { fetchImpl } = healthySite({ [API_HEALTH_URL]: { status: 503, type: 'application/json', body: '{}' } });
  let deliveries = 0;
  let deliveryStatus = 'failed';
  let clockNow = now;
  let release;
  let gate = null;
  const handler = dailyHealthHandler({
    secret: () => SECRET,
    clock: () => clockNow,
    fetchImpl: async (...args) => { if (gate) await gate; return fetchImpl(...args); },
    loadStats: quietLeads,
    ownerRecipient: () => 'owner@example.com',
    deliver: async () => { deliveries += 1; return { status: deliveryStatus }; },
  });
  const authed = { headers: { authorization: `Bearer ${SECRET}` }, query: {} };

  const denied = fakeResponse();
  await handler({ headers: {}, query: {} }, denied);
  assert.equal(denied.statusCode, 401);
  assert.equal(denied.headers['cache-control'], 'no-store');
  assert.equal(deliveries, 0);

  const first = fakeResponse();
  await handler(authed, first);
  assert.equal(first.body.email.status, 'failed');
  deliveryStatus = 'sent';
  const retry = fakeResponse();
  await handler(authed, retry);
  assert.equal(retry.body.email.status, 'sent', 'a failed email is retried the same day');
  const again = fakeResponse();
  await handler(authed, again);
  assert.equal(again.body.alreadyRan, true);
  assert.equal(deliveries, 2);

  clockNow = new Date(Date.UTC(2026, 11, 16, 13));
  gate = new Promise((done) => { release = done; });
  const slow = fakeResponse();
  const pending = handler(authed, slow);
  const overlap = fakeResponse();
  await handler(authed, overlap);
  assert.equal(overlap.statusCode, 409);
  release();
  await pending;
  assert.equal(slow.body.date, '2026-12-16');
});

test('route is mounted and rejects requests without the cron secret', async () => {
  const previous = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;
  const server = app.listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const { port } = server.address();
  try {
    for (const headers of [{}, { authorization: 'Bearer anything-at-all-here' }]) {
      const res = await fetch(`http://127.0.0.1:${port}/api/cron/daily-health`, { headers });
      assert.equal(res.status, 401);
    }
  } finally {
    if (previous !== undefined) process.env.CRON_SECRET = previous;
    server.closeAllConnections?.();
    await new Promise((done) => server.close(done));
  }
});

test('vercel.json keeps its config and schedules the daily check at 13:00 UTC', () => {
  const config = JSON.parse(readFileSync(new URL('../../../vercel.json', import.meta.url), 'utf8'));
  assert.equal(config.functions['api/index.js'].maxDuration, 60);
  assert.deepEqual(config.rewrites, [{ source: '/(.*)', destination: '/api/index.js' }]);
  assert.deepEqual(config.crons, [{ path: '/api/cron/daily-health', schedule: '0 13 * * *' }]);
});
