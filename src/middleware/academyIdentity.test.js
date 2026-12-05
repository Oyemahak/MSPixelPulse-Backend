import test from 'node:test';
import assert from 'node:assert/strict';
import { createUser, updateUser, setUserPassword, updateRole } from '../features/admin/controllers/admin.controller.js';
import { login, register } from '../features/auth/controllers/auth.controller.js';
import { GoogleSheetsRepository } from '../google/sheets.js';
import { usersRepository } from '../repositories/users.repository.js';
import { requireAuth, requirePortalAuth } from './auth.js';

function response() {
  return {
    statusCode: 200,
    status(value) { this.statusCode = value; return this; },
    json(body) { this.body = body; return this; },
    cookie() {},
  };
}

async function authorize(middleware, token) {
  const res = response();
  let passed = false;
  await middleware({ headers: { authorization: 'Bearer ' + token } }, res, () => { passed = true; });
  return passed ? 200 : res.statusCode;
}

test('admin-provisioned Academy roles use existing credentials and respect session lifecycle', async t => {
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'disposable-test-session-secret';
  t.after(() => {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  });
  const records = new Map();
  const provider = GoogleSheetsRepository.prototype;
  t.mock.method(provider, 'findById', async id => structuredClone(records.get(id) || null));
  t.mock.method(provider, 'findOne', async filter => [...records.values()].find(u => u.email === filter.email));
  t.mock.method(provider, 'list', async () => ({ items: structuredClone([...records.values()]), hasMore: false }));
  t.mock.method(provider, 'create', async value => {
    records.set(value.id, structuredClone(value));
    return value;
  });
  t.mock.method(provider, 'update', async (id, patch) => {
    const next = { ...records.get(id), ...structuredClone(patch) };
    records.set(id, next);
    return next;
  });

  for (const role of ['student', 'tutor']) {
    const credentials = { email: role + '@example.test', password: 'disposable-test-password' };
    const req = { body: { ...credentials, name: 'Test learner', role }, user: { _id: 'test-admin' } };
    let res = response();
    await createUser(req, res);
    assert.equal(res.statusCode, 201);
    const userId = res.body.user._id;
    assert.equal(res.body.user.role, role);
    assert.equal(res.body.user.passwordHash, undefined);
    if (role === 'student') assert.equal(res.body.user.themePreference, 'light');

    req.params = { userId };
    const session = async () => {
      const result = response();
      await login({ body: credentials }, result);
      assert.equal(result.statusCode, 200);
      return result.body.token;
    };
    let token = await session();
    assert.equal(await authorize(requirePortalAuth, token), 200);
    assert.equal(await authorize(requireAuth, token), 403);

    req.body = { status: 'suspended' };
    await updateUser(req, response());
    assert.equal(await authorize(requirePortalAuth, token), 401);
    req.body = { status: 'active' };
    await updateUser(req, response());
    assert.equal(await authorize(requirePortalAuth, token), 401);
    token = await session();

    credentials.password = 'replacement-test-password';
    req.body = { password: credentials.password };
    await setUserPassword(req, response());
    assert.equal(await authorize(requirePortalAuth, token), 401);
    token = await session();

    req.body = { role: 'developer' };
    await updateRole(req, response());
    assert.equal(await authorize(requirePortalAuth, token), 401);
    assert.equal(await authorize(requireAuth, await session()), 200);
    records.delete(userId);
    assert.equal(await authorize(requirePortalAuth, token), 401);
  }
});

test('public registration accepts only pending client accounts', async t => {
  t.mock.method(usersRepository, 'findByEmail', async () => null);
  // Stop at the repository boundary, before notifications are dispatched.
  t.mock.method(usersRepository, 'create', async user => {
    assert.equal(user.role, 'client');
    assert.equal(user.status, 'pending');
    assert.equal(user.accountStatus, 'pending');
    throw new Error('verified registration record');
  });
  for (const role of ['student', 'tutor', 'admin']) {
    const body = { name: 'Test applicant', email: 'test@example.test', password: 'registration-test', role, status: 'active' };
    await assert.rejects(register({ body }, response()), /verified registration record/);
  }
});
