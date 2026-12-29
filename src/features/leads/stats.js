// src/features/leads/stats.js
//
// Aggregate lead counts for the Admin portal and the daily health check.
// The response holds counts and fixed category labels only: no names, email
// addresses, messages, phone numbers or free text typed by visitors.
//
// Rules shared with the frontend growth report (src/lib/leadInsights.js):
// - leads whose name starts with "TEST LEAD" (any case) are left out;
// - the lead type and service area groupings follow the same patterns.

import Lead, { LEAD_STATUSES } from '../../models/Lead.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
export const RECENT_LEAD_DAYS = 7;
const TEST_LEAD_PREFIX = 'test lead';

function lower(value) {
  return String(value ?? '').trim().toLowerCase();
}

export function isTestLead(lead) {
  return lower(lead?.name).startsWith(TEST_LEAD_PREFIX);
}

function leadDate(lead) {
  const value = lead?.createdAt;
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// Lead types (same mapping as the frontend report).
const SOURCE_LEAD_TYPES = new Map([
  ['free-demo-request', 'free-demo'],
  ['free-website-demo', 'free-demo'],
  ['website-audit', 'website-audit'],
  ['pricing-plan-builder', 'quote'],
  ['contact-page', 'inquiry'],
  ['public-contact', 'inquiry'],
]);
const LEAD_TYPES = ['inquiry', 'quote', 'free-demo', 'website-audit'];

export function deriveLeadType(lead) {
  const bySource = SOURCE_LEAD_TYPES.get(lower(lead?.source));
  if (bySource && bySource !== 'inquiry') return bySource;
  const inquiry = lower(lead?.inquiryType);
  if (/\baudit\b/.test(inquiry)) return 'website-audit';
  if (/\bdemo\b/.test(inquiry)) return 'free-demo';
  if (/\b(quote|estimate|plan builder|pricing)\b/.test(inquiry)) return 'quote';
  return 'inquiry';
}

// Service areas (same order and patterns as the frontend report).
const SERVICE_AREAS = [
  'websites', 'design', 'seo', 'google-ads', 'social', 'video', 'bundles',
  'custom', 'edtech', 'maintenance', 'free-demo', 'free-audit', 'other',
];
const SERVICE_AREA_PATTERNS = [
  ['free-demo', /\bfree (website )?demo\b/],
  ['free-audit', /\b(free )?(website )?audit\b/],
  ['bundles', /\bbundles?\b|digital marketing package/],
  ['google-ads', /google ads|\bppc\b|pay[- ]per[- ]click|paid search|search ads/],
  ['video', /video production|promo(tional)? video|walkthrough video|voice-?over|motion graphics/],
  ['social', /social media|instagram|facebook|tiktok/],
  ['seo', /\bseo\b|search readiness/],
  ['edtech', /moodle|\blms\b|school|education|learning/],
  ['custom', /portal|automation|web app|application|custom development|custom system/],
  ['maintenance', /maintenance|support|accessib|aoda|wcag|care plan/],
  ['websites', /redesign|wordpress|e-?commerce|online store|one-page|business website|small[- ]business website/],
  ['design', /design|\bux\b|\bui\b|brand/],
  ['websites', /web|site|react|development|landing page/],
];

export function serviceAreaOf(lead) {
  const type = deriveLeadType(lead);
  if (type === 'free-demo') return 'free-demo';
  if (type === 'website-audit') return 'free-audit';
  const service = lower(lead?.service);
  if (!service) return 'other';
  const match = SERVICE_AREA_PATTERNS.find(([, pattern]) => pattern.test(service));
  return match ? match[0] : 'other';
}

/**
 * The stored form source as a safe category label. Sources are slugs written
 * by the site's forms; anything else (free text, addresses, numbers) is
 * reported as "other" so visitor-typed values never reach the response.
 */
export function sourceLabel(lead) {
  const value = lower(lead?.source) || 'public-contact';
  if (!/^[a-z][a-z0-9._-]{0,59}$/.test(value)) return 'other';
  if (/\d{5,}/.test(value)) return 'other';
  return value;
}

/** Milliseconds between two instants that fall on Monday to Friday (UTC). */
export function businessMsBetween(start, end) {
  let total = 0;
  let cursor = start.getTime();
  const stop = end.getTime();
  while (cursor < stop) {
    const day = new Date(cursor);
    const nextMidnight = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1);
    const sliceEnd = Math.min(nextMidnight, stop);
    const weekday = day.getUTCDay();
    if (weekday !== 0 && weekday !== 6) total += sliceEnd - cursor;
    if (total >= 10 * DAY_MS) break; // far past any threshold we report on
    cursor = sliceEnd;
  }
  return total;
}

