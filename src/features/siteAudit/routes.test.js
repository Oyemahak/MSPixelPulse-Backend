import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import express from 'express';
import productionRouter, { createSiteAuditRouter, rateLimitKey } from './routes.js';
import { AUDIT_USER_AGENT } from './safeFetch.js';
import { isPublicAddress } from './netGuard.js';
import { STATUSES } from './checks.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (res, body, status = 200) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(body); };
const text = (res, body, type = 'text/plain') => { res.writeHead(200, { 'content-type': type }); res.end(body); };

// One loopback server plays several "public" sites, selected by Host header. It is reachable only through
// the injected resolver / address / port seams below; production defaults must keep refusing it.
let site;
let sitePort;
let hits = [];
const sockets = new Set();

const sites = {
  'good-site.com': (req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/') return html(res, fixture('good.html'));
    if (path === '/robots.txt') return text(res, `User-agent: *\nDisallow: /cart\nSitemap: http://good-site.com:${sitePort}/sitemap.xml\n`);
    if (path === '/sitemap.xml') return text(res, '<?xml version="1.0"?><urlset><url><loc>http://good-site.com/</loc></url><url><loc>http://good-site.com/menu</loc></url></urlset>', 'application/xml');
    if (['/menu', '/about', '/contact'].includes(path)) return html(res, '<html><title>Page</title></html>');
    return html(res, 'missing', 404);
  },
  'problem-site.com': (req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/problems') return html(res, fixture('problems.html'));
    if (path === '/icon') return html(res, 'gone', 404);
    if (path === '/icon-ok' && req.method === 'HEAD') { res.writeHead(405); return res.end(); }
    if (['/empty', '/icon-ok', '/spaces', '/named', '/dup', '/protocol-relative'].includes(path)) return html(res, '<html></html>');
    return html(res, 'missing', 404);
  },
  'no-robots-for-us.com': (req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/') return html(res, fixture('good.html'));
    if (path === '/robots.txt') return text(res, 'User-agent: MSPixelPulseSiteAudit\nDisallow: /\n\nUser-agent: *\nAllow: /\n');
    return html(res, 'missing', 404);
  },
  'root-blocked.com': (req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/public') return html(res, fixture('good.html'));
    if (path === '/robots.txt') return text(res, 'User-agent: *\nDisallow: /\nAllow: /public\n');
    return html(res, 'missing', 404);
  },
  'hostile-robots.com': (req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/') {
      const links = Array.from({ length: 200 }, (_, index) => `<a href="/${'a'.repeat(1000)}${index}">Page ${index}</a>`).join('');
      return html(res, `<!doctype html><html lang="en"><head><title>Hostile robots fixture page</title></head><body><h1>Links</h1>${links}</body></html>`);
    }
    if (path === '/robots.txt') return text(res, `User-agent: *\n${`Disallow: /*${'a'.repeat(499)}b\n`.repeat(490)}`);
    return html(res, '<html><title>Page</title></html>');
  },
  'pdf-site.com': (req, res) => { res.writeHead(200, { 'content-type': 'application/pdf' }); res.end('%PDF-1.7 SECRET-PDF-BODY'); },
  'slow-site.com': () => {},
  'to-metadata.com': (req, res) => { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/iam/security-credentials/' }); res.end(); },
  'to-internal-name.com': (req, res) => { res.writeHead(301, { location: `http://intranet-name.com:${sitePort}/admin` }); res.end(); },
  'huge-site.com': (req, res) => {
    if (req.url !== '/') return html(res, 'missing', 404);
    res.writeHead(200, { 'content-type': 'text/html' });
    res.write('<html lang="en"><head><title>A very large page indeed</title></head><body><h1>Big</h1>');
    const chunk = Buffer.alloc(64 * 1024, 'lorem ipsum ');
    let sent = 0;
    const write = () => { while (sent < 48 && res.write(chunk)) sent += 1; if (sent >= 48) res.end('</body></html>'); };
    res.on('drain', write);
    write();
  },
  'error-site.com': (req, res) => html(res, '<html><title>Server error</title><body>SECRET-ERROR-BODY</body></html>', 500),
};

const resolve = async (host) => {
  if (host in sites) return [{ address: '127.0.0.1', family: 4 }];
  if (host === 'intranet-name.com') return [{ address: '10.20.30.40', family: 4 }];
  throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
};
const fetchOptions = () => ({ resolve, allowPort: (value) => value === '' || value === String(sitePort), isAllowedAddress: (address) => address === '127.0.0.1' || isPublicAddress(address) });

const servers = [];
async function serve(router) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use('/api/public/site-audit', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  servers.push(server);
  const url = `http://127.0.0.1:${server.address().port}/api/public/site-audit`;
  const call = async (body) => {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, headers: response.headers, raw: await response.clone().text(), json: await response.json() };
  };
  call.endpoint = url;
  return call;
}

let audit; // router with test seams
let strict; // production address policy, generous rate limit so many cases fit in one test

before(async () => {
  site = http.createServer((req, res) => {
    const host = String(req.headers.host || '').split(':')[0];
    hits.push({ host, method: req.method, url: req.url, userAgent: req.headers['user-agent'], cookie: req.headers.cookie });
    (sites[host] || ((_req, r) => html(r, 'unknown host', 404)))(req, res);
  });
  site.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise((done) => site.listen(0, '127.0.0.1', done));
  sitePort = site.address().port;
  audit = await serve(createSiteAuditRouter({ fetchOptions: fetchOptions(), rateLimit: { limit: 1000 }, guards: { cooldownMs: 0 } }));
  strict = await serve(createSiteAuditRouter({ rateLimit: { limit: 1000 }, guards: { cooldownMs: 0 } }));
});
after(async () => {
  for (const socket of sockets) socket.destroy();
  await Promise.all([site, ...servers].map((server) => new Promise((done) => { server.closeAllConnections?.(); server.close(done); })));
});

test('audits a healthy page and returns findings only', async () => {
  hits = [];
  const { status, json, raw } = await audit({ url: `http://good-site.com:${sitePort}/` });
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  const { report } = json;
  assert.equal(report.url, `http://good-site.com:${sitePort}/`);
  assert.equal(report.httpStatus, 200);
  assert.match(report.measuredFrom, /Measured once from an MSPixelPulse server/);
  assert.ok(Array.isArray(report.cannotTell) && report.cannotTell.length >= 4);
  assert.equal(report.groups.length, 5);
  for (const check of report.checks) {
    assert.ok(STATUSES.includes(check.status), check.id);
    assert.ok(check.id && check.group && check.label && check.finding && check.why, check.id);
  }
  const byId = Object.fromEntries(report.checks.map((check) => [check.id, check]));
  assert.equal(byId.title.status, 'pass');
  assert.equal(byId.h1.status, 'pass');
  assert.equal(byId.viewport.status, 'pass');
  assert.equal(byId.robots_txt.status, 'pass');
  assert.equal(byId.sitemap.status, 'pass');
  assert.match(byId.sitemap.finding, /2 addresses/);
  assert.equal(byId.https.status, 'fail', 'the fixture is plain http');
  assert.equal(byId.broken_links.status, 'pass');
  assert.match(byId.broken_links.finding, /All 2 internal links/, '/menu and /about; /cart is disallowed by robots.txt and /contact is on another host');
  assert.equal(byId.pagespeed.status, 'not_measured');
  assert.match(report.summary.headline, /^\d+ of \d+ checks passed$/);
  assert.equal(report.summary.passed + report.summary.warnings + report.summary.failed, report.summary.measured);

  // Fetched markup never comes back.
  assert.ok(!raw.includes('Maple Street'), 'page text is not reflected');
  assert.ok(!raw.includes('sourdough'), 'page text is not reflected');
  assert.ok(!raw.includes('bakery.example.org'), 'page URLs are not reflected');

  // Polite, bounded crawling.
  const paths = hits.map((hit) => `${hit.method} ${hit.url}`);
  assert.ok(!paths.some((path) => path.includes('/cart')), 'robots.txt is respected for the link sample');
  assert.ok(hits.length <= 13, `page + at most 12 follow-up requests, saw ${hits.length}`);
  assert.ok(hits.every((hit) => hit.userAgent === AUDIT_USER_AGENT));
  assert.ok(hits.every((hit) => hit.cookie === undefined));
  assert.deepEqual(paths.slice(0, 1), ['GET /']);
  assert.ok(paths.includes('GET /robots.txt') && paths.includes('GET /sitemap.xml'));
});

test('audits a page with problems and lists the most valuable fixes', async () => {
  hits = [];
  const { status, json } = await audit({ url: `http://problem-site.com:${sitePort}/problems` });
  assert.equal(status, 200);
  const byId = Object.fromEntries(json.report.checks.map((check) => [check.id, check]));
  assert.equal(byId.indexability.status, 'fail');
  assert.equal(byId.robots_txt.status, 'info');
  assert.equal(byId.sitemap.status, 'warn');
  assert.equal(byId.favicon.status, 'warn');
  assert.equal(byId.broken_links.status, 'fail');
  assert.match(byId.broken_links.finding, /1 of the 6 internal links we sampled did not load: \/icon \(404\)/);
  assert.equal(byId.h1.status, 'warn');
  assert.equal(byId.image_alt.status, 'fail');
  assert.ok(json.report.summary.topFixes.length >= 3 && json.report.summary.topFixes.length <= 5);
  assert.equal(json.report.summary.topFixes[0].id, 'https');
  assert.ok(hits.some((hit) => hit.method === 'GET' && hit.url === '/icon-ok'), 'a HEAD error is confirmed with GET before a link is called broken');
  assert.ok(hits.length <= 13, `saw ${hits.length} requests`);
});

test('a site that disallows this tool in robots.txt gets no link sampling', async () => {
  hits = [];
  const { status, json } = await audit({ url: `http://no-robots-for-us.com:${sitePort}/` });
  assert.equal(status, 200);
  const links = json.report.checks.find((check) => check.id === 'broken_links');
  assert.equal(links.status, 'not_measured');
  assert.match(links.finding, /robots\.txt asks automated tools not to request/);
  assert.ok(!hits.some((hit) => ['/menu', '/about', '/contact', '/cart'].includes(hit.url)));
});

test('a robots.txt that blocks the root but allows the audited page is not reported as blocking the site', async () => {
  const { status, json } = await audit({ url: `http://root-blocked.com:${sitePort}/public` });
  assert.equal(status, 200);
  const robots = json.report.checks.find((check) => check.id === 'robots_txt');
  assert.equal(robots.status, 'pass', robots.finding);
});

test('a hostile robots.txt and a page full of long links cannot stall the audit', async () => {
  hits = [];
  const started = Date.now();
  const { status, json } = await audit({ url: `http://hostile-robots.com:${sitePort}/` });
  assert.equal(status, 200);
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
  const links = json.report.checks.find((check) => check.id === 'broken_links');
  assert.equal(links.status, 'pass', links.finding);
  assert.ok(hits.length <= 13, `saw ${hits.length} requests`);
});

test('bare domains, honeypot and bad bodies', async () => {
  hits = [];
  const honeypot = await audit({ url: `http://good-site.com:${sitePort}/`, _hp: 'I am a bot' });
  assert.equal(honeypot.status, 200);
  assert.deepEqual(honeypot.json, { ok: true, report: null });
  assert.equal(hits.length, 0, 'a honeypot submission fetches nothing');
  for (const body of [{}, { url: '' }, { url: 42 }, { url: ['http://good-site.com/'] }, { url: null }, { url: { href: 'http://good-site.com/' } }]) {
    const response = await audit(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(response.json.code, 'invalid_url');
  }
  assert.equal(hits.length, 0);
});

test('non-HTML responses, error pages, timeouts and oversized pages', async () => {
  const pdf = await audit({ url: `http://pdf-site.com:${sitePort}/file.pdf` });
  assert.equal(pdf.status, 422);
  assert.equal(pdf.json.code, 'not_html');
  assert.ok(!pdf.raw.includes('SECRET-PDF-BODY'));

  const error = await audit({ url: `http://error-site.com:${sitePort}/` });
  assert.equal(error.status, 200);
  assert.equal(error.json.report.checks.find((check) => check.id === 'status_code').status, 'fail');
  assert.equal(error.json.report.checks.find((check) => check.id === 'title').status, 'not_measured');
  assert.ok(!error.raw.includes('SECRET-ERROR-BODY'));

  const huge = await audit({ url: `http://huge-site.com:${sitePort}/` });
  assert.equal(huge.status, 200);
  assert.equal(huge.json.report.analysisPartial, true);
  assert.equal(huge.json.report.checks.find((check) => check.id === 'html_size').status, 'warn');
  assert.ok(huge.raw.length < 40_000, 'the report stays small however large the page is');

  const slowRouter = await serve(createSiteAuditRouter({ fetchOptions: fetchOptions(), rateLimit: { limit: 1000 }, guards: { cooldownMs: 0 }, limits: { requestMs: 300, totalMs: 1000 } }));
  const started = Date.now();
  const slow = await slowRouter({ url: `http://slow-site.com:${sitePort}/` });
  assert.equal(slow.status, 422);
  assert.equal(slow.json.code, 'timeout');
  assert.ok(Date.now() - started < 3000);
});

test('redirects into private networks are refused with a generic message', async () => {
  for (const host of ['to-metadata.com', 'to-internal-name.com']) {
    hits = [];
    const { status, json, raw } = await audit({ url: `http://${host}:${sitePort}/` });
    assert.equal(status, 422, host);
    assert.equal(json.code, 'unreachable');
    assert.equal(json.error, 'We could not reach that website. Check the address and try again.');
    assert.ok(!/169\.254|10\.20\.30\.40|intranet-name|meta-data/.test(raw), 'internal details are not disclosed');
    assert.equal(hits.length, 1, 'nothing is requested after the refused redirect');
  }
});

test('an unresolvable name and a name that resolves privately get the same answer', async () => {
  const missing = await audit({ url: 'https://no-such-host-for-audit.com/' });
  const privateName = await audit({ url: `http://intranet-name.com:${sitePort}/` });
  assert.equal(missing.status, 422);
  assert.equal(privateName.status, 422);
  assert.deepEqual(missing.json, privateName.json);
});

test('production address policy: loopback, metadata and local names are blocked', async () => {
  hits = [];
  const blocked = [
    'http://127.0.0.1', `http://127.0.0.1:${sitePort}/`, 'http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]', `http://[::1]:${sitePort}/`,
    'http://[::ffff:127.0.0.1]/', 'http://localhost:3000', 'http://localhost', `http://localhost:${sitePort}/`, 'file:///etc/passwd', 'http://10.0.0.1/', 'http://192.168.1.1/',
    'http://172.16.0.1/', 'http://0.0.0.0/', 'http://2130706433/', 'http://0x7f.1/', 'http://intranet/', 'http://printer.local/', 'http://db.internal/',
    'https://user:pass@good-site.com/', 'ftp://good-site.com/', 'gopher://127.0.0.1:6379/_INFO', 'javascript:alert(1)', `http://good-site.com:${sitePort}/`,
  ];
  for (const url of blocked) {
    const { status, json } = await strict({ url });
    assert.equal(status, 400, url);
    assert.equal(json.code, 'invalid_url', url);
    assert.equal(json.report, undefined);
  }
  assert.equal(hits.length, 0, 'the loopback fixture was never contacted');
});

test('production address policy: a public-looking name that resolves to loopback is blocked after DNS', async () => {
  hits = [];
  // Only the resolver and the port are injected; the address policy is the production default.
  const guarded = await serve(createSiteAuditRouter({ fetchOptions: { resolve, allowPort: () => true }, rateLimit: { limit: 1000 }, guards: { cooldownMs: 0 } }));
  const { status, json } = await guarded({ url: `http://good-site.com:${sitePort}/` });
  assert.equal(status, 422);
  assert.equal(json.code, 'unreachable');
  assert.equal(hits.length, 0, 'no connection was made to the loopback address');
});

test('the same host cannot be audited twice in quick succession', async () => {
  const cooled = await serve(createSiteAuditRouter({ fetchOptions: fetchOptions(), rateLimit: { limit: 1000 }, guards: { cooldownMs: 60_000 } }));
  assert.equal((await cooled({ url: `http://good-site.com:${sitePort}/` })).status, 200);
  hits = [];
  const again = await cooled({ url: `http://good-site.com:${sitePort}/menu` });
  assert.equal(again.status, 429);
  assert.equal(again.json.code, 'target_cooldown');
  assert.ok(again.json.retryAfterSeconds >= 1);
  assert.equal(again.headers.get('retry-after'), String(again.json.retryAfterSeconds));
  assert.equal(hits.length, 0);
});

test('concurrent audits are capped', async () => {
  const capped = await serve(createSiteAuditRouter({ fetchOptions: fetchOptions(), rateLimit: { limit: 1000 }, guards: { cooldownMs: 0, maxConcurrent: 1 }, limits: { requestMs: 1500, totalMs: 3000 } }));
  hits = [];
  const first = capped({ url: `http://slow-site.com:${sitePort}/` });
  // Wait until the first audit is really in flight (it has reached the slow site), not for a fixed delay.
  while (!hits.some((hit) => hit.host === 'slow-site.com')) await new Promise((done) => setTimeout(done, 10));
  const second = await capped({ url: `http://good-site.com:${sitePort}/` });
  assert.equal(second.status, 503);
  assert.equal(second.json.code, 'busy');
  await first;
  assert.equal((await capped({ url: `http://good-site.com:${sitePort}/` })).status, 200, 'the slot is released when an audit ends');
});

test('the default router allows six audits per ten minutes per IP', async () => {
  const limited = await serve(productionRouter);
  const statuses = [];
  for (let index = 0; index < 8; index += 1) statuses.push((await limited({ url: 'http://127.0.0.1/' })).status);
  assert.deepEqual(statuses, [400, 400, 400, 400, 400, 400, 429, 429]);
  const refused = await limited({ url: 'https://good-site.com/' });
  assert.equal(refused.json.code, 'rate_limited');
  assert.ok(refused.json.retryAfterSeconds > 0 && refused.json.retryAfterSeconds <= 600);
  assert.match(refused.json.error, /wait a few minutes/);
});

test('rate-limit keys: IPv4 as is, IPv6 by /64 network', () => {
  assert.equal(rateLimitKey('203.0.113.9'), '203.0.113.9');
  assert.equal(rateLimitKey('::ffff:203.0.113.9'), '203.0.113.9');
  assert.equal(rateLimitKey('2001:db8:1:2::1'), rateLimitKey('2001:db8:1:2:ffff:ffff:ffff:ffff'));
  assert.notEqual(rateLimitKey('2001:db8:1:2::1'), rateLimitKey('2001:db8:1:3::1'));
  assert.equal(rateLimitKey(undefined), 'unknown');
});

test('visitors rotating addresses inside one IPv6 /64 share one rate limit', async () => {
  const limited = await serve(createSiteAuditRouter({ rateLimit: { limit: 2 } }));
  const url = limited.endpoint;
  const post = (ip) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ url: 'http://127.0.0.1/' }) }).then((response) => response.status);
  assert.deepEqual([await post('2001:db8:1:2::1'), await post('2001:db8:1:2::2'), await post('2001:db8:1:2::3')], [400, 400, 429]);
  assert.equal(await post('2001:db8:9:9::1'), 400, 'a different network has its own limit');
});
