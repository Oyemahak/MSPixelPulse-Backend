// src/features/siteAudit/audit.js
//
// Orchestrates one public website audit: one page fetch, then a small, capped set of follow-up requests
// (http->https probe, robots.txt, sitemap, favicon, a tiny internal-link sample). Everything is bounded by
// a per-request timeout, a total time budget and a request counter. Fetched HTML is analysed in memory and
// discarded; it is never returned to the caller and never logged.
//
// The flow follows the owner's Aurelion console audit engine
// (aurelion-workspace/apps/console/server/growth/audit.ts: auditPage), reduced and capped for anonymous use.
import { AuditInputError, normalizeAuditUrl } from './netGuard.js';
import { AUDIT_USER_AGENT, FetchError, safeFetch } from './safeFetch.js';
import { isPathAllowed, parseRobots } from './robots.js';
import { analyseHtml, inspectSitemap } from './html.js';
import { GROUPS, buildChecks, summarise } from './checks.js';
import { runPageSpeed } from './pagespeed.js';

export const AUDIT_LIMITS = Object.freeze({
  totalMs: 25_000, // whole audit; the hosting function limit is 60 s
  requestMs: 8_000, // each outbound request
  pageBytes: 1_500_000, // decoded HTML cap; the stream is aborted beyond it
  maxRedirects: 4,
  extraRequests: 12, // every request after the page fetch, redirect hops included
  linkSample: 6,
  robotsCandidates: 40, // internal links checked against robots.txt while filling the sample
  robotsMatchBudget: 3_000_000, // characters of robots.txt matching work for the sample (a few ms on a normal site)
  linkRequestMs: 5_000,
});

export const CANNOT_TELL = [
  'It reads one page, once, from our server. It is not a crawl of the whole site.',
  'It reads the HTML before JavaScript runs, so content added by scripts is not seen.',
  'It does not render the page on a phone or measure how fast it feels to real visitors.',
  'It is not a full accessibility review, a security test or a ranking prediction.',
  'It cannot see Search Console data, backlinks, competitors or how well the wording persuades customers.',
];

/** code: invalid_url | unreachable | timeout | too_many_redirects | insecure_redirect | not_html */
export class AuditError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AuditError';
    this.code = code;
  }
}

const SAFE_MESSAGES = {
  unreachable: 'We could not reach that website. Check the address and try again.',
  timeout: 'That website took too long to answer, so we stopped the audit. Please try again later.',
  too_many_redirects: 'That address redirects too many times for us to follow.',
  insecure_redirect: 'That address redirects from a secure https page to an insecure http page, so we stopped the audit.',
  not_html: 'That address did not return a web page. Enter the address of a page, not a file or an API.',
};

/** Maps a fetch failure to a safe visitor-facing error. Anything that is not a fetch failure is a bug and is returned unchanged. */
function auditErrorFrom(error) {
  if (!(error instanceof FetchError)) return error;
  if (error.reason === 'timeout' || error.reason === 'aborted') return new AuditError('timeout', SAFE_MESSAGES.timeout);
  if (error.reason === 'redirects') return new AuditError('too_many_redirects', SAFE_MESSAGES.too_many_redirects);
  if (error.reason === 'downgrade') return new AuditError('insecure_redirect', SAFE_MESSAGES.insecure_redirect);
  // DNS failures, refused connections, TLS errors and destinations blocked by the address policy (including
  // a redirect or a DNS answer that points at a private network) all get the same generic answer, so the
  // endpoint cannot be used to map what exists inside a private network.
  return new AuditError('unreachable', SAFE_MESSAGES.unreachable);
}

const HTML_TYPE = /^\s*(text\/html|application\/xhtml\+xml)\b/i;
const acceptHtml = { test: (contentType) => !contentType || HTML_TYPE.test(contentType) };

