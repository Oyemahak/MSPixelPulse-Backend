import test from 'node:test';
import assert from 'node:assert/strict';
import app from '../app.js';

// The route as production serves it: registered under /api/public/site-audit with no test seams.
test('POST /api/public/site-audit is mounted and refuses private targets', async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const { port } = server.address();
  const post = async (url) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/public/site-audit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
    return { status: response.status, json: await response.json(), robots: response.headers.get('x-robots-tag') };
  };
  try {
    for (const url of [`http://127.0.0.1:${port}/health`, 'http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://localhost:3000', 'file:///etc/passwd']) {
      const { status, json, robots } = await post(url);
      assert.equal(status, 400, url);
      assert.equal(json.code, 'invalid_url', url);
      assert.equal(robots, 'noindex, nofollow');
    }
    const get = await fetch(`http://127.0.0.1:${port}/api/public/site-audit`);
    assert.equal(get.status, 404, 'only POST is exposed');
  } finally {
    server.closeAllConnections?.();
    await new Promise((done) => server.close(done));
  }
});
