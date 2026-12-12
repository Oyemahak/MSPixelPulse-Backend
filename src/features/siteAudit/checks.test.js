import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CATALOGUE, GROUPS, STATUSES, buildChecks, summarise } from './checks.js';
import { analyseHtml } from './html.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const page = (overrides = {}) => ({
  status: 200, finalUrl: 'https://bakery.example.org/', bytes: 48_000, wireBytes: 12_000, truncated: false, headersMs: 240, redirects: [],
  headers: { 'content-type': 'text/html', 'content-encoding': 'br', 'strict-transport-security': 'max-age=31536000', 'x-content-type-options': 'nosniff', 'x-frame-options': 'SAMEORIGIN' },
  ...overrides,
});
const goodExtras = {
  httpProbe: { outcome: 'redirects' },
  robots: { state: 'ok', blocksGoogle: false, blocksOthers: false, sitemaps: 1 },
  sitemap: { state: 'found', declared: true, kind: 'urlset', entries: 12, partial: false },
  favicon: null,
  links: { state: 'sampled', checked: 4, broken: [] },
  pagespeed: { state: 'not_configured' },
};
const byId = (checks) => Object.fromEntries(checks.map((check) => [check.id, check]));

test('every check has the full shape and belongs to a known group', () => {
  const checks = buildChecks({ page: page(), facts: analyseHtml(fixture('good.html'), { finalUrl: 'https://bakery.example.org/' }), extras: goodExtras });
  assert.equal(checks.length, Object.keys(CATALOGUE).length);
  const groupIds = GROUPS.map((group) => group.id);
  for (const check of checks) {
    assert.deepEqual(Object.keys(check), ['id', 'group', 'label', 'status', 'finding', 'why', 'fix']);
    assert.ok(groupIds.includes(check.group), check.id);
    assert.ok(STATUSES.includes(check.status), check.id);
    assert.ok(check.finding.length > 10 && check.why.length > 20, check.id);
    assert.ok(check.id === 'platform' || check.fix.length > 20, check.id);
  }
  assert.deepEqual(GROUPS.map((group) => group.label), ['Found by search engines', 'Mobile & accessibility basics', 'Security', 'Content & sharing', 'Speed signals']);
});

test('a healthy page passes without invented problems', () => {
  const checks = byId(buildChecks({ page: page(), facts: analyseHtml(fixture('good.html'), { finalUrl: 'https://bakery.example.org/' }), extras: goodExtras }));
  const notPassing = Object.values(checks).filter((check) => check.status !== 'pass').map((check) => `${check.id}:${check.status}`);
  assert.deepEqual(notPassing, ['platform:info', 'pagespeed:not_measured']);
  assert.match(checks.platform.finding, /WordPress/);
  assert.match(checks.structured_data.finding, /Bakery/);
  assert.match(checks.response_time.finding, /from our server/);
  assert.match(checks.viewport.finding, /markup check, not a test on a real phone/);
  assert.match(checks.compression.finding, /Brotli/);
  const summary = summarise(Object.values(checks));
  assert.equal(summary.headline, `${summary.passed} of ${summary.measured} checks passed`);
  assert.equal(summary.measured, summary.passed);
  assert.deepEqual(summary.topFixes, []);
});

test('the problem page reports each issue at an honest severity', () => {
  const facts = analyseHtml(fixture('problems.html'), { finalUrl: 'https://problems.example.org/problems' });
  const checks = byId(buildChecks({
    page: page({ finalUrl: 'https://problems.example.org/problems', headers: { 'content-type': 'text/html' }, bytes: 620_000, wireBytes: 620_000, headersMs: 2300 }),
    facts,
    extras: {
      httpProbe: { outcome: 'serves_http' },
      robots: { state: 'missing' },
      sitemap: { state: 'missing', declared: false },
      favicon: { state: 'missing' },
      links: { state: 'sampled', checked: 5, broken: ['/icon (404)'] },
      pagespeed: { state: 'measured', lab: { performanceScore: 41, lcpMs: 6200, cls: 0.31, tbtMs: 900 } },
    },
  }));
  const status = Object.fromEntries(Object.entries(checks).map(([id, check]) => [id, check.status]));
  assert.deepEqual(status, {
    status_code: 'pass', indexability: 'fail', robots_txt: 'info', sitemap: 'warn', title: 'warn', meta_description: 'warn', h1: 'warn', canonical: 'warn',
    structured_data: 'warn', server_content: 'warn', broken_links: 'fail', viewport: 'warn', lang: 'warn', heading_order: 'warn', image_alt: 'fail',
    form_labels: 'warn', link_text: 'warn', https: 'warn', mixed_content: 'fail', hsts: 'info', content_type_options: 'info', frame_protection: 'info',
    social_cards: 'warn', favicon: 'warn', platform: 'info', response_time: 'warn', html_size: 'warn', compression: 'warn', pagespeed: 'fail',
  });
  assert.match(checks.indexability.finding, /deliberate/);
  assert.match(checks.broken_links.finding, /\/icon \(404\)/);
  assert.match(checks.pagespeed.finding, /41 out of 100/);
  assert.match(checks.image_alt.finding, /4 of 7 images/);
  const summary = summarise(Object.values(checks));
  assert.equal(summary.passed + summary.warnings + summary.failed, summary.measured);
  assert.equal(summary.passed + summary.warnings + summary.failed + summary.info + summary.notMeasured, Object.keys(CATALOGUE).length);
  assert.equal(summary.topFixes.length, 5);
  assert.deepEqual(summary.topFixes.map((fix) => fix.id), ['indexability', 'mixed_content', 'broken_links', 'image_alt', 'https']);
  assert.ok(summary.topFixes.every((fix) => fix.fix && fix.finding));
});