/** An open lead nobody has moved past "new" for more than one business day. */
export function isUnrepliedOverOneBusinessDay(lead, now = new Date()) {
  if (lower(lead?.status || 'new') !== 'new') return false;
  const created = leadDate(lead);
  if (!created || created > now) return false;
  return businessMsBetween(created, now) > DAY_MS;
}

/** Unreplied and created in the last seven days: the ones worth a reminder email. */
export function isRecentlyUnreplied(lead, now = new Date()) {
  return isUnrepliedOverOneBusinessDay(lead, now)
    && now.getTime() - leadDate(lead).getTime() <= RECENT_LEAD_DAYS * DAY_MS;
}

function monthKey(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function tally(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  return counts;
}

function sortedCounts(counts, keyName) {
  return [...counts.entries()]
    .map(([key, count]) => ({ [keyName]: key, count }))
    .sort((a, b) => b.count - a.count || String(a[keyName]).localeCompare(String(b[keyName])));
}

export function buildLeadStats(leads = [], { now = new Date(), months = 12 } = {}) {
  const all = Array.isArray(leads) ? leads.filter(Boolean) : [];
  const counted = all.filter((lead) => !isTestLead(lead));
  const dated = counted.map(leadDate);

  const monthCounts = tally(dated.filter(Boolean).map(monthKey));
  const byMonth = [];
  for (let offset = months - 1; offset >= 0; offset -= 1) {
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    const key = monthKey(month);
    byMonth.push({ month: key, count: monthCounts.get(key) || 0 });
  }

  const statusCounts = tally(counted.map((lead) => lower(lead.status) || 'new'));
  const knownStatuses = LEAD_STATUSES.map((status) => ({ status, count: statusCounts.get(status) || 0 }));
  const otherStatuses = [...statusCounts.entries()]
    .filter(([status]) => !LEAD_STATUSES.includes(status))
    .reduce((sum, [, count]) => sum + count, 0);

  const typeCounts = tally(counted.map(deriveLeadType));
  const areaCounts = tally(counted.map(serviceAreaOf));
  const since24h = now.getTime() - DAY_MS;

  return {
    generatedAt: now.toISOString(),
    totals: {
      received: all.length,
      counted: counted.length,
      excludedTestLeads: all.length - counted.length,
      last24Hours: dated.filter((date) => date && date.getTime() >= since24h && date <= now).length,
      unrepliedOverOneBusinessDay: counted.filter((lead) => isUnrepliedOverOneBusinessDay(lead, now)).length,
      recentlyUnreplied: counted.filter((lead) => isRecentlyUnreplied(lead, now)).length,
      undated: dated.filter((date) => !date).length,
    },
    byMonth,
    bySource: sortedCounts(tally(counted.map(sourceLabel)), 'source'),
    byLeadType: LEAD_TYPES.map((type) => ({ type, count: typeCounts.get(type) || 0 })),
    byStatus: otherStatuses ? [...knownStatuses, { status: 'other', count: otherStatuses }] : knownStatuses,
    byServiceArea: SERVICE_AREAS.map((area) => ({ area, count: areaCounts.get(area) || 0 })),
    definitions: {
      excludedTestLeads: 'Leads whose name starts with "TEST LEAD" (any case) are not counted anywhere.',
      byMonth: 'Calendar months in UTC, oldest first.',
      last24Hours: 'Counted leads created in the 24 hours before generatedAt.',
      unrepliedOverOneBusinessDay: 'Counted leads still at status "new" after more than 24 weekday hours (Monday to Friday, UTC). Status is the only reply signal stored.',
      recentlyUnreplied: `The part of unrepliedOverOneBusinessDay created in the last ${RECENT_LEAD_DAYS} days.`,
      bySource: 'The form source each lead was saved with; unexpected values are grouped as "other".',
    },
  };
}

export const leadStatsInternals = {
  findLeads: () => Lead.find({}).select('name status source service inquiryType createdAt').lean(),
};

export async function loadLeadStats({ now = new Date() } = {}) {
  const leads = await leadStatsInternals.findLeads();
  return buildLeadStats(leads, { now });
}

/** GET /api/admin/leads/stats (admin only; mounted behind requireAuth + requireRole('admin')). */
export async function leadStatsHandler(_req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    return res.json(await loadLeadStats());
  } catch (error) {
    console.error('[lead-stats] failed:', error?.code || error?.name || 'FAILED');
    return res.status(503).json({ message: 'Lead statistics are temporarily unavailable.' });
  }
}
