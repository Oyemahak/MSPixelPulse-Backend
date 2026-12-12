import test from 'node:test';
import assert from 'node:assert/strict';

import { sheetsInternals } from '../../../google/sheets.js';
import { providerModelInternals } from '../../../providers/providerModel.js';
import {
  TESTIMONIAL_CONSENT_STATEMENT,
  TESTIMONIAL_LIMITS,
  isPublicTestimonial,
  listAdminTestimonials,
  listPublicTestimonials,
  presentAdminTestimonial,
  presentPublicTestimonial,
  submitTestimonial,
  testimonialControllerInternals,
  updateAdminTestimonial,
  validateTestimonialFields,
} from './testimonial.controller.js';

// Synthetic fixtures only. No real client, business or testimonial text.
const validBody = {
  name: 'Example Person',
  roleBusiness: 'Owner, Example Bakery',
  project: 'Example website rebuild',
  text: 'This is a synthetic testimonial used only by the automated tests.',
  consent: true,
};

function fakeResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function record(overrides = {}, payloadOverrides = {}) {
  const fields = { name: 'Example Person', roleBusiness: 'Owner, Example Bakery', project: '', text: 'Synthetic approved testimonial text for tests.' };
  return {
    _id: 'testimonial-1',
    id: 'testimonial-1',
    kind: 'testimonial',
    key: 'testimonial-abc',
    title: fields.name,
    published: true,
    archivedAt: '',
    displayOrder: 999,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    ...overrides,
    payload: {
      status: 'approved',
      submitted: { ...fields },
      display: { ...fields },
      consent: { granted: true, statement: TESTIMONIAL_CONSENT_STATEMENT, grantedAt: '2026-12-01T10:00:00.000Z' },
      submittedAt: '2026-12-01T10:00:00.000Z',
      moderatedAt: '2026-12-02T10:00:00.000Z',
      moderatedBy: 'admin-1',
      ...payloadOverrides,
    },
  };
}

