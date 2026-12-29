// src/features/cron/dailyHealth.js
//
// GET /api/cron/daily-health — owner-only daily check, run by Vercel Cron
// (vercel.json "crons", 13:00 UTC). Vercel sends "Authorization: Bearer
// <CRON_SECRET>" when the CRON_SECRET env var exists; any other request gets
// 401, and so does every request while CRON_SECRET is unset.
//
// What it checks (GET only, short timeouts, no redirects followed):
// - https://mspixelpulse.com/ (HTML), /robots.txt, /BingSiteAuth.xml and the
//   IndexNow key file;
// - /sitemap.xml and every child sitemap it lists (200 + XML);
// - https://api.mspixelpulse.com/health (JSON, success: true);
// - lead counts from the same aggregate function as /api/admin/leads/stats:
//   new leads in the last 24 h, leads still "new" after one business day, and
//   how many of those arrived in the last seven days.
//
// It emails the OWNER (the existing operational notification address) only
// when a check fails or a lead from the last seven days is unreplied; otherwise
// it only logs. Older open leads never cause an email on their own: they stay in
// the admin portal and in the counts, so a backlog cannot send a daily reminder.
// It never emails leads and the email holds counts only.
//
// Idempotency: one email per UTC day. The in-memory guard skips a second run
// on the same warm instance, and the NotificationLog dedupe key
// "daily-health:<date>" stops a second email once one was sent. Both are best
// effort: a run on a fresh instance while the Sheets row cache is stale could,
// rarely, send a duplicate. The date is in the subject so a duplicate is
// obvious. An in-flight guard rejects overlapping runs on one instance (409).
//
// `?dryRun=1` (still requires the secret) runs every check and returns the
// result without sending any email or marking the day as done.

import crypto from 'crypto';
import { deliverNotification } from '../../lib/notificationService.js';
import { brandedEmail } from '../../lib/mailer.js';
import { portalEventInternals } from '../../lib/portalEvents.js';
import { loadLeadStats } from '../leads/stats.js';

export const SITE_ORIGIN = 'https://mspixelpulse.com';
export const API_HEALTH_URL = 'https://api.mspixelpulse.com/health';
// Public IndexNow key file in the frontend's public/ folder (public by design).
export const INDEXNOW_KEY = '284323efb94bc7d0fe3fb7d48b1250c0';

const CHECK_TIMEOUT_MS = 8000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_CHILD_SITEMAPS = 20;

export function utcDay(date) {
  return date.toISOString().slice(0, 10);
}

