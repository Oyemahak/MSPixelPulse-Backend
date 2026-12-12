// Route-level checks through the real Express app: real routing, the real
// requireAuth/requireRole middleware and the real rate limiter. Only the user
// lookup and the testimonial/lead storage calls are replaced with in-memory
// fixtures, so no Google credentials are used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || ['route', 'test', 'only'].join('-').padEnd(40, 'x');

const { default: app } = await import('../../../app.js');
const { usersRepository } = await import('../../../repositories/users.repository.js');
const { clearAuthCache } = await import('../../../middleware/auth.js');
const { testimonialControllerInternals } = await import('../controllers/testimonial.controller.js');
const { adminControllerInternals } = await import('../../admin/controllers/admin.controller.js');

const users = {
  'fixture-admin': { _id: 'fixture-admin', id: 'fixture-admin', role: 'admin', status: 'active', accountStatus: 'active', authVersion: 0 },
  'fixture-client': { _id: 'fixture-client', id: 'fixture-client', role: 'client', status: 'active', accountStatus: 'active', authVersion: 0, accessApplication: { status: 'approved' } },
  'fixture-developer': { _id: 'fixture-developer', id: 'fixture-developer', role: 'developer', status: 'active', accountStatus: 'active', authVersion: 0 },
};

function tokenFor(id) {
  return jwt.sign({ id, role: users[id].role, ver: 0 }, process.env.JWT_SECRET, { expiresIn: '5m' });
}

const validBody = {
  name: 'Example Person',
  roleBusiness: 'Owner, Example Bakery',
  project: 'Example website rebuild',
  text: 'This is a synthetic testimonial used only by the automated tests.',
  consent: true,
};

async function startFixtureApp(t) {
  const previous = {
    findById: usersRepository.findById,
    testimonials: { ...testimonialControllerInternals },
    admin: { ...adminControllerInternals },
  };
  const store = [];
  const leadCalls = { find: 0, update: 0 };
  clearAuthCache();
  usersRepository.findById = async (id) => users[id] || null;
  testimonialControllerInternals.listRecords = async () => store.map((item) => structuredClone(item));
  testimonialControllerInternals.findRecord = async (id) => structuredClone(store.find((item) => item._id === id) || null);
  testimonialControllerInternals.createRecord = async (input) => {
    const id = `testimonial-${store.length + 1}`;
    const created = { ...structuredClone(input), _id: id, id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    store.push(created);
    return created;
  };
  testimonialControllerInternals.updateRecord = async (id, patch) => {
    const index = store.findIndex((item) => item._id === id);
    if (index < 0) return null;
    store[index] = { ...store[index], ...structuredClone(patch) };
    return structuredClone(store[index]);
  };
  testimonialControllerInternals.notifyAdmins = async () => {};
  adminControllerInternals.findLeads = async () => { leadCalls.find += 1; return []; };
  adminControllerInternals.updateLeadRecord = async (leadId, patch) => { leadCalls.update += 1; return { _id: leadId, ...patch }; };

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    usersRepository.findById = previous.findById;
    Object.assign(testimonialControllerInternals, previous.testimonials);
    Object.assign(adminControllerInternals, previous.admin);
    clearAuthCache();
  });

  const base = `http://127.0.0.1:${server.address().port}/api`;
  async function request(method, path, { as, token, body } = {}) {
    const bearer = token || (as ? tokenFor(as) : '');
    const response = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const isJson = response.headers.get('content-type')?.includes('application/json');
    return { code: response.status, data: isJson ? await response.json() : await response.text() };
  }
  return { request, store, leadCalls };
}