/** Replace storage with an in-memory list for one test and restore it afterwards. */
async function withStore(initial, run) {
  const previous = { ...testimonialControllerInternals };
  const store = initial.map((item) => structuredClone(item));
  const calls = { create: 0, update: 0, notify: 0 };
  testimonialControllerInternals.listRecords = async () => store.map((item) => structuredClone(item));
  testimonialControllerInternals.findRecord = async (id) => structuredClone(store.find((item) => item._id === id) || null);
  testimonialControllerInternals.createRecord = async (input) => {
    calls.create += 1;
    const created = { ...structuredClone(input), _id: `testimonial-${store.length + 1}`, id: `testimonial-${store.length + 1}`, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    store.push(created);
    return created;
  };
  testimonialControllerInternals.updateRecord = async (id, patch) => {
    calls.update += 1;
    const index = store.findIndex((item) => item._id === id);
    if (index < 0) return null;
    store[index] = { ...store[index], ...structuredClone(patch) };
    return structuredClone(store[index]);
  };
  testimonialControllerInternals.notifyAdmins = async () => { calls.notify += 1; };
  try {
    await run({ store, calls });
  } finally {
    Object.assign(testimonialControllerInternals, previous);
  }
}

test('testimonial validation enforces required fields and length limits without truncating', () => {
  assert.equal(validateTestimonialFields(validBody).error, '');
  assert.match(validateTestimonialFields({ ...validBody, name: ' ' }).error, /Name must be at least/);
  assert.match(validateTestimonialFields({ ...validBody, roleBusiness: '' }).error, /Role or business must be at least/);
  assert.match(validateTestimonialFields({ ...validBody, text: 'Too short' }).error, /Testimonial must be at least/);
  assert.match(
    validateTestimonialFields({ ...validBody, text: 'a'.repeat(TESTIMONIAL_LIMITS.text.max + 1) }).error,
    /Testimonial must be 1200 characters or fewer/,
  );
  assert.equal(validateTestimonialFields({ ...validBody, text: 'a'.repeat(TESTIMONIAL_LIMITS.text.max) }).error, '');
  // The project is optional.
  assert.equal(validateTestimonialFields({ ...validBody, project: undefined }).error, '');
  // Non-object input never throws.
  assert.match(validateTestimonialFields(null).error, /Name/);
  assert.match(validateTestimonialFields('text').error, /Name/);
});

test('a valid submission is stored as pending, unpublished, with the consent record', async () => {
  await withStore([], async ({ store, calls }) => {
    const res = fakeResponse();
    await submitTestimonial({ body: validBody }, res);
    assert.equal(res.statusCode, 201);
    assert.deepEqual(res.body, { ok: true });
    assert.equal(calls.create, 1);
    assert.equal(calls.notify, 1);
    const saved = store[0];
    assert.equal(saved.kind, 'testimonial');
    assert.equal(saved.published, false);
    assert.equal(saved.payload.status, 'pending');
    assert.deepEqual(saved.payload.consent.granted, true);
    assert.equal(saved.payload.consent.statement, TESTIMONIAL_CONSENT_STATEMENT);
    assert.deepEqual(saved.payload.submitted, {
      name: validBody.name, roleBusiness: validBody.roleBusiness, project: validBody.project, text: validBody.text,
    });
    assert.equal(isPublicTestimonial(saved), false);
  });
});

test('a submission without explicit consent is rejected and not stored', async () => {
  for (const consent of [undefined, false, 'true', 1, 'on']) {
    await withStore([], async ({ calls }) => {
      const res = fakeResponse();
      await submitTestimonial({ body: { ...validBody, consent } }, res);
      assert.equal(res.statusCode, 400, `consent=${String(consent)}`);
      assert.equal(calls.create, 0);
    });
  }
});

test('honeypot, invalid and duplicate submissions are not stored', async () => {
  await withStore([], async ({ calls }) => {
    const honeypot = fakeResponse();
    await submitTestimonial({ body: { ...validBody, _hp: 'bot' } }, honeypot);
    assert.equal(honeypot.statusCode, 201);
    assert.equal(calls.create, 0);

    const invalid = fakeResponse();
    await submitTestimonial({ body: { ...validBody, text: 'short' } }, invalid);
    assert.equal(invalid.statusCode, 400);
    assert.equal(calls.create, 0);

    const empty = fakeResponse();
    await submitTestimonial({ body: undefined }, empty);
    assert.equal(empty.statusCode, 400);

    const first = fakeResponse();
    await submitTestimonial({ body: validBody }, first);
    const second = fakeResponse();
    await submitTestimonial({ body: validBody }, second);
    assert.equal(first.statusCode, 201);
    assert.equal(second.statusCode, 200);
    assert.equal(second.body.duplicate, true);
    assert.equal(calls.create, 1);
  });
});

test('a submitted rating or publication flag is ignored', async () => {
  await withStore([], async ({ store }) => {
    const res = fakeResponse();
    await submitTestimonial({ body: { ...validBody, rating: 5, published: true, status: 'approved', payload: { status: 'approved' } } }, res);
    assert.equal(res.statusCode, 201);
    assert.equal(store[0].published, false);
    assert.equal(store[0].payload.status, 'pending');
    assert.equal(JSON.stringify(store[0]).includes('rating'), false);
  });
});

test('public list returns approved and consented testimonials only, with minimal fields', async () => {
  const fixtures = [
    record({ _id: 'approved' }),
    record({ _id: 'pending', published: false }, { status: 'pending' }),
    record({ _id: 'rejected', published: false }, { status: 'rejected' }),
    record({ _id: 'unpublished', published: false }, { status: 'unpublished' }),
    // Defence in depth: each of these has one inconsistent flag and must still stay private.
    record({ _id: 'published-flag-but-pending', published: true }, { status: 'pending' }),
    record({ _id: 'approved-but-unpublished-flag', published: false }, { status: 'approved' }),
    record({ _id: 'approved-without-consent' }, { consent: { granted: false } }),
    record({ _id: 'approved-consent-string' }, { consent: { granted: 'true' } }),
    record({ _id: 'approved-missing-consent' }, { consent: undefined }),
    record({ _id: 'approved-archived', archivedAt: '2026-12-03T00:00:00.000Z' }),
    record({ _id: 'approved-empty-text' }, { display: { name: 'Example Person', roleBusiness: 'Example', project: '', text: '' } }),
    record({ _id: 'other-kind', kind: 'proof' }),
    { ...record({ _id: 'broken-payload' }), payload: 'not-an-object' },
  ];
  await withStore(fixtures, async () => {
    const res = fakeResponse();
    await listPublicTestimonials({}, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.items.map((item) => item.id), ['approved']);
    assert.deepEqual(Object.keys(res.body.items[0]).sort(), ['id', 'name', 'project', 'roleBusiness', 'text']);
    const serialized = JSON.stringify(res.body);
    for (const privateKey of ['consent', 'submitted', 'status', 'moderatedBy', 'grantedAt', 'createdAt']) {
      assert.equal(serialized.includes(privateKey), false, `public response leaked ${privateKey}`);
    }
  });
});

test('public list shows the edited display text, never the original submission', () => {
  const edited = record({}, {
    submitted: { name: 'Example Person', roleBusiness: 'Owner', project: '', text: 'Original synthetic words with a tpyo.' },
    display: { name: 'Example Person', roleBusiness: 'Owner', project: '', text: 'Original synthetic words with a typo fixed.' },
  });
  assert.equal(presentPublicTestimonial(edited).text, 'Original synthetic words with a typo fixed.');
});

test('storage failures never throw: public list is empty, submit and Admin answer 503', async () => {
  const previous = { ...testimonialControllerInternals };
  const failure = async () => { const error = new Error('tab missing'); error.code = 'GOOGLE_SHEET_TABS_MISSING'; throw error; };
  Object.assign(testimonialControllerInternals, { listRecords: failure, findRecord: failure, createRecord: failure, updateRecord: failure });
  try {
    const publicList = fakeResponse();
    await listPublicTestimonials({}, publicList);
    assert.equal(publicList.statusCode, 200);
    assert.deepEqual(publicList.body, { items: [] });

    const submit = fakeResponse();
    await submitTestimonial({ body: validBody }, submit);
    assert.equal(submit.statusCode, 503);
    assert.match(submit.body.error, /could not be saved/);

    const adminList = fakeResponse();
    await listAdminTestimonials({}, adminList);
    assert.equal(adminList.statusCode, 503);
    assert.equal(adminList.body.code, 'TESTIMONIAL_STORAGE_UNAVAILABLE');

    const adminUpdate = fakeResponse();
    await updateAdminTestimonial({ params: { testimonialId: 'testimonial-1' }, body: { status: 'approved' } }, adminUpdate);
    assert.equal(adminUpdate.statusCode, 503);
    assert.equal(adminUpdate.body.code, 'TESTIMONIAL_STORAGE_UNAVAILABLE');
  } finally {
    Object.assign(testimonialControllerInternals, previous);
  }
});

test('a failed Admin notice does not fail an already saved submission', async () => {
  await withStore([], async ({ calls }) => {
    testimonialControllerInternals.notifyAdmins = async () => { throw new Error('notifications down'); };
    const res = fakeResponse();
    await submitTestimonial({ body: validBody }, res);
    assert.equal(res.statusCode, 201);
    assert.equal(calls.create, 1);
  });
});

test('Admin moderation: approve publishes, reject and unpublish hide, edits are validated', async () => {
  const pending = record({ _id: 'testimonial-1', id: 'testimonial-1', published: false }, { status: 'pending', moderatedAt: '', moderatedBy: '' });
  await withStore([pending], async ({ store }) => {
    const request = (body, id = 'testimonial-1') => ({ params: { testimonialId: id }, body, user: { _id: 'admin-1' } });

    const invalidStatus = fakeResponse();
    await updateAdminTestimonial(request({ status: 'live' }), invalidStatus);
    assert.equal(invalidStatus.statusCode, 400);

    const emptyBody = fakeResponse();
    await updateAdminTestimonial(request({}), emptyBody);
    assert.equal(emptyBody.statusCode, 400);

    const missing = fakeResponse();
    await updateAdminTestimonial(request({ status: 'approved' }, 'does-not-exist'), missing);
    assert.equal(missing.statusCode, 404);

    const approved = fakeResponse();
    await updateAdminTestimonial(request({ status: 'approved' }), approved);
    assert.equal(approved.statusCode, 200);
    assert.equal(approved.body.item.status, 'approved');
    assert.equal(approved.body.item.published, true);
    assert.equal(store[0].published, true);
    assert.equal(store[0].payload.moderatedBy, 'admin-1');
    assert.equal(isPublicTestimonial(store[0]), true);

    const badEdit = fakeResponse();
    await updateAdminTestimonial(request({ display: { name: 'Example Person', roleBusiness: 'Owner', text: 'short' } }), badEdit);
    assert.equal(badEdit.statusCode, 400);

    const edit = fakeResponse();
    await updateAdminTestimonial(request({ display: { name: 'Example P.', roleBusiness: 'Owner, Example Bakery', project: '', text: 'Edited synthetic display text for the tests.' } }), edit);
    assert.equal(edit.statusCode, 200);
    assert.equal(edit.body.item.display.name, 'Example P.');
    // The original submission is kept as the audit record.
    assert.equal(edit.body.item.submitted.name, 'Example Person');
    assert.equal(edit.body.item.published, true);

    const unpublished = fakeResponse();
    await updateAdminTestimonial(request({ status: 'unpublished' }), unpublished);
    assert.equal(unpublished.body.item.published, false);
    assert.equal(store[0].published, false);
    assert.equal(isPublicTestimonial(store[0]), false);

    const rejected = fakeResponse();
    await updateAdminTestimonial(request({ status: 'rejected' }), rejected);
    assert.equal(rejected.body.item.status, 'rejected');
    assert.equal(store[0].published, false);
  });
});

test('a testimonial without recorded consent can never be approved', async () => {
  const noConsent = record({ _id: 'testimonial-1', published: false }, { status: 'pending', consent: { granted: false } });
  await withStore([noConsent], async ({ store, calls }) => {
    const res = fakeResponse();
    await updateAdminTestimonial({ params: { testimonialId: 'testimonial-1' }, body: { status: 'approved' } }, res);
    assert.equal(res.statusCode, 409);
    assert.equal(calls.update, 0);
    assert.equal(store[0].published, false);
  });
});

test('Admin list includes every status with counts, newest first', async () => {
  const fixtures = [
    record({ _id: 'a' }, { submittedAt: '2026-12-01T10:00:00.000Z' }),
    record({ _id: 'b', published: false }, { status: 'pending', submittedAt: '2026-12-05T10:00:00.000Z' }),
    record({ _id: 'c', published: false }, { status: 'rejected', submittedAt: '2026-12-03T10:00:00.000Z' }),
  ];
  await withStore(fixtures, async () => {
    const res = fakeResponse();
    await listAdminTestimonials({}, res);
    assert.deepEqual(res.body.items.map((item) => item.id), ['b', 'c', 'a']);
    assert.deepEqual(res.body.counts, { pending: 1, approved: 1, rejected: 1, unpublished: 0 });
    assert.equal(res.body.total, 3);
  });
});

// What the Google Sheets provider does to a record on the way to a cell and back:
// every top-level value becomes text (objects become JSON), then booleans, JSON
// and ISO dates are restored on read.
function throughSheetCells(stored) {
  const cells = Object.fromEntries(Object.entries(stored).map(([key, value]) => [
    key,
    sheetsInternals.parsedCellValue(sheetsInternals.stableCellValue(value)),
  ]));
  return providerModelInternals.hydrateDates(cells);
}

test('the publication rule survives the Google Sheets cell round trip', async () => {
  await withStore([], async ({ store }) => {
    await submitTestimonial({ body: validBody }, fakeResponse());
    const pending = throughSheetCells(store[0]);
    assert.equal(pending.published, false);
    assert.equal(pending.archivedAt, '');
    assert.equal(pending.payload.consent.granted, true);
    assert.equal(isPublicTestimonial(pending), false);
    assert.equal(presentAdminTestimonial(pending).status, 'pending');
    assert.match(presentAdminTestimonial(pending).consent.grantedAt, /^\d{4}-\d{2}-\d{2}T/);

    await updateAdminTestimonial({ params: { testimonialId: store[0]._id }, body: { status: 'approved' }, user: { _id: 'admin-1' } }, fakeResponse());
    const approved = throughSheetCells(store[0]);
    assert.equal(approved.published, true);
    assert.equal(isPublicTestimonial(approved), true);
    assert.deepEqual(presentPublicTestimonial(approved), {
      id: store[0]._id,
      name: validBody.name,
      roleBusiness: validBody.roleBusiness,
      project: validBody.project,
      text: validBody.text,
    });
  });
});
