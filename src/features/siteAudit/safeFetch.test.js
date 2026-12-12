import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { AUDIT_USER_AGENT, FetchError, nextHop, resolveAllowed, safeFetch } from './safeFetch.js';
import { isPublicAddress } from './netGuard.js';

// A loopback fixture server. Tests reach it only through explicit seams (resolve, isAllowedAddress, allowPort);
// the default policy must keep refusing it.
const HOST = 'fixture-site.com';
let server;
let port;
let hits = [];
const sockets = new Set();

const routes = {
  '/': (req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<html><title>Fixture</title></html>'); },
  '/redirect-1': (req, res) => { res.writeHead(302, { location: '/redirect-2', 'set-cookie': 'session=secret; Path=/' }); res.end(); },
  '/redirect-2': (req, res) => { res.writeHead(301, { location: `http://${HOST}:${port}/` }); res.end(); },
  '/loop': (req, res) => { const n = Number(new URL(req.url, 'http://x').searchParams.get('n') || 0); res.writeHead(302, { location: `/loop?n=${n + 1}` }); res.end(); },
  '/to-metadata': (req, res) => { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }); res.end(); },
  '/to-loopback-ip': (req, res) => { res.writeHead(302, { location: 'http://127.0.0.2/' }); res.end(); },
  '/to-private-name': (req, res) => { res.writeHead(302, { location: `http://private-name.com:${port}/` }); res.end(); },
  '/to-localhost': (req, res) => { res.writeHead(302, { location: `http://localhost:${port}/` }); res.end(); },
  '/to-file': (req, res) => { res.writeHead(302, { location: 'file:///etc/passwd' }); res.end(); },
  '/to-other-port': (req, res) => { res.writeHead(302, { location: `http://${HOST}:1/` }); res.end(); },
  '/to-credentials': (req, res) => { res.writeHead(302, { location: `http://user:pw@${HOST}:${port}/` }); res.end(); },
  '/big': (req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    const chunk = Buffer.alloc(64 * 1024, 'a');
    let sent = 0;
    const write = () => { while (sent < 80 && res.write(chunk)) sent += 1; if (sent >= 80) res.end(); };
    res.on('drain', write);
    write();
  },
  '/gzip-bomb': (req, res) => { res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }); res.end(zlib.gzipSync(Buffer.alloc(20 * 1024 * 1024, 'a'))); },
  '/gzip': (req, res) => { res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }); res.end(zlib.gzipSync('<html>compressed</html>'.repeat(200))); },
  '/brotli': (req, res) => { res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'br' }); res.end(zlib.brotliCompressSync('<html>brotli</html>')); },
  '/pdf': (req, res) => { res.writeHead(200, { 'content-type': 'application/pdf' }); res.end('%PDF-1.7 not for reading'); },
  '/hang': () => {},
  '/drip': (req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); const timer = setInterval(() => res.write('x'), 50); res.on('close', () => clearInterval(timer)); },
  '/latin1': (req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=iso-8859-1' }); res.end(Buffer.from([0x63, 0x61, 0x66, 0xe9])); },
};

before(async () => {
  server = http.createServer((req, res) => {
    hits.push({ method: req.method, url: req.url, headers: req.headers });
    (routes[req.url.split('?')[0]] || ((_req, r) => { r.writeHead(404, { 'content-type': 'text/html' }); r.end('missing'); }))(req, res);
  });
  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});
after(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => server.close(resolve));
});

const resolveCalls = [];
const resolve = async (host) => {
  resolveCalls.push(host);
  if (host === HOST) return [{ address: '127.0.0.1', family: 4 }];
  if (host === 'private-name.com') return [{ address: '10.1.2.3', family: 4 }];
  throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
};
const seams = () => ({ resolve, allowPort: (value) => value === '' || value === String(port), isAllowedAddress: (address) => address === '127.0.0.1' || isPublicAddress(address) });
const base = () => `http://${HOST}:${port}`;
const failsWith = async (promise, reason) => {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof FetchError, `expected FetchError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.reason, reason);
    return true;
  });
};

test('the default policy never connects to the loopback fixture', async () => {
  hits = [];
  await failsWith(safeFetch(`http://127.0.0.1:${port}/`), 'invalid'); // non-default port
  await failsWith(safeFetch(`http://127.0.0.1:${port}/`, { allowPort: () => true }), 'blocked'); // loopback literal
  await failsWith(safeFetch(`http://[::1]:${port}/`, { allowPort: () => true }), 'blocked');
  await failsWith(safeFetch(`http://localhost:${port}/`, { allowPort: () => true }), 'blocked');
  // A public-looking name whose DNS answer is loopback: refused after resolution, before any connection.
  await failsWith(safeFetch(`${base()}/`, { resolve, allowPort: () => true }), 'blocked');
  assert.equal(hits.length, 0);
});

