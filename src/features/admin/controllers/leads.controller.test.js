import test from 'node:test';
import assert from 'node:assert/strict';

import { LEAD_STATUSES } from '../../../models/Lead.js';
import { GoogleSheetsRepository } from '../../../google/sheets.js';
import { adminControllerInternals, listLeads, updateLead } from './admin.controller.js';

function fakeResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

async function withLeadStorage(overrides, run) {
  const previous = { ...adminControllerInternals };
  const calls = [];
  adminControllerInternals.updateLeadRecord = async (leadId, patch) => {
    calls.push({ leadId, patch });
    return { _id: leadId, ...patch };
  };
  Object.assign(adminControllerInternals, overrides);
  try {
    await run(calls);
  } finally {
    Object.assign(adminControllerInternals, previous);
  }
}

async function patchLead(body, leadId = 'lead-1') {
  const res = fakeResponse();
  let forwarded = null;
  await updateLead({ params: { leadId }, body }, res, (error) => { forwarded = error; });
  return { res, forwarded };
}

test('lead statuses keep every stored legacy value and add the free-demo pipeline', () => {
  for (const legacy of ['new', 'contacted', 'qualified', 'completed', 'spam', 'archived']) {
    assert.ok(LEAD_STATUSES.includes(legacy), `legacy status ${legacy} must stay valid`);
  }
  for (const added of [
    'under-review', 'demo-in-progress', 'demo-ready', 'preview-shared',
    'consultation-requested', 'proposal-sent', 'converted',
  ]) {
    assert.ok(LEAD_STATUSES.includes(added), `pipeline status ${added} is missing`);
  }
  assert.equal(new Set(LEAD_STATUSES).size, LEAD_STATUSES.length);
});

test('a status-only update writes exactly the status and nothing else', async () => {
  await withLeadStorage({}, async (calls) => {
    for (const status of LEAD_STATUSES) {
      const { res } = await patchLead({ status });
      assert.equal(res.statusCode, 200, status);
    }
    assert.equal(calls.length, LEAD_STATUSES.length);
    for (const call of calls) assert.deepEqual(Object.keys(call.patch), ['status']);
  });
});

test('invalid lead updates are rejected before storage is touched', async () => {
  await withLeadStorage({}, async (calls) => {
    const invalid = [
      {},
      { status: 'won' },
      { status: '' },
      { status: 'Qualified' },
      { notes: 'Only notes' },
      { nextFollowUpAt: '2026-12-20' },
      { notes: 42, nextFollowUpAt: '' },
      { notes: 'x'.repeat(4001), nextFollowUpAt: '' },
      { notes: 'ok', nextFollowUpAt: 'tomorrow' },
      { notes: 'ok', nextFollowUpAt: '2026-02-30' },
      { notes: 'ok', nextFollowUpAt: '20/12/2026' },
      { status: 'won', notes: 'ok', nextFollowUpAt: '' },
    ];
    for (const body of invalid) {
      const { res } = await patchLead(body);
      assert.equal(res.statusCode, 400, JSON.stringify(body).slice(0, 80));
    }
    const missingBody = fakeResponse();
    await updateLead({ params: { leadId: 'lead-1' } }, missingBody, () => {});
    assert.equal(missingBody.statusCode, 400);
    assert.equal(calls.length, 0);
  });
});

test('follow-up fields are always written together, in a fixed order', async () => {
  await withLeadStorage({}, async (calls) => {
    const saved = await patchLead({ nextFollowUpAt: '2026-12-20T15:30:00.000Z', notes: '  Call back after the holidays.  ' });
    assert.equal(saved.res.statusCode, 200);
    assert.deepEqual(Object.keys(calls[0].patch), ['notes', 'nextFollowUpAt']);
    assert.deepEqual(calls[0].patch, { notes: 'Call back after the holidays.', nextFollowUpAt: '2026-12-20' });

    const cleared = await patchLead({ notes: '', nextFollowUpAt: '' });
    assert.equal(cleared.res.statusCode, 200);
    assert.deepEqual(calls[1].patch, { notes: '', nextFollowUpAt: '' });

    const combined = await patchLead({ nextFollowUpAt: '2027-01-05', status: 'proposal-sent', notes: 'Sent the proposal.' });
    assert.equal(combined.res.statusCode, 200);
    assert.deepEqual(Object.keys(calls[2].patch), ['status', 'notes', 'nextFollowUpAt']);
  });
});

test('a missing lead answers 404 and a storage failure reaches the error handler', async () => {
  await withLeadStorage({ updateLeadRecord: async () => null }, async () => {
    const { res } = await patchLead({ status: 'qualified' });
    assert.equal(res.statusCode, 404);
  });
  const failure = Object.assign(new Error('sheet write failed'), { status: 503 });
  await withLeadStorage({ updateLeadRecord: async () => { throw failure; } }, async () => {
    const { res, forwarded } = await patchLead({ notes: 'x', nextFollowUpAt: '' });
    assert.equal(forwarded, failure);
    assert.equal(res.body, null);
  });
});