test('optional security headers are informational, never warnings or failures', () => {
  const checks = byId(buildChecks({ page: page({ headers: { 'content-type': 'text/html' } }), facts: analyseHtml('<html><body><p>x</p></body></html>', { finalUrl: 'https://bakery.example.org/' }), extras: {} }));
  for (const id of ['hsts', 'content_type_options', 'frame_protection']) {
    assert.equal(checks[id].status, 'info', id);
    assert.match(checks[id].finding, /optional hardening, not an error/);
  }
  const withCsp = byId(buildChecks({ page: page({ headers: { 'content-security-policy': "default-src 'self'" } }), facts: null, extras: {} }));
  assert.equal(withCsp.frame_protection.status, 'pass');
  const shortHsts = byId(buildChecks({ page: page({ headers: { 'strict-transport-security': 'max-age=300' } }), facts: null, extras: {} }));
  assert.equal(shortHsts.hsts.status, 'info');
});

test('performance is never estimated', () => {
  const run = (pagespeed) => byId(buildChecks({ page: page(), facts: null, extras: { pagespeed } })).pagespeed;
  for (const value of [undefined, null, { state: 'not_configured' }, { state: 'unavailable' }]) {
    const check = run(value);
    assert.equal(check.status, 'not_measured');
    assert.match(check.finding, /do not estimate/);
    assert.ok(!/\d+ out of 100/.test(check.finding));
  }
  assert.equal(run({ state: 'measured', lab: { performanceScore: 95, lcpMs: 1200, cls: 0.01, tbtMs: 40 } }).status, 'pass');
  assert.equal(run({ state: 'measured', lab: { performanceScore: 70, lcpMs: 3000, cls: 0.1, tbtMs: 300 } }).status, 'warn');
  assert.equal(run({ state: 'measured', lab: { performanceScore: null, lcpMs: null, cls: null, tbtMs: null } }).status, 'info');
});

test('a slow single measurement is a warning, not a failure', () => {
  const slow = byId(buildChecks({ page: page({ headersMs: 9000 }), facts: null, extras: {} })).response_time;
  assert.equal(slow.status, 'warn');
  assert.match(slow.finding, /one-off/);
});

test('plain http pages fail HTTPS and skip HTTPS-only checks', () => {
  const facts = analyseHtml('<html><head><title>A plain page title</title></head><body><p>Hello</p></body></html>', { finalUrl: 'http://plain.example.org/' });
  const checks = byId(buildChecks({ page: page({ finalUrl: 'http://plain.example.org/', headers: {} }), facts, extras: {} }));
  assert.equal(checks.https.status, 'fail');
  assert.equal(checks.hsts.status, 'not_measured');
  assert.equal(checks.mixed_content.status, 'not_measured');
  const fallback = byId(buildChecks({ page: page({ finalUrl: 'http://plain.example.org/', headers: {}, httpsUnavailable: true }), facts, extras: {} }));
  assert.match(fallback.https.finding, /https address did not respond/);
});

test('https outcomes', () => {
  const run = (extras, overrides) => byId(buildChecks({ page: page(overrides), facts: null, extras })).https;
  assert.equal(run({ httpProbe: { outcome: 'redirects' } }).status, 'pass');
  assert.equal(run({ httpProbe: { outcome: 'serves_http' } }).status, 'warn');
  assert.match(run({ httpProbe: { outcome: 'serves_http' } }).fix, /redirect/);
  assert.doesNotMatch(run({ httpProbe: { outcome: 'serves_http' } }).fix, /Install a TLS certificate/, 'a site that already has HTTPS is not told to install a certificate');
  assert.equal(run({ httpProbe: { outcome: 'unreachable' } }).status, 'pass');
  assert.equal(run({}, { upgradedFromHttp: true }).status, 'pass');
  assert.match(run({ httpProbe: null }).finding, /did not confirm/);
});