function digest(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

/** Constant-time check of "Authorization: Bearer <CRON_SECRET>". */
export function isAuthorizedCron(req, secret = process.env.CRON_SECRET) {
  const expected = String(secret || '').trim();
  if (expected.length < 16) return false;
  const header = String(req.headers?.authorization || '');
  return crypto.timingSafeEqual(digest(header), digest(`Bearer ${expected}`));
}

async function readLimited(response) {
  const text = await response.text();
  return text.length > MAX_BODY_BYTES ? text.slice(0, MAX_BODY_BYTES) : text;
}

async function fetchCheck(fetchImpl, { name, url, validate }) {
  const started = Date.now();
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': 'MSPixelPulse-DailyHealth/1.0', Accept: '*/*' },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    const contentType = String(response.headers?.get?.('content-type') || '');
    const body = response.status === 200 ? await readLimited(response) : '';
    const problem = response.status !== 200
      ? `HTTP ${response.status}`
      : validate ? validate({ body, contentType }) : null;
    return { name, url, ok: !problem, status: response.status, detail: problem || 'OK', ms: Date.now() - started, body };
  } catch (error) {
    const detail = error?.name === 'TimeoutError' ? `Timed out after ${CHECK_TIMEOUT_MS / 1000}s` : 'Request failed';
    return { name, url, ok: false, status: 0, detail, ms: Date.now() - started, body: '' };
  }
}

const looksXml = ({ body, contentType }) => /xml/i.test(contentType) || /^\s*<\?xml/i.test(body);

export function sitemapChildren(xml) {
  if (!/<sitemapindex[\s>]/i.test(xml)) return [];
  const urls = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((match) => match[1]);
  return [...new Set(urls)]
    .filter((url) => {
      try {
        return new URL(url).origin === SITE_ORIGIN;
      } catch {
        return false;
      }
    })
    .slice(0, MAX_CHILD_SITEMAPS);
}

export async function runSiteChecks(fetchImpl = fetch) {
  const base = await Promise.all([
    fetchCheck(fetchImpl, {
      name: 'Home page',
      url: `${SITE_ORIGIN}/`,
      validate: ({ body, contentType }) => (/html/i.test(contentType) && /<html/i.test(body) ? null : 'Not an HTML page'),
    }),
    fetchCheck(fetchImpl, {
      name: 'Sitemap index',
      url: `${SITE_ORIGIN}/sitemap.xml`,
      validate: (input) => (looksXml(input) && /<(sitemapindex|urlset)[\s>]/i.test(input.body) ? null : 'Not a sitemap XML document'),
    }),
    fetchCheck(fetchImpl, {
      name: 'robots.txt',
      url: `${SITE_ORIGIN}/robots.txt`,
      validate: ({ body }) => (/user-agent:/i.test(body) ? null : 'No User-agent lines'),
    }),
    fetchCheck(fetchImpl, {
      name: 'Bing site verification',
      url: `${SITE_ORIGIN}/BingSiteAuth.xml`,
      validate: ({ body }) => (/<user>\s*[A-F0-9]+\s*<\/user>/i.test(body) ? null : 'Verification code missing'),
    }),
    fetchCheck(fetchImpl, {
      name: 'IndexNow key file',
      url: `${SITE_ORIGIN}/${INDEXNOW_KEY}.txt`,
      validate: ({ body }) => (body.trim() === INDEXNOW_KEY ? null : 'Key file content does not match'),
    }),
    fetchCheck(fetchImpl, {
      name: 'API health',
      url: API_HEALTH_URL,
      validate: ({ body }) => {
        try {
          return JSON.parse(body)?.success === true ? null : 'success is not true';
        } catch {
          return 'Not JSON';
        }
      },
    }),
  ]);

  const index = base.find((check) => check.name === 'Sitemap index');
  const children = index?.ok ? sitemapChildren(index.body) : [];
  const childChecks = await Promise.all(children.map((url) => fetchCheck(fetchImpl, {
    name: `Sitemap ${new URL(url).pathname}`,
    url,
    validate: (input) => (looksXml(input) && /<urlset[\s>]/i.test(input.body) && /<loc>/i.test(input.body) ? null : 'Not a sitemap with URLs'),
  })));

  return [...base, ...childChecks].map(({ body, ...check }) => check);
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export function dailyHealthEmail({ date, failures, leads, leadError }) {
  const parts = [];
  if (failures.length) parts.push(`${plural(failures.length, 'check')} failed`);
  if (leadError) parts.push('lead counts unavailable');
  if (leads?.recentlyUnreplied) parts.push(plural(leads.recentlyUnreplied, 'unreplied lead'));
  const rows = [
    ...failures.map((check) => ({ label: check.name, value: `${check.detail} (${check.url})` })),
    leads ? { label: 'New leads, last 24 hours', value: String(leads.last24Hours) } : null,
    leads ? { label: 'Unreplied, from the last 7 days', value: String(leads.recentlyUnreplied) } : null,
    leads ? { label: 'Still "new" after 1 business day', value: String(leads.unrepliedOverOneBusinessDay) } : null,
    leadError ? { label: 'Lead counts', value: leadError } : null,
  ].filter(Boolean);
  return {
    subject: `[MSP:HEALTH] ${date} - ${parts.join(', ') || 'attention needed'}`,
    headers: { 'X-MSPixelPulse-Category': 'operations' },
    ...brandedEmail({
      eyebrow: `Daily health check · ${date}`,
      heading: parts.join(', ') || 'Attention needed',
      intro: 'The daily automated check found something to look at. Counts only; open the admin portal for details.',
      rows,
      button: { label: 'Open leads', url: `${SITE_ORIGIN}/admin/leads` },
    }),
  };
}

export async function runDailyHealth({
  fetchImpl = fetch,
  loadStats = loadLeadStats,
  deliver = deliverNotification,
  ownerRecipient = () => portalEventInternals.operationalRecipient(),
  now = new Date(),
  dryRun = false,
} = {}) {
  const date = utcDay(now);
  const [checks, leadResult] = await Promise.all([
    runSiteChecks(fetchImpl),
    Promise.resolve()
      .then(() => loadStats({ now }))
      .then((stats) => ({ leads: { last24Hours: stats.totals.last24Hours, unrepliedOverOneBusinessDay: stats.totals.unrepliedOverOneBusinessDay, recentlyUnreplied: stats.totals.recentlyUnreplied } }))
      .catch(() => ({ leadError: 'Could not read the Leads sheet' })),
  ]);
  const failures = checks.filter((check) => !check.ok);
  const { leads = null, leadError = null } = leadResult;
  const needsEmail = failures.length > 0 || Boolean(leadError) || (leads?.recentlyUnreplied || 0) > 0;

  let email = { status: needsEmail ? 'not-sent' : 'not-needed' };
  if (needsEmail && dryRun) email = { status: 'dry-run' };
  if (needsEmail && !dryRun) {
    const log = await deliver({
      type: 'daily_health',
      relatedEntityType: 'DailyHealth',
      relatedEntityId: null,
      recipients: [ownerRecipient()],
      message: dailyHealthEmail({ date, failures, leads, leadError }),
      dedupeKey: `daily-health:${date}`,
      metadata: { date, failed: failures.map((check) => check.name), unreplied: leads?.unrepliedOverOneBusinessDay ?? null },
    }).catch(() => ({ status: 'failed' }));
    email = { status: log?.status || 'failed' };
  }

  return { ok: failures.length === 0 && !leadError, date, dryRun, checks, leads, leadError, email };
}

export function dailyHealthHandler(options = {}) {
  const { clock = () => new Date(), secret = () => process.env.CRON_SECRET, ...runOptions } = options;
  const state = { inFlight: false, completedDay: null };

  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isAuthorizedCron(req, secret())) return res.status(401).json({ ok: false, error: 'Unauthorized' });

    const dryRun = req.query?.dryRun === '1';
    const now = clock();
    const date = utcDay(now);
    if (!dryRun && state.completedDay === date) {
      return res.json({ ok: true, date, alreadyRan: true });
    }
    if (state.inFlight) return res.status(409).json({ ok: false, error: 'A health check is already running.' });

    state.inFlight = true;
    try {
      const result = await runDailyHealth({ ...runOptions, now, dryRun });
      // A failed email is retried by the next call on the same day.
      if (!dryRun && ['not-needed', 'sent'].includes(result.email.status)) state.completedDay = date;
      console.log(`[daily-health] ${date} ok=${result.ok} failed=${result.checks.filter((c) => !c.ok).length} unreplied=${result.leads?.unrepliedOverOneBusinessDay ?? 'n/a'} email=${result.email.status}`);
      return res.json(result);
    } catch (error) {
      console.error('[daily-health] run failed:', error?.code || error?.name || 'FAILED');
      return res.status(500).json({ ok: false, error: 'Health check failed to run.' });
    } finally {
      state.inFlight = false;
    }
  };
}