test('lead list reports the real total and says when it is truncated', async () => {
  const leads = Array.from({ length: 300 }, (_, index) => ({ _id: `lead-${index}` }));
  await withLeadStorage({ findLeads: async () => leads }, async () => {
    const list = async (query) => {
      const res = fakeResponse();
      await listLeads({ query }, res, (error) => { throw error; });
      return res.body;
    };
    const byDefault = await list({});
    assert.equal(byDefault.leads.length, 250);
    assert.deepEqual(
      { total: byDefault.total, returned: byDefault.returned, limit: byDefault.limit, truncated: byDefault.truncated },
      { total: 300, returned: 250, limit: 250, truncated: true },
    );
    const raised = await list({ limit: '1000' });
    assert.equal(raised.leads.length, 300);
    assert.equal(raised.truncated, false);
    assert.equal((await list({ limit: '999999' })).limit, 1000);
    assert.equal((await list({ limit: '-5' })).limit, 250);
    assert.equal((await list({ limit: 'abc' })).limit, 250);
  });
});

/* ---------------------------------------------------------------------------
   Storage contract evidence for the optional follow-up columns.

   Runs the real GoogleSheetsRepository against an in-memory sheet to show how
   the provider treats a record key that has no column yet.
   --------------------------------------------------------------------------- */

function columnIndex(letters) {
  return [...letters].reduce((total, letter) => total * 26 + (letter.charCodeAt(0) - 64), 0) - 1;
}

function fakeLeadsSheet(rows) {
  const writes = [];
  const values = {
    async get() {
      return { data: { values: rows.map((row) => [...row]) } };
    },
    async update({ range, requestBody }) {
      const match = range.match(/!([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
      const rowIndex = Number(match[2]) - 1;
      const start = columnIndex(match[1]);
      writes.push({ operation: 'update', row: rowIndex + 1, columns: requestBody.values[0].length });
      while (rows.length <= rowIndex) rows.push([]);
      requestBody.values[0].forEach((value, offset) => { rows[rowIndex][start + offset] = value; });
      return { data: {} };
    },
    async append({ requestBody }) {
      for (const row of requestBody.values) {
        writes.push({ operation: 'append', row: rows.length + 1, columns: row.length });
        rows.push([...row]);
      }
      return { data: {} };
    },
  };
  return { values, writes };
}

test('storage contract: follow-up columns are appended only when an administrator saves them', async () => {
  const headers = ['id', 'createdAt', 'updatedAt', 'name', 'email', 'message', 'status'];
  const rows = [
    [...headers],
    ['lead-1', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'Example One', 'one@example.com', 'First synthetic message', 'new'],
    ['lead-2', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z', 'Example Two', 'two@example.com', 'Second synthetic message', 'contacted'],
  ];
  const sheet = fakeLeadsSheet(rows);
  const repository = new GoogleSheetsRepository('Leads', { spreadsheet: 'synthetic-test-spreadsheet' });
  repository.valuesApi = async () => sheet.values;

  // 1. A new public lead (no follow-up keys) does not change the header row.
  await repository.create({ id: 'lead-3', name: 'Example Three', email: 'three@example.com', message: 'Third synthetic message', status: 'new' });
  assert.deepEqual(rows[0], headers);

  // 2. A status-only update does not change the header row either.
  await repository.update('lead-1', { status: 'under-review' });
  assert.deepEqual(rows[0], headers);
  assert.equal(sheet.writes.filter((write) => write.row === 1).length, 0);

  // 3. The first follow-up save appends exactly two headers at the end, in order.
  await repository.update('lead-2', { notes: 'Call back in January.', nextFollowUpAt: '2027-01-05' });
  assert.deepEqual(rows[0], [...headers, 'notes', 'nextFollowUpAt']);
  assert.equal(sheet.writes.filter((write) => write.row === 1).length, 1);

  // 4. Existing columns keep their position and other rows are not rewritten.
  assert.deepEqual(rows[1].slice(0, 7), ['lead-1', '2026-12-01T00:00:00.000Z', rows[1][2], 'Example One', 'one@example.com', 'First synthetic message', 'under-review']);
  assert.equal(rows[1].length, 7);
  assert.equal(rows[3].length, 7);

  // 5. Rows without the new cells read back as empty text, and the saved lead round-trips.
  const untouched = await repository.findById('lead-1', { fresh: true });
  assert.equal(untouched.notes, '');
  assert.equal(untouched.nextFollowUpAt, '');
  assert.equal(untouched.message, 'First synthetic message');
  const saved = await repository.findById('lead-2', { fresh: true });
  assert.equal(saved.notes, 'Call back in January.');
  assert.equal(saved.nextFollowUpAt, '2027-01-05');
  assert.equal(saved.status, 'contacted');

  // 6. A later save reuses the columns: no second header write.
  await repository.update('lead-1', { notes: '', nextFollowUpAt: '2027-02-01' });
  assert.deepEqual(rows[0], [...headers, 'notes', 'nextFollowUpAt']);
  assert.equal(sheet.writes.filter((write) => write.row === 1).length, 1);
});
