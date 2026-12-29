import test from 'node:test';
import assert from 'node:assert/strict';
import app from '../../app.js';
import {
  buildLeadStats,
  businessMsBetween,
  isRecentlyUnreplied,
  isUnrepliedOverOneBusinessDay,
  leadStatsHandler,
  leadStatsInternals,
  sourceLabel,
} from './stats.js';

const HOUR = 60 * 60 * 1000;
// Tuesday 15 Dec 2026, 13:00 UTC (the daily health-check time).
const now = new Date(Date.UTC(2026, 11, 15, 13));
const at = (hoursAgo) => new Date(now.getTime() - hoursAgo * HOUR).toISOString();

const leads = [
  { name: 'Ana Visitor', email: 'ana@example.com', phone: '4165550000', message: 'private text', status: 'new', source: 'public-contact', service: 'SEO', createdAt: at(2) },
  { name: 'TEST LEAD - form check', email: 'qa@example.com', status: 'new', source: 'public-contact', createdAt: at(1) },
  { name: 'test lead lower', status: 'new', source: 'free-website-demo', createdAt: at(100) },
  { name: 'Bo Owner', email: 'bo@example.com', status: 'new', source: 'free-website-demo', service: 'Free website demo', createdAt: at(30) },
  { name: 'Cy Client', status: 'qualified', source: 'pricing-plan-builder', service: 'WordPress redesign', createdAt: at(24 * 40) },
  { name: 'Di Spam', status: 'spam', source: 'contact me at di@example.com', createdAt: at(24 * 400) },
  { name: 'Ed Legacy', status: 'weird-old-status', source: 'website-audit', createdAt: 'not a date' },
];

test('stats are aggregate counts only and exclude TEST LEAD entries', () => {
  const stats = buildLeadStats(leads, { now });
  assert.equal(stats.totals.received, 7);
  assert.equal(stats.totals.excludedTestLeads, 2);
  assert.equal(stats.totals.counted, 5);
  assert.equal(stats.totals.last24Hours, 1);
  assert.equal(stats.totals.undated, 1);
  // Bo: Monday 07:00 -> Tuesday 13:00 is 30 weekday hours, still "new".
  assert.equal(stats.totals.unrepliedOverOneBusinessDay, 1);
  assert.equal(stats.totals.recentlyUnreplied, 1);

  assert.equal(stats.byMonth.length, 12);
  assert.equal(stats.byMonth.at(-1).month, '2026-12');
  assert.equal(stats.byMonth[0].month, '2026-01');
  assert.equal(stats.byMonth.at(-1).count, 2);
  assert.equal(stats.byMonth.find((m) => m.month === '2026-11').count, 1);

  assert.deepEqual(stats.bySource.find((s) => s.source === 'other'), { source: 'other', count: 1 });
  assert.equal(stats.byLeadType.find((t) => t.type === 'free-demo').count, 1);
  assert.equal(stats.byLeadType.find((t) => t.type === 'quote').count, 1);
  assert.equal(stats.byLeadType.find((t) => t.type === 'website-audit').count, 1);
  assert.equal(stats.byStatus.find((s) => s.status === 'new').count, 2);
  assert.equal(stats.byStatus.find((s) => s.status === 'other').count, 1);
  assert.equal(stats.byServiceArea.find((a) => a.area === 'seo').count, 1);
  assert.equal(stats.byServiceArea.find((a) => a.area === 'websites').count, 1);
  assert.equal(stats.byServiceArea.find((a) => a.area === 'free-demo').count, 1);

  const serialized = JSON.stringify(stats);
  for (const secret of ['Ana', 'ana@example.com', '4165550000', 'private text', 'di@example.com', 'Bo Owner', 'SEO"', 'WordPress']) {
    assert.ok(!serialized.includes(secret), `response must not contain ${secret}`);
  }
});

test('a lead stops counting as recently unreplied after seven days', () => {
  const lead = (hoursAgo) => ({ name: 'Bo Owner', status: 'new', createdAt: at(hoursAgo) });
  assert.equal(isRecentlyUnreplied(lead(24 * 6), now), true);
  assert.equal(isRecentlyUnreplied(lead(24 * 8), now), false);
  assert.equal(isUnrepliedOverOneBusinessDay(lead(24 * 8), now), true);
  assert.equal(isRecentlyUnreplied({ status: 'new', createdAt: 'not a date' }, now), false);
});

test('business-day arithmetic skips weekends', () => {
  const fri18 = new Date(Date.UTC(2026, 11, 11, 18));
  const mon18 = new Date(Date.UTC(2026, 11, 14, 18));
  assert.equal(businessMsBetween(fri18, mon18), 24 * HOUR);
  const sat = new Date(Date.UTC(2026, 11, 12, 9));
  const sun = new Date(Date.UTC(2026, 11, 13, 22));
  assert.equal(businessMsBetween(sat, sun), 0);
  // Friday afternoon lead, checked Monday morning: under one business day.
  assert.equal(isUnrepliedOverOneBusinessDay({ status: 'new', createdAt: fri18 }, new Date(Date.UTC(2026, 11, 14, 13))), false);
  assert.equal(isUnrepliedOverOneBusinessDay({ status: 'new', createdAt: fri18 }, new Date(Date.UTC(2026, 11, 15, 13))), true);
  assert.equal(isUnrepliedOverOneBusinessDay({ status: 'contacted', createdAt: fri18 }, new Date(Date.UTC(2026, 11, 18))), false);
});

test('source labels never echo free text', () => {
  assert.equal(sourceLabel({ source: 'free-website-demo' }), 'free-website-demo');
  assert.equal(sourceLabel({ source: '' }), 'public-contact');
  assert.equal(sourceLabel({ source: 'Call 4165550000' }), 'other');
  assert.equal(sourceLabel({ source: 'promo-4165550000' }), 'other');
  assert.equal(sourceLabel({ source: 'me@example.com' }), 'other');
});

test('handler answers no-store JSON and 503 when the sheet cannot be read', async () => {
  const previous = { ...leadStatsInternals };
  const res = () => ({ headers: {}, statusCode: 200, body: null, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
  try {
    leadStatsInternals.findLeads = async () => leads;
    const ok = res();
    await leadStatsHandler({}, ok);
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.headers['Cache-Control'], 'no-store');
    assert.equal(ok.body.totals.received, 7);
    leadStatsInternals.findLeads = async () => { throw new Error('quota'); };
    const failed = res();
    await leadStatsHandler({}, failed);
    assert.equal(failed.statusCode, 503);
  } finally {
    Object.assign(leadStatsInternals, previous);
  }
});

test('GET /api/admin/leads/stats requires an admin session', async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/admin/leads/stats`);
    assert.equal(res.status, 401);
  } finally {
    server.closeAllConnections?.();
    await new Promise((done) => server.close(done));
  }
});
