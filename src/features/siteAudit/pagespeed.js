// src/features/siteAudit/pagespeed.js
//
// Optional Google PageSpeed Insights (v5) lab result. Runs only when PAGESPEED_API_KEY is configured; without
// a key, or when Google does not answer in time, the audit reports "not measured". Scores are never estimated.
//
// Ported from the owner's Aurelion console audit engine
// (aurelion-workspace/apps/console/server/growth/pagespeed.ts: parsePageSpeed / runPageSpeed), lab data only.
const ENDPOINT = 'https://pagespeedonline.googleapis.com/pagespeedonline/v5/runPagespeed';

export function parsePageSpeedLab(json) {
  const lighthouse = json?.lighthouseResult;
  if (!lighthouse || lighthouse.runtimeError) return null;
  const audits = lighthouse.audits || {};
  const numeric = (id) => {
    const value = audits[id]?.numericValue;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  };
  const score = lighthouse.categories?.performance?.score;
  return {
    // The familiar 0-100 scale shown in PageSpeed Insights.
    performanceScore: typeof score === 'number' && score >= 0 && score <= 1 ? Math.round(score * 100) : null,
    lcpMs: numeric('largest-contentful-paint'),
    cls: numeric('cumulative-layout-shift'),
    tbtMs: numeric('total-blocking-time'),
  };
}

/**
 * @returns {Promise<{state:'not_configured'}|{state:'unavailable'}|{state:'measured', lab: object}>}
 */
export async function runPageSpeed(pageUrl, { apiKey = process.env.PAGESPEED_API_KEY, fetchImpl = fetch, timeoutMs = 20_000, signal } = {}) {
  if (!apiKey) return { state: 'not_configured' };
  try {
    const request = new URL(ENDPOINT);
    request.searchParams.set('url', pageUrl);
    request.searchParams.set('strategy', 'MOBILE');
    request.searchParams.set('category', 'PERFORMANCE');
    request.searchParams.set('key', apiKey);
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetchImpl(request.href, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    if (!response.ok) return { state: 'unavailable' };
    const lab = parsePageSpeedLab(await response.json());
    return lab ? { state: 'measured', lab } : { state: 'unavailable' };
  } catch {
    return { state: 'unavailable' };
  }
}
