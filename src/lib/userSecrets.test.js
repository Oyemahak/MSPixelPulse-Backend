import test from 'node:test';
import assert from 'node:assert/strict';

import { GoogleSheetsRepository } from '../google/sheets.js';
import { me } from '../features/auth/controllers/auth.controller.js';
import { getMyProfile, updateMyProfile } from '../features/users/controllers/profile.controller.js';
import { presentUser } from './presentUser.js';
import { isSecretUserField, safeUserRecord } from './userSecrets.js';

const SECRET_RECORD = Object.freeze({
  id: 'secret-user',
  _id: 'secret-user',
  email: 'secret-user@example.test',
  name: 'Secret user',
  role: 'client',
  status: 'active',
  passwordHash: '$2a$10$abcdefghijklmnopqrstuuDisposableTestHashValueOnly000',
  resetPasswordToken: 'disposable-reset-token',
  googleRefreshToken: 'disposable-refresh-token',
  mfaSecret: 'disposable-mfa-secret',
  passwordChangedAt: '2026-01-01T00:00:00.000Z',
  authVersion: 2,
  themePreference: 'dark',
});

const SECRET_KEYS = ['password', 'passwordHash', 'resetPasswordToken', 'googleRefreshToken', 'mfaSecret'];

function response() {
  return {
    statusCode: 200,
    status(value) { this.statusCode = value; return this; },
    json(body) { this.body = body; return this; },
  };
}

function assertNoSecrets(user, where) {
  assert.ok(user, `${where}: a user is returned`);
  const json = JSON.stringify(user);
  for (const key of SECRET_KEYS) assert.equal(key in user, false, `${where}: ${key} is not returned`);
  assert.equal(json.includes('$2a$10$'), false, `${where}: no bcrypt hash anywhere in the body`);
  assert.equal(json.includes('disposable-'), false, `${where}: no token or secret anywhere in the body`);
  assert.equal(JSON.parse(JSON.stringify(user)).passwordChangedAt, SECRET_RECORD.passwordChangedAt, `${where}: non-secret fields stay`);
  assert.equal(user.email, SECRET_RECORD.email);
}

function mockRawUsersTab(t) {
  // The Google provider returns the raw Users-tab row, passwordHash included.
  const records = new Map([[SECRET_RECORD.id, structuredClone(SECRET_RECORD)]]);
  const provider = GoogleSheetsRepository.prototype;
  t.mock.method(provider, 'findById', async (id) => structuredClone(records.get(id) || null));
  t.mock.method(provider, 'findOne', async (filter) => structuredClone(
    [...records.values()].find((user) => Object.entries(filter).every(([key, value]) => user[key] === value)) || null,
  ));
  t.mock.method(provider, 'list', async () => ({ items: structuredClone([...records.values()]), hasMore: false }));
  t.mock.method(provider, 'update', async (id, patch) => {
    const next = { ...records.get(id), ...structuredClone(patch) };
    records.set(id, next);
    return structuredClone(next);
  });
}

test('the shared deny list covers credentials but keeps ordinary fields', () => {
  for (const key of SECRET_KEYS) assert.equal(isSecretUserField(key), true, key);
  for (const key of ['email', 'name', 'passwordChangedAt', 'authVersion', 'themePreference', 'avatarPath', 'presenceState']) {
    assert.equal(isSecretUserField(key), false, key);
  }
  assertNoSecrets(safeUserRecord(SECRET_RECORD), 'safeUserRecord');
  assertNoSecrets(safeUserRecord({ ...SECRET_RECORD, password: SECRET_RECORD.passwordHash }), 'safeUserRecord with password');
  assert.ok(SECRET_RECORD.passwordHash, 'the input record is not mutated');
});

test('presentUser never returns passwordHash or other secrets', async () => {
  assertNoSecrets(await presentUser(structuredClone(SECRET_RECORD)), 'presentUser');
});

test('GET /users/me, PATCH /users/me and GET /auth/me never return passwordHash', async (t) => {
  mockRawUsersTab(t);

  let res = response();
  await getMyProfile({ user: { _id: SECRET_RECORD.id } }, res);
  assert.equal(res.statusCode, 200);
  assertNoSecrets(res.body.user, 'GET /users/me');

  res = response();
  await updateMyProfile({ user: { _id: SECRET_RECORD.id }, body: { name: 'Renamed user' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.user.name, 'Renamed user');
  assertNoSecrets(res.body.user, 'PATCH /users/me');

  res = response();
  await me({ user: structuredClone(SECRET_RECORD) }, res);
  assert.equal(res.statusCode, 200);
  assertNoSecrets(res.body.user, 'GET /auth/me');
});
