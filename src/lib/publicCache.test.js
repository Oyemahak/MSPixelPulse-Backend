import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cors from 'cors';
import { corsOptions } from '../config/cors.js';
import { cachePublicRead, isAnonymousRead, PUBLIC_CDN_CACHE_CONTROL } from './publicCache.js';
import apiRouter from '../routes/index.js';
import app from '../app.js';

async function withServer(server, run) {
  const listener = server.listen(0, '127.0.0.1');
  await new Promise((done) => listener.once('listening', done));
  const { port } = listener.address();
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    listener.closeAllConnections?.();
    await new Promise((done) => listener.close(done));
  }
}

function miniApp() {
  const mini = express();
  mini.use(cors(corsOptions));
  mini.get('/ok', cachePublicRead, (_req, res) => res.json({ items: [1] }));
  mini.get('/missing', cachePublicRead, (_req, res) => res.status(404).json({ message: 'Not found' }));
  mini.get('/explicit', cachePublicRead, (_req, res) => res.set('Cache-Control', 'no-store').json({}));
  mini.post('/ok', cachePublicRead, (_req, res) => res.json({ ok: true }));
  return mini;
}

test('public reads get the CDN cache header on 200 only, with CORS still reflected per origin', async () => {
  await withServer(miniApp(), async (base) => {
    for (const origin of ['https://mspixelpulse.com', 'https://www.mspixelpulse.com']) {
      const res = await fetch(`${base}/ok`, { headers: { origin } });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), PUBLIC_CDN_CACHE_CONTROL);
      assert.equal(res.headers.get('access-control-allow-origin'), origin);
      assert.match(res.headers.get('vary') || '', /Origin/);
    }
    const missing = await fetch(`${base}/missing`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('cache-control'), null);

    const explicit = await fetch(`${base}/explicit`);
    assert.equal(explicit.headers.get('cache-control'), 'no-store', 'an explicit handler choice wins');

    const post = await fetch(`${base}/ok`, { method: 'POST' });
    assert.equal(post.headers.get('cache-control'), null);
  });
});

test('signed-in requests never populate the shared cache; analytics cookies do not block it', async () => {
  await withServer(miniApp(), async (base) => {
    const bearer = await fetch(`${base}/ok`, { headers: { authorization: 'Bearer x' } });
    assert.equal(bearer.headers.get('cache-control'), null);
    const session = await fetch(`${base}/ok`, { headers: { cookie: '_ga=GA1.1.1; token=abc' } });
    assert.equal(session.headers.get('cache-control'), null);
    const analytics = await fetch(`${base}/ok`, { headers: { cookie: '_ga=GA1.1.1; _ga_X=GS1' } });
    assert.equal(analytics.headers.get('cache-control'), PUBLIC_CDN_CACHE_CONTROL);
  });
  assert.equal(isAnonymousRead({ method: 'GET', headers: {} }), true);
  assert.equal(isAnonymousRead({ method: 'DELETE', headers: {} }), false);
  assert.equal(isAnonymousRead({ method: 'GET', headers: { cookie: 'xtoken=1' } }), true);
});

test('only the public portfolio and public content routes are cache-enabled', () => {
  const cached = [];
  for (const layer of apiRouter.stack) {
    const handlers = layer.route ? layer.route.stack.map((entry) => entry.handle) : [layer.handle];
    if (handlers.includes(cachePublicRead)) cached.push(layer.route ? layer.route.path : String(layer.regexp));
  }
  assert.equal(cached.length, 3);
  assert.ok(cached.includes('/public/projects'));
  assert.ok(cached.includes('/public/projects/:slug'));
  assert.ok(cached.some((path) => path.includes('content')));
  assert.ok(!cached.some((path) => /academy|admin|auth|lead|user|invoice|file|testimonial/.test(path)));
});

test('content kinds outside the public allow-list are 404 and uncached', async () => {
  await withServer(app, async (base) => {
    const res = await fetch(`${base}/api/content/invoice-settings`);
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('cache-control'), null);
  });
});