/** Printable, markup-free path for display in a finding. */
function displayPath(href) {
  try {
    const { pathname } = new URL(href);
    return pathname.replace(/[^\x21-\x7e]/g, '').replace(/[<>"'&`]/g, '').slice(0, 80) || '/';
  } catch {
    return '/';
  }
}

async function pool(items, size, worker) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await worker(items[index]);
    }
  }));
  return out;
}

/**
 * @param {string} input  what the visitor typed
 * @param {object} [options]
 * @param {object} [options.fetchOptions] test seams only: { resolve, isAllowedAddress, allowPort }
 * @param {object} [options.limits]       overrides for AUDIT_LIMITS
 * @param {object} [options.pagespeed]    { apiKey, fetchImpl }
 */
export async function runAudit(input, options = {}) {
  const limits = { ...AUDIT_LIMITS, ...(options.limits || {}) };
  const seams = options.fetchOptions || {};
  const policy = { allowPort: seams.allowPort, isAllowedAddress: seams.isAllowedAddress };

  let target;
  try {
    target = normalizeAuditUrl(input, policy);
  } catch (error) {
    if (error instanceof AuditInputError) throw new AuditError('invalid_url', error.message);
    throw error;
  }

  const startedAt = Date.now();
  const budget = new AbortController();
  const budgetTimer = setTimeout(() => budget.abort(), limits.totalMs);
  const base = { ...seams, signal: budget.signal, timeoutMs: limits.requestMs };

  try {
    // ---- 1. The page itself --------------------------------------------------------------------------
    const fetchPage = (url) => safeFetch(url, { ...base, maxBytes: limits.pageBytes, maxRedirects: limits.maxRedirects, acceptContentType: acceptHtml });
    let page;
    let httpsUnavailable = false;
    try {
      page = await fetchPage(target.url);
    } catch (error) {
      // A site with no working https still deserves a report (with HTTPS marked as failing).
      if (!(error instanceof FetchError) || error.reason !== 'network' || target.url.protocol !== 'https:') throw auditErrorFrom(error);
      const fallback = new URL(target.url.href);
      fallback.protocol = 'http:';
      try {
        page = await fetchPage(fallback);
      } catch (fallbackError) {
        throw auditErrorFrom(fallbackError);
      }
      // If http simply forwarded to the same broken https we would not be here; reaching this line means the
      // http version answered.
      httpsUnavailable = !page.finalUrl.startsWith('https:');
    }
    const finalUrl = new URL(page.finalUrl);
    const ok = page.status >= 200 && page.status < 300;
    const looksHtml = page.typeAccepted && (HTML_TYPE.test(page.headers['content-type'] || '') || /<html\b|<!doctype html|<head\b|<body\b/i.test(page.body.slice(0, 4096)));
    if (ok && !looksHtml) throw new AuditError('not_html', SAFE_MESSAGES.not_html);
    page.httpsUnavailable = httpsUnavailable;
    page.upgradedFromHttp = target.url.protocol === 'http:' && finalUrl.protocol === 'https:';

    const facts = looksHtml && ok ? analyseHtml(page.body, { finalUrl: page.finalUrl }) : null;
    page.body = ''; // analysed; nothing below needs the markup

    // ---- 2. Follow-up requests, capped ----------------------------------------------------------------
    const extra = { remaining: limits.extraRequests };
    const onRequest = () => {
      if (extra.remaining <= 0) throw new FetchError('Request budget used up.', 'budget');
      extra.remaining -= 1;
    };
    const follow = { ...base, onRequest, maxRedirects: 2 };

    const httpProbe = (async () => {
      if (finalUrl.protocol !== 'https:' || page.upgradedFromHttp) return null;
      const httpUrl = new URL(finalUrl.href);
      httpUrl.protocol = 'http:';
      try {
        const response = await safeFetch(httpUrl, { ...follow, followRedirects: false, maxBytes: 0 });
        let location = null;
        try { location = response.headers.location ? new URL(response.headers.location, httpUrl) : null; } catch { location = null; }
        if (response.status >= 300 && response.status < 400 && location?.protocol === 'https:') return { outcome: 'redirects' };
        if (response.status >= 200 && response.status < 300) return { outcome: 'serves_http' };
        return { outcome: 'other' };
      } catch (error) {
        return error instanceof FetchError && (error.reason === 'network' || error.reason === 'timeout') ? { outcome: 'unreachable' } : null;
      }
    })();

    const robotsTask = (async () => {
      try {
        const response = await safeFetch(`${finalUrl.origin}/robots.txt`, { ...follow, maxBytes: 256_000, accept: 'text/plain,*/*;q=0.5' });
        if (response.status >= 500) return { state: 'server_error', httpStatus: response.status, parsed: null };
        // Single-page apps often answer every unknown path with their HTML shell; that is not a robots.txt.
        if (response.status >= 400 || /html/i.test(response.headers['content-type'] || '') || /^\s*<(!doctype|html)/i.test(response.body.slice(0, 200))) {
          return { state: 'missing', httpStatus: response.status, parsed: null };
        }
        const parsed = parseRobots(response.body);
        const path = finalUrl.pathname + finalUrl.search;
        return {
          state: 'ok',
          httpStatus: response.status,
          parsed,
          // Judged for the audited page only: a blocked root does not mean every page is blocked, and rules for
          // Googlebot say nothing about other search engines (and the reverse).
          blocksGoogle: !isPathAllowed(parsed, path, 'Googlebot'),
          blocksOthers: !isPathAllowed(parsed, path, '*'),
          sitemaps: parsed.sitemaps.length,
        };
      } catch (error) {
        return { state: error instanceof FetchError && error.reason === 'budget' ? 'not_checked' : 'unreachable', parsed: null };
      }
    })();

    const faviconTask = (async () => {
      if (!facts || facts.favicon.declared) return null;
      try {
        const response = await safeFetch(`${finalUrl.origin}/favicon.ico`, { ...follow, maxBytes: 0, accept: 'image/*,*/*;q=0.5' });
        const type = response.headers['content-type'] || '';
        return { state: response.status >= 200 && response.status < 300 && !/html|json|text\/plain/i.test(type) ? 'found' : 'missing' };
      } catch {
        return { state: 'not_checked' };
      }
    })();

    const pagespeedTask = facts
      ? runPageSpeed(page.finalUrl, { ...(options.pagespeed || {}), signal: budget.signal, timeoutMs: Math.max(1_000, limits.totalMs - (Date.now() - startedAt) - 1_500) })
      : Promise.resolve({ state: 'not_configured' });

    const robots = await robotsTask;

    const sitemapTask = (async () => {
      if (robots.state === 'not_checked') return { state: 'not_checked' };
      // If robots.txt on this host just failed to answer, a second request to the same host would only spend the time budget.
      if (robots.state === 'unreachable') return { state: 'unreachable', declared: false };
      const declared = robots.parsed?.sitemaps[0] || null;
      let address = `${finalUrl.origin}/sitemap.xml`;
      if (declared) {
        let declaredUrl = null;
        try { declaredUrl = new URL(declared, finalUrl); } catch { declaredUrl = null; }
        const sameSite = declaredUrl && declaredUrl.hostname.replace(/^www\./, '') === finalUrl.hostname.replace(/^www\./, '');
        if (!declaredUrl) return { state: 'invalid', declared: true };
        if (!sameSite) return { state: 'external', declared: true };
        if (/\.gz$/i.test(declaredUrl.pathname)) return { state: 'compressed', declared: true };
        address = declaredUrl.href;
      }
      try {
        const response = await safeFetch(address, { ...follow, maxBytes: 512_000, accept: 'application/xml,text/xml;q=0.9,*/*;q=0.5' });
        if (response.status >= 400) return { state: 'missing', declared: Boolean(declared) };
        const inspected = inspectSitemap(response.body);
        if (inspected.kind === 'html' || inspected.kind === 'unknown') return { state: 'missing', declared: Boolean(declared) };
        return { state: inspected.entries ? 'found' : 'empty', declared: Boolean(declared), kind: inspected.kind, entries: inspected.entries, partial: response.truncated };
      } catch (error) {
        return { state: error instanceof FetchError && error.reason === 'budget' ? 'not_checked' : 'unreachable', declared: Boolean(declared) };
      }
    })();

    const linksTask = (async () => {
      if (!facts) return { state: 'not_checked' };
      if (!facts.links.internal.length) return { state: 'none' };
      // RFC 9309: a robots.txt that errors means "do not crawl"; an unreachable one is treated the same way here.
      if (robots.state === 'server_error' || robots.state === 'unreachable' || robots.state === 'not_checked') return { state: 'disallowed' };
      // Stop as soon as the sample is full and look at a bounded number of candidates, so robots.txt matching
      // (synchronous work the time budget cannot interrupt) stays small whatever the page and robots.txt hold.
      const allowed = [];
      const matchBudget = { remaining: limits.robotsMatchBudget };
      for (const href of facts.links.internal.slice(0, limits.robotsCandidates)) {
        if (allowed.length >= limits.linkSample || matchBudget.remaining < 0) break;
        const url = new URL(href);
        if (!robots.parsed || isPathAllowed(robots.parsed, url.pathname + url.search, AUDIT_USER_AGENT, matchBudget)) allowed.push(href);
      }
      if (!allowed.length) return { state: 'disallowed' };
      // Keep three requests in reserve for the sitemap, which runs alongside.
      const sampleSize = Math.max(0, Math.min(limits.linkSample, allowed.length, extra.remaining - 3));
      if (!sampleSize) return { state: 'not_checked' };
      const sample = allowed.slice(0, sampleSize);
      const linkOptions = { ...follow, followRedirects: false, maxBytes: 0, timeoutMs: limits.linkRequestMs };
      const outcomes = await pool(sample, 3, async (href) => {
        try {
          let response = await safeFetch(href, { ...linkOptions, method: 'HEAD' });
          // Some servers answer HEAD with an error although the page exists: confirm with a GET that reads no body.
          if (response.status >= 400 && ![401, 403, 407, 429].includes(response.status)) response = await safeFetch(href, { ...linkOptions, method: 'GET' });
          // 401/403/429 mean the site refused an automated check, not that the link is broken.
          if ([401, 403, 407, 429, 999].includes(response.status)) return { href, outcome: 'restricted' };
          return { href, outcome: response.status >= 400 ? 'broken' : 'ok', status: response.status };
        } catch (error) {
          if (error instanceof FetchError && error.reason === 'network') return { href, outcome: 'broken', status: null };
          return { href, outcome: 'unknown' };
        }
      });
      const judged = outcomes.filter((item) => item.outcome === 'ok' || item.outcome === 'broken');
      return {
        state: 'sampled',
        checked: judged.length,
        broken: judged.filter((item) => item.outcome === 'broken').slice(0, 5).map((item) => `${displayPath(item.href)} (${item.status ?? 'no answer'})`),
      };
    })();

    const [probe, favicon, sitemap, links, pagespeed] = await Promise.all([httpProbe, faviconTask, sitemapTask, linksTask, pagespeedTask]);

    const checks = buildChecks({ page, facts, extras: { httpProbe: probe, robots, sitemap, favicon, links, pagespeed } });
    const summary = summarise(checks);
    return {
      url: page.finalUrl.slice(0, 300),
      host: finalUrl.hostname,
      fetchedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      httpStatus: page.status,
      redirectCount: page.redirects.length,
      measuredFrom: 'Measured once from an MSPixelPulse server. Results can differ by location, device and time of day.',
      analysisPartial: Boolean(page.truncated || facts?.truncatedAnalysis),
      summary,
      groups: GROUPS,
      checks,
      cannotTell: CANNOT_TELL,
    };
  } catch (error) {
    throw auditErrorFrom(error);
  } finally {
    clearTimeout(budgetTimer);
    budget.abort(); // stop anything still in flight
  }
}
