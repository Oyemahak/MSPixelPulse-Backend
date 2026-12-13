import test from 'node:test';
import assert from 'node:assert/strict';

import { GoogleSheetsRepository } from '../../google/sheets.js';
import { me } from '../auth/controllers/auth.controller.js';
import {
  cleanProfilePatch,
  getMyProfile,
  updateMyProfile,
} from './controllers/profile.controller.js';

function response() {
  return {
    statusCode: 200,
    status(value) { this.statusCode = value; return this; },
    json(body) { this.body = body; return this; },
  };
}

function mockUsers(t, initial) {
  const records = new Map(initial.map((user) => [user.id, structuredClone(user)]));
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
  return records;
}

test('a valid themePreference in the profile patch records when the user chose it', () => {
  const before = Date.now();
  const patch = cleanProfilePatch({ themePreference: 'light' });
  assert.equal(patch.themePreference, 'light');
  assert.ok(patch.themePreferenceSetAt, 'themePreferenceSetAt is set');
  const at = Date.parse(patch.themePreferenceSetAt);
  assert.ok(at >= before && at <= Date.now() + 1000, 'themePreferenceSetAt is now');
});

test('no themePreferenceSetAt without a valid themePreference, and clients cannot set it directly', () => {
  assert.equal('themePreferenceSetAt' in cleanProfilePatch({ name: 'Someone' }), false);
  assert.equal('themePreferenceSetAt' in cleanProfilePatch({ themePreference: 'sepia' }), false);
  assert.equal('themePreferenceSetAt' in cleanProfilePatch({ themePreference: '' }), false);
  assert.equal(
    'themePreferenceSetAt' in cleanProfilePatch({ themePreferenceSetAt: '2020-01-01T00:00:00.000Z' }),
    false,
  );
  const patch = cleanProfilePatch({ themePreference: 'dark', themePreferenceSetAt: '2020-01-01T00:00:00.000Z' });
  assert.notEqual(patch.themePreferenceSetAt, '2020-01-01T00:00:00.000Z');
});

test('PATCH /users/me stores themePreferenceSetAt and /users/me and /auth/me return it', async (t) => {
  const records = mockUsers(t, [{
    id: 'theme-user',
    email: 'theme-user@example.test',
    name: 'Theme user',
    role: 'client',
    status: 'active',
    themePreference: 'dark',
  }]);

  // Before any choice: the default theme comes back without a SetAt.
  let res = response();
  await getMyProfile({ user: { _id: 'theme-user' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.user.themePreference, 'dark');
  assert.ok(!res.body.user.themePreferenceSetAt, 'no SetAt before a choice');

  // Updating another field does not mark the default as chosen.
  res = response();
  await updateMyProfile({ user: { _id: 'theme-user' }, body: { name: 'Theme user two' } }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(!res.body.user.themePreferenceSetAt, 'other fields leave SetAt empty');

  // The user's own theme choice records the time.
  res = response();
  await updateMyProfile({ user: { _id: 'theme-user' }, body: { themePreference: 'light' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.user.themePreference, 'light');
  assert.ok(res.body.user.themePreferenceSetAt, 'updateMe response includes SetAt');
  // Stored as an ISO string; the response may carry it as a Date. Same JSON.
  assert.equal(
    new Date(records.get('theme-user').themePreferenceSetAt).toISOString(),
    new Date(res.body.user.themePreferenceSetAt).toISOString(),
  );
  assert.equal(
    JSON.parse(JSON.stringify(res.body)).user.themePreferenceSetAt,
    records.get('theme-user').themePreferenceSetAt,
  );

  res = response();
  await getMyProfile({ user: { _id: 'theme-user' } }, res);
  assert.equal(res.body.user.themePreference, 'light');
  assert.ok(res.body.user.themePreferenceSetAt, 'GET /users/me includes SetAt');

  res = response();
  await me({ user: structuredClone(records.get('theme-user')) }, res);
  assert.equal(res.body.user.themePreference, 'light');
  assert.ok(res.body.user.themePreferenceSetAt, 'GET /auth/me includes SetAt');
});
