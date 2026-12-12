import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuditGuards } from './guards.js';

test('a host cannot be audited again during its cooldown', () => {
  let time = 1_000_000;
  const guards = createAuditGuards({ cooldownMs: 20_000, now: () => time });
  const first = guards.acquire('example.com');
  assert.equal(first.ok, true);
  first.release();
  const second = guards.acquire('WWW.Example.com');
  assert.deepEqual(second, { ok: false, code: 'cooldown', retryAfterSeconds: 20 });
  time += 12_500;
  assert.equal(guards.acquire('example.com').retryAfterSeconds, 8);
  time += 7_500;
  assert.equal(guards.acquire('example.com').ok, true);
  assert.equal(guards.acquire('other.example.org').ok, true, 'other hosts are unaffected');
});

test('concurrent audits are capped and released slots are reusable', () => {
  const guards = createAuditGuards({ maxConcurrent: 2, cooldownMs: 0 });
  const a = guards.acquire('a.example.org');
  const b = guards.acquire('b.example.org');
  assert.equal(a.ok && b.ok, true);
  assert.deepEqual(guards.acquire('c.example.org'), { ok: false, code: 'busy', retryAfterSeconds: 10 });
  a.release();
  a.release(); // releasing twice must not free a second slot
  assert.equal(guards.acquire('c.example.org').ok, true);
  assert.equal(guards.acquire('d.example.org').ok, false);
  assert.equal(guards.stats().running, 2);
});

test('a refused audit does not start a cooldown for that host', () => {
  const guards = createAuditGuards({ maxConcurrent: 1, cooldownMs: 60_000 });
  const a = guards.acquire('a.example.org');
  assert.equal(guards.acquire('b.example.org').code, 'busy');
  a.release();
  assert.equal(guards.acquire('b.example.org').ok, true);
});

test('the host table is bounded', () => {
  let time = 0;
  const guards = createAuditGuards({ maxConcurrent: 1_000_000, cooldownMs: 60_000, maxHosts: 100, now: () => time });
  for (let index = 0; index < 500; index += 1) { time += 1; guards.acquire(`h${index}.example.org`).release(); }
  assert.ok(guards.stats().trackedHosts <= 101);
});