test('error pages report the status and do not judge the content', () => {
  const checks = byId(buildChecks({ page: page({ status: 404 }), facts: null, extras: {} }));
  assert.equal(checks.status_code.status, 'fail');
  assert.match(checks.status_code.finding, /404/);
  for (const id of ['title', 'h1', 'viewport', 'image_alt', 'broken_links', 'social_cards']) assert.equal(checks[id].status, 'not_measured', id);
  const noindexHeader = byId(buildChecks({ page: page({ status: 404, headers: { 'x-robots-tag': 'noindex' } }), facts: null, extras: {} }));
  assert.equal(noindexHeader.indexability.status, 'fail');
});

test('robots.txt and sitemap outcomes', () => {
  const run = (extras) => byId(buildChecks({ page: page(), facts: null, extras }));
  assert.equal(run({ robots: { state: 'ok', blocksGoogle: true, blocksOthers: true } }).robots_txt.status, 'fail');
  assert.equal(run({ robots: { state: 'ok', blocksGoogle: true, blocksOthers: false } }).robots_txt.status, 'fail');
  assert.match(run({ robots: { state: 'ok', blocksGoogle: true } }).robots_txt.finding, /Google not to crawl this page/);
  assert.equal(run({ robots: { state: 'ok', blocksGoogle: false, blocksOthers: true } }).robots_txt.status, 'warn');
  assert.doesNotMatch(run({ robots: { state: 'ok', blocksOthers: true } }).robots_txt.finding, /any page|all search engines/);
  assert.equal(run({ robots: { state: 'ok', sitemaps: 0 } }).robots_txt.status, 'pass');
  assert.equal(run({ robots: { state: 'missing' } }).robots_txt.status, 'info');
  assert.equal(run({ robots: { state: 'server_error', httpStatus: 503 } }).robots_txt.status, 'warn');
  assert.equal(run({ robots: { state: 'unreachable' } }).robots_txt.status, 'not_measured');
  assert.equal(run({}).robots_txt.status, 'not_measured');
  assert.equal(run({ sitemap: { state: 'found', declared: false, kind: 'index', entries: 3 } }).sitemap.status, 'pass');
  assert.equal(run({ sitemap: { state: 'empty' } }).sitemap.status, 'warn');
  assert.equal(run({ sitemap: { state: 'missing', declared: true } }).sitemap.status, 'warn');
  assert.equal(run({ sitemap: { state: 'external', declared: true } }).sitemap.status, 'info');
  assert.equal(run({ sitemap: { state: 'compressed', declared: true } }).sitemap.status, 'info');
  assert.equal(run({ sitemap: { state: 'unreachable' } }).sitemap.status, 'not_measured');
});

test('link sample outcomes', () => {
  const facts = analyseHtml(fixture('good.html'), { finalUrl: 'https://bakery.example.org/' });
  const run = (links) => byId(buildChecks({ page: page(), facts, extras: { links } })).broken_links;
  assert.equal(run({ state: 'sampled', checked: 6, broken: [] }).status, 'pass');
  assert.match(run({ state: 'sampled', checked: 6, broken: [] }).finding, /small sample, not a full crawl/);
  assert.equal(run({ state: 'sampled', checked: 6, broken: ['/gone (404)'] }).status, 'fail');
  assert.equal(run({ state: 'sampled', checked: 0, broken: [] }).status, 'not_measured');
  assert.equal(run({ state: 'disallowed' }).status, 'not_measured');
  assert.equal(run({ state: 'none' }).status, 'info');
  assert.equal(run(undefined).status, 'not_measured');
});

test('the summary has counts and a plain headline, never a grade or score', () => {
  const summary = summarise(buildChecks({ page: page(), facts: analyseHtml(fixture('problems.html'), { finalUrl: 'https://problems.example.org/problems' }), extras: {} }));
  assert.deepEqual(Object.keys(summary), ['passed', 'warnings', 'failed', 'info', 'notMeasured', 'measured', 'headline', 'topFixes']);
  assert.match(summary.headline, /^\d+ of \d+ checks passed$/);
  assert.ok(summary.topFixes.length >= 3 && summary.topFixes.length <= 5);
  assert.ok(!/grade|score|%/i.test(JSON.stringify({ ...summary, topFixes: [] })));
});

test('copy follows the tone rule: no pressure or alarm words', () => {
  const facts = analyseHtml(fixture('problems.html'), { finalUrl: 'https://problems.example.org/problems' });
  const text = JSON.stringify([
    Object.values(CATALOGUE),
    buildChecks({ page: page({ status: 500 }), facts: null, extras: {} }),
    buildChecks({ page: page(), facts, extras: goodExtras }),
  ]);
  for (const word of ['critical', 'urgent', 'severe', 'dangerous', 'disaster', 'penalty', 'penalised', 'penalized', 'hacked', 'immediately', 'losing customers', 'act now', 'guarantee', '!']) {
    assert.ok(!text.toLowerCase().includes(word), `copy must not contain "${word}"`);
  }
});