test('every DNS answer must be public, not just the first', async () => {
  const mixed = async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }];
  await failsWith(resolveAllowed('mixed.example-site.com', { resolve: mixed }), 'blocked');
  const mixedV6 = async () => [{ address: '93.184.216.34', family: 4 }, { address: '::1', family: 6 }];
  await failsWith(resolveAllowed('mixed.example-site.com', { resolve: mixedV6 }), 'blocked');
  const mapped = async () => [{ address: '::ffff:127.0.0.1', family: 6 }];
  await failsWith(resolveAllowed('mapped.example-site.com', { resolve: mapped }), 'blocked');
  const metadata = async () => [{ address: '169.254.169.254', family: 4 }];
  await failsWith(resolveAllowed('metadata.example-site.com', { resolve: metadata }), 'blocked');
  await failsWith(resolveAllowed('empty.example-site.com', { resolve: async () => [] }), 'dns');
  await failsWith(resolveAllowed('missing.example-site.com', { resolve: async () => { throw new Error('ENOTFOUND'); } }), 'dns');
  await failsWith(resolveAllowed('127.0.0.1'), 'blocked');
  await failsWith(resolveAllowed('[::1]'), 'blocked');
});

test('an IPv4 answer is preferred and literal public addresses skip DNS', async () => {
  const both = async () => [{ address: '2606:4700:4700::1111', family: 6 }, { address: '1.1.1.1', family: 4 }];
  assert.deepEqual(await resolveAllowed('dual.example-site.com', { resolve: both }), { address: '1.1.1.1', family: 4 });
  const onlyV6 = async () => [{ address: '2606:4700:4700::1111', family: 6 }];
  assert.deepEqual(await resolveAllowed('v6.example-site.com', { resolve: onlyV6 }), { address: '2606:4700:4700::1111', family: 6 });
  const neverCalled = async () => { throw new Error('should not resolve a literal'); };
  assert.deepEqual(await resolveAllowed('8.8.8.8', { resolve: neverCalled }), { address: '8.8.8.8', family: 4 });
});

test('connects to the vetted address while sending the real Host header and our User-Agent', async () => {
  hits = [];
  const result = await safeFetch(`${base()}/`, seams());
  assert.equal(result.status, 200);
  assert.equal(result.body, '<html><title>Fixture</title></html>');
  assert.equal(result.finalUrl, `${base()}/`);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].headers.host, `${HOST}:${port}`);
  assert.equal(hits[0].headers['user-agent'], AUDIT_USER_AGENT);
  assert.equal(hits[0].headers.cookie, undefined);
  assert.ok(typeof result.headersMs === 'number');
});

test('the vetted address is pinned: a second DNS answer cannot redirect the connection (DNS rebinding)', async () => {
  hits = [];
  let calls = 0;
  const rebinding = async () => {
    calls += 1;
    // First answer is the vetted address; any later lookup would hand out a different, forbidden one.
    return calls === 1 ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '127.0.0.2', family: 4 }];
  };
  const result = await safeFetch(`${base()}/`, { ...seams(), resolve: rebinding });
  assert.equal(result.status, 200);
  assert.equal(calls, 1, 'the socket used the pinned address and did not resolve again');
  assert.equal(hits.length, 1);
});

test('redirects are followed manually, without cookies', async () => {
  hits = [];
  const result = await safeFetch(`${base()}/redirect-1`, seams());
  assert.equal(result.status, 200);
  assert.equal(result.redirects.length, 2);
  assert.deepEqual(hits.map((hit) => hit.url), ['/redirect-1', '/redirect-2', '/']);
  assert.ok(hits.every((hit) => hit.headers.cookie === undefined), 'Set-Cookie from a hop is never replayed');
  assert.equal(result.headers['set-cookie'], undefined);
});

test('at most four redirects are followed', async () => {
  hits = [];
  await failsWith(safeFetch(`${base()}/loop`, seams()), 'redirects');
  assert.equal(hits.length, 5, 'the first request plus four hops');
  const short = await safeFetch(`${base()}/loop`, { ...seams(), followRedirects: false });
  assert.equal(short.status, 302);
});

test('every redirect hop is re-validated', async () => {
  for (const [path, reason] of [
    ['/to-metadata', 'blocked'], ['/to-loopback-ip', 'blocked'], ['/to-private-name', 'blocked'], ['/to-localhost', 'blocked'],
    ['/to-file', 'invalid'], ['/to-other-port', 'invalid'], ['/to-credentials', 'invalid'],
  ]) {
    hits = [];
    await failsWith(safeFetch(`${base()}${path}`, seams()), reason);
    assert.equal(hits.length, 1, `${path}: only the first request was sent`);
  }
});