test('testimonial and lead Admin routes reject unauthenticated and non-admin users', async (t) => {
  const { request, store, leadCalls } = await startFixtureApp(t);
  store.push({
    _id: 'testimonial-1', id: 'testimonial-1', kind: 'testimonial', published: false, archivedAt: '',
    payload: { status: 'pending', submitted: validBody, display: validBody, consent: { granted: true } },
  });

  const protectedCalls = [
    ['GET', '/admin/testimonials', undefined],
    ['PATCH', '/admin/testimonials/testimonial-1', { status: 'approved' }],
    ['GET', '/admin/leads', undefined],
    ['PATCH', '/admin/leads/lead-1', { status: 'qualified' }],
    ['PATCH', '/admin/leads/lead-1', { notes: 'x', nextFollowUpAt: '' }],
    ['DELETE', '/admin/leads/lead-1', undefined],
  ];

  for (const [method, path, body] of protectedCalls) {
    assert.equal((await request(method, path, { body })).code, 401, `${method} ${path} without a token`);
    assert.equal((await request(method, path, { body, token: 'not-a-real-token' })).code, 401, `${method} ${path} with an invalid token`);
    const forged = jwt.sign({ id: 'fixture-admin', role: 'admin', ver: 0 }, 'wrong-secret-'.padEnd(40, 'y'));
    assert.equal((await request(method, path, { body, token: forged })).code, 401, `${method} ${path} with a forged token`);
    assert.equal((await request(method, path, { body, as: 'fixture-client' })).code, 403, `${method} ${path} as client`);
    assert.equal((await request(method, path, { body, as: 'fixture-developer' })).code, 403, `${method} ${path} as developer`);
  }

  // Nothing was read or changed by any rejected request.
  assert.deepEqual(leadCalls, { find: 0, update: 0 });
  assert.equal(store[0].published, false);
  assert.equal(store[0].payload.status, 'pending');
});

test('a pending testimonial never appears publicly until an administrator approves it', async (t) => {
  const { request, store } = await startFixtureApp(t);

  const submitted = await request('POST', '/testimonials', { body: validBody });
  assert.equal(submitted.code, 201);
  assert.deepEqual(submitted.data, { ok: true });
  assert.equal(store.length, 1);

  // Pending: invisible to the public endpoint and to the generic content routes.
  assert.deepEqual((await request('GET', '/testimonials')).data, { items: [] });
  assert.equal((await request('GET', '/content/testimonial')).code, 404);
  assert.equal((await request('GET', '/admin/content/testimonial', { as: 'fixture-admin' })).code, 404);
  assert.equal((await request('PATCH', `/admin/content/testimonial/${store[0]._id}`, { as: 'fixture-admin', body: { published: true } })).code, 404);
  assert.equal(store[0].published, false);

  // The public cannot moderate through the public route.
  assert.equal((await request('PATCH', `/testimonials/${store[0]._id}`, { body: { status: 'approved' } })).code, 404);

  const adminList = await request('GET', '/admin/testimonials', { as: 'fixture-admin' });
  assert.equal(adminList.code, 200);
  assert.equal(adminList.data.items.length, 1);
  assert.equal(adminList.data.items[0].status, 'pending');
  assert.equal(adminList.data.items[0].published, false);
  const id = adminList.data.items[0].id;

  const rejected = await request('PATCH', `/admin/testimonials/${id}`, { as: 'fixture-admin', body: { status: 'rejected' } });
  assert.equal(rejected.code, 200);
  assert.deepEqual((await request('GET', '/testimonials')).data, { items: [] });

  const approved = await request('PATCH', `/admin/testimonials/${id}`, { as: 'fixture-admin', body: { status: 'approved' } });
  assert.equal(approved.code, 200);
  assert.equal(approved.data.item.published, true);

  const live = await request('GET', '/testimonials');
  assert.equal(live.code, 200);
  assert.deepEqual(live.data.items, [{
    id,
    name: validBody.name,
    roleBusiness: validBody.roleBusiness,
    project: validBody.project,
    text: validBody.text,
  }]);

  const unpublished = await request('PATCH', `/admin/testimonials/${id}`, { as: 'fixture-admin', body: { status: 'unpublished' } });
  assert.equal(unpublished.code, 200);
  assert.deepEqual((await request('GET', '/testimonials')).data, { items: [] });
});

test('public submissions are validated and rate limited', async (t) => {
  const { request, store } = await startFixtureApp(t);

  assert.equal((await request('POST', '/testimonials', { body: { ...validBody, consent: false } })).code, 400);
  assert.equal((await request('POST', '/testimonials', { body: { ...validBody, text: 'short' } })).code, 400);
  assert.equal(store.length, 0);

  const codes = [];
  for (let attempt = 0; attempt < 8; attempt += 1) {
    codes.push((await request('POST', '/testimonials', { body: { ...validBody, _hp: 'bot' } })).code);
  }
  assert.ok(codes.includes(429), `expected a 429 within 8 further attempts, got ${codes.join(',')}`);
  assert.equal(store.length, 0);
});