test('nextHop refuses downgrades and unsafe targets', () => {
  const from = new URL('https://shop.example-site.com/a');
  assert.equal(nextHop(from, '/b').href, 'https://shop.example-site.com/b');
  assert.equal(nextHop(from, 'https://www.example-site.com/').href, 'https://www.example-site.com/');
  assert.equal(nextHop(new URL('http://shop.example-site.com/'), 'https://shop.example-site.com/').protocol, 'https:');
  const reasonOf = (location, current = from) => { try { nextHop(current, location); return 'allowed'; } catch (error) { return error.reason; } };
  assert.equal(reasonOf('http://shop.example-site.com/a'), 'downgrade');
  assert.equal(reasonOf('http://127.0.0.1/'), 'blocked');
  assert.equal(reasonOf('http://169.254.169.254/latest/meta-data/'), 'blocked');
  assert.equal(reasonOf('http://[::1]/'), 'blocked');
  assert.equal(reasonOf('//localhost/'), 'blocked');
  assert.equal(reasonOf('ftp://files.example-site.com/'), 'invalid');
  assert.equal(reasonOf('javascript:alert(1)'), 'invalid');
  assert.equal(reasonOf('https://shop.example-site.com:8443/'), 'invalid');
  assert.equal(reasonOf('https://user:pw@shop.example-site.com/'), 'invalid');
  assert.equal(reasonOf('http://[bad'), 'network');
});

test('the body is streamed and aborted at the byte cap', async () => {
  const result = await safeFetch(`${base()}/big`, { ...seams(), maxBytes: 100_000 });
  assert.equal(result.truncated, true);
  assert.equal(result.bytes, 100_000);
  assert.equal(result.body.length, 100_000);
});

test('the cap applies to decompressed bytes (compression bomb)', async () => {
  const result = await safeFetch(`${base()}/gzip-bomb`, { ...seams(), maxBytes: 200_000 });
  assert.equal(result.truncated, true);
  assert.equal(result.bytes, 200_000);
  assert.ok(result.wireBytes < 200_000);
});

test('gzip and brotli bodies are decoded and the wire size is reported', async () => {
  const gzip = await safeFetch(`${base()}/gzip`, seams());
  assert.equal(gzip.body, '<html>compressed</html>'.repeat(200));
  assert.equal(gzip.headers['content-encoding'], 'gzip');
  assert.ok(gzip.wireBytes < gzip.bytes);
  const brotli = await safeFetch(`${base()}/brotli`, seams());
  assert.equal(brotli.body, '<html>brotli</html>');
  const latin = await safeFetch(`${base()}/latin1`, seams());
  assert.equal(latin.body, 'café');
});

test('a non-HTML response body is not read when only HTML is accepted', async () => {
  const result = await safeFetch(`${base()}/pdf`, { ...seams(), acceptContentType: /^text\/html/i });
  assert.equal(result.typeAccepted, false);
  assert.equal(result.body, '');
  assert.equal(result.bytes, 0);
  const html = await safeFetch(`${base()}/`, { ...seams(), acceptContentType: /^text\/html/i });
  assert.equal(html.typeAccepted, true);
});

test('HEAD requests and zero-byte caps read no body', async () => {
  hits = [];
  const head = await safeFetch(`${base()}/`, { ...seams(), method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
  assert.equal(hits[0].method, 'HEAD');
  const capped = await safeFetch(`${base()}/big`, { ...seams(), maxBytes: 0 });
  assert.equal(capped.bytes, 0);
});

test('slow servers hit the per-request timeout', async () => {
  const started = Date.now();
  await failsWith(safeFetch(`${base()}/hang`, { ...seams(), timeoutMs: 200 }), 'timeout');
  await failsWith(safeFetch(`${base()}/drip`, { ...seams(), timeoutMs: 300 }), 'timeout');
  assert.ok(Date.now() - started < 3000);
});

test('the overall audit budget aborts a request in flight', async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  await failsWith(safeFetch(`${base()}/hang`, { ...seams(), signal: controller.signal, timeoutMs: 5000 }), 'aborted');
  const spent = new AbortController();
  spent.abort();
  hits = [];
  await failsWith(safeFetch(`${base()}/`, { ...seams(), signal: spent.signal }), 'aborted');
  assert.equal(hits.length, 0);
});

test('the request counter is consulted before every request, redirect hops included', async () => {
  hits = [];
  let remaining = 2;
  const onRequest = () => { if (remaining <= 0) throw new FetchError('budget', 'budget'); remaining -= 1; };
  await failsWith(safeFetch(`${base()}/redirect-1`, { ...seams(), onRequest }), 'budget');
  // Only this test's own paths count: a late request from an earlier (timed-out) test may still arrive.
  assert.deepEqual(hits.map((hit) => hit.url).filter((url) => ['/redirect-1', '/redirect-2', '/'].includes(url)), ['/redirect-1', '/redirect-2']);
});

test('unresolvable hosts and refused connections fail safely', async () => {
  await failsWith(safeFetch('http://does-not-exist.example-site.com/', seams()), 'dns');
  const closed = http.createServer();
  await new Promise((done) => closed.listen(0, '127.0.0.1', done));
  const closedPort = closed.address().port;
  await new Promise((done) => closed.close(done));
  await failsWith(safeFetch(`http://${HOST}:${closedPort}/`, { ...seams(), allowPort: () => true }), 'network');
});

test('error messages never contain response content or internal addresses', async () => {
  try {
    await safeFetch(`${base()}/to-private-name`, seams());
    assert.fail('expected a rejection');
  } catch (error) {
    assert.ok(!error.message.includes('10.1.2.3'));
    assert.ok(!error.message.includes('private-name'));
  }
});
