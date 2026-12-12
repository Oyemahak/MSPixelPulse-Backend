// src/features/testimonials/controllers/testimonial.controller.js
//
// Client testimonial submission and moderation.
//
// Storage: the existing "SiteContent" Google Sheets tab, kind "testimonial".
// No new tab and no new column is needed — every testimonial field lives in the
// existing `payload` JSON cell, exactly like the other SiteContent kinds.
//
// Publication rule (enforced here and nowhere else):
//   a testimonial is public only when it is approved by an administrator AND the
//   submitter gave explicit publication consent. Everything else is private.
//
// Every handler catches its own errors. A storage failure can never crash the
// function: public reads answer with an empty list, public writes and Admin
// requests answer with a clear 503.
import crypto from 'node:crypto';

import SiteContent, { TESTIMONIAL_CONTENT_KIND } from '../../../models/SiteContent.js';
import { cleanText } from '../../../lib/validation.js';
import { emitPortalEvent } from '../../../lib/portalEvents.js';

export const TESTIMONIAL_STATUSES = Object.freeze(['pending', 'approved', 'rejected', 'unpublished']);

export const TESTIMONIAL_CONSENT_STATEMENT =
  'MSPixelPulse may publish this testimonial with my name and business on its website and marketing';

export const TESTIMONIAL_LIMITS = Object.freeze({
  name: { min: 2, max: 120 },
  roleBusiness: { min: 2, max: 160 },
  project: { min: 0, max: 160 },
  text: { min: 20, max: 1200 },
});

const STORAGE_UNAVAILABLE = Object.freeze({
  code: 'TESTIMONIAL_STORAGE_UNAVAILABLE',
  message: 'Testimonial storage is not available right now. Nothing was changed.',
});

export const testimonialControllerInternals = {
  listRecords: () => SiteContent.find({ kind: TESTIMONIAL_CONTENT_KIND }).lean(),
  findRecord: (id) => SiteContent.findOne({ _id: id, kind: TESTIMONIAL_CONTENT_KIND }).lean(),
  createRecord: (record) => SiteContent.create(record),
  updateRecord: (id, patch) => SiteContent.findOneAndUpdate(
    { _id: id, kind: TESTIMONIAL_CONTENT_KIND },
    patch,
    { new: true },
  ).lean(),
  notifyAdmins: (record) => emitPortalEvent({
    type: 'testimonial_submitted',
    category: 'leads',
    title: 'New testimonial waiting for review',
    message: 'A client testimonial was submitted. It stays private until an Administrator approves it.',
    relatedEntityType: 'Testimonial',
    relatedEntityId: String(record?._id || record?.id || ''),
    actionUrl: '/admin/testimonials',
    targets: { admins: true },
    dedupeKey: `testimonial-in-app:${String(record?._id || record?.id || '')}`,
    operationalEmail: false,
  }),
};

function logFailure(scope, error) {
  console.error(`[testimonials] ${scope} failed:`, error?.code || error?.name || 'FAILED');
}

function plain(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function text(value) {
  return typeof value === 'string' ? value : '';
}

function isoString(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

function fieldsOf(source) {
  const value = plain(source);
  return {
    name: text(value.name),
    roleBusiness: text(value.roleBusiness),
    project: text(value.project),
    text: text(value.text),
  };
}

function statusOf(record) {
  const status = text(plain(record?.payload).status);
  return TESTIMONIAL_STATUSES.includes(status) ? status : 'pending';
}

function consentGranted(record) {
  return plain(plain(record?.payload).consent).granted === true;
}

/** The only definition of "public": approved, consented, published and not archived. */
export function isPublicTestimonial(record) {
  return Boolean(
    record &&
    record.kind === TESTIMONIAL_CONTENT_KIND &&
    record.published === true &&
    !record.archivedAt &&
    statusOf(record) === 'approved' &&
    consentGranted(record) &&
    fieldsOf(plain(record.payload).display).text,
  );
}

/** Minimal public shape: display fields only. No consent record, dates, status or original text. */
export function presentPublicTestimonial(record) {
  const display = fieldsOf(plain(record.payload).display);
  return {
    id: String(record._id || record.id || ''),
    name: display.name,
    roleBusiness: display.roleBusiness,
    project: display.project,
    text: display.text,
  };
}

export function presentAdminTestimonial(record) {
  const payload = plain(record?.payload);
  const consent = plain(payload.consent);
  return {
    id: String(record?._id || record?.id || ''),
    status: statusOf(record),
    published: isPublicTestimonial(record),
    consent: {
      granted: consent.granted === true,
      statement: text(consent.statement),
      grantedAt: isoString(consent.grantedAt),
    },
    submitted: fieldsOf(payload.submitted),
    display: fieldsOf(payload.display),
    submittedAt: isoString(payload.submittedAt || record?.createdAt),
    moderatedAt: isoString(payload.moderatedAt),
    updatedAt: isoString(record?.updatedAt),
  };
}

function newestFirst(left, right) {
  return Date.parse(right.submittedAt || 0) - Date.parse(left.submittedAt || 0);
}

function lengthError(label, value, { min, max }) {
  if (value.length < min) return `${label} must be at least ${min} characters.`;
  if (value.length > max) return `${label} must be ${max} characters or fewer.`;
  return '';
}

/**
 * Validate testimonial fields. Values are never silently truncated: a
 * testimonial that is too long is rejected so the stored words are exactly
 * what the person wrote.
 */
export function validateTestimonialFields(input = {}) {
  const source = plain(input);
  const raw = (key) => cleanText(source[key], TESTIMONIAL_LIMITS[key].max + 1);
  const fields = {
    name: raw('name'),
    roleBusiness: raw('roleBusiness'),
    project: raw('project'),
    text: raw('text'),
  };
  const error =
    lengthError('Name', fields.name, TESTIMONIAL_LIMITS.name) ||
    lengthError('Role or business', fields.roleBusiness, TESTIMONIAL_LIMITS.roleBusiness) ||
    lengthError('Project', fields.project, TESTIMONIAL_LIMITS.project) ||
    lengthError('Testimonial', fields.text, TESTIMONIAL_LIMITS.text);
  return { fields, error };
}

/* ---------------------------------------------------------
   Public
   --------------------------------------------------------- */

// GET /api/testimonials — approved and consented testimonials only.
export async function listPublicTestimonials(_req, res) {
  try {
    const records = await testimonialControllerInternals.listRecords();
    const items = (Array.isArray(records) ? records : [])
      .filter(isPublicTestimonial)
      .sort((left, right) => (
        Number(left.displayOrder ?? 999) - Number(right.displayOrder ?? 999) ||
        Date.parse(isoString(plain(right.payload).moderatedAt) || 0) - Date.parse(isoString(plain(left.payload).moderatedAt) || 0)
      ))
      .map(presentPublicTestimonial);
    return res.json({ items });
  } catch (error) {
    // Public pages must simply show no testimonial section when storage is down.
    logFailure('public list', error);
    return res.json({ items: [] });
  }
}

// POST /api/testimonials — stores a pending testimonial. Nothing is published here.
export async function submitTestimonial(req, res) {
  try {
    const body = plain(req.body);
    // Honeypot: answer like a success, store nothing.
    if (cleanText(body._hp, 200)) return res.status(201).json({ ok: true });

    const { fields, error } = validateTestimonialFields(body);
    if (error) return res.status(400).json({ error });
    if (body.consent !== true) {
      return res.status(400).json({
        error: 'Please confirm that MSPixelPulse may publish your testimonial before sending it.',
      });
    }

    const existing = await testimonialControllerInternals.listRecords();
    const duplicate = (Array.isArray(existing) ? existing : []).some((record) => {
      const submitted = fieldsOf(plain(record?.payload).submitted);
      return submitted.name === fields.name && submitted.text === fields.text;
    });
    if (duplicate) return res.status(200).json({ ok: true, duplicate: true });

    const now = new Date().toISOString();
    const record = await testimonialControllerInternals.createRecord({
      kind: TESTIMONIAL_CONTENT_KIND,
      key: `testimonial-${crypto.randomUUID()}`,
      title: fields.name,
      published: false,
      displayOrder: 999,
      archivedAt: null,
      payload: {
        status: 'pending',
        submitted: { ...fields },
        display: { ...fields },
        consent: { granted: true, statement: TESTIMONIAL_CONSENT_STATEMENT, grantedAt: now },
        submittedAt: now,
        moderatedAt: '',
        moderatedBy: '',
      },
    });

    try {
      await testimonialControllerInternals.notifyAdmins(record);
    } catch (notifyError) {
      // The in-app notice is supplementary; the testimonial is already saved.
      logFailure('admin notice', notifyError);
    }

    return res.status(201).json({ ok: true });
  } catch (error) {
    logFailure('submit', error);
    return res.status(503).json({
      error: 'Your testimonial could not be saved right now. Please try again later or email info@mspixelpulse.com.',
    });
  }
}

/* ---------------------------------------------------------
   Admin (mounted behind requireAuth + requireRole('admin'))
   --------------------------------------------------------- */

// GET /api/admin/testimonials
export async function listAdminTestimonials(_req, res) {
  try {
    const records = await testimonialControllerInternals.listRecords();
    const items = (Array.isArray(records) ? records : [])
      .filter((record) => record?.kind === TESTIMONIAL_CONTENT_KIND)
      .map(presentAdminTestimonial)
      .sort(newestFirst);
    const counts = Object.fromEntries(TESTIMONIAL_STATUSES.map((status) => [
      status,
      items.filter((item) => item.status === status).length,
    ]));
    return res.json({ items, counts, total: items.length });
  } catch (error) {
    logFailure('admin list', error);
    return res.status(503).json(STORAGE_UNAVAILABLE);
  }
}

// PATCH /api/admin/testimonials/:testimonialId
// Body: { status?: 'approved' | 'rejected' | 'unpublished' | 'pending', display?: { name, roleBusiness, project, text } }
export async function updateAdminTestimonial(req, res) {
  try {
    const body = plain(req.body);
    const hasStatus = 'status' in body;
    const hasDisplay = 'display' in body;
    if (!hasStatus && !hasDisplay) {
      return res.status(400).json({ message: 'Send a status or display fields to update.' });
    }
    if (hasStatus && !TESTIMONIAL_STATUSES.includes(body.status)) {
      return res.status(400).json({ message: 'Invalid testimonial status.' });
    }

    let display = null;
    if (hasDisplay) {
      const validated = validateTestimonialFields(body.display);
      if (validated.error) return res.status(400).json({ message: validated.error });
      display = validated.fields;
    }

    const id = cleanText(req.params?.testimonialId, 120);
    const current = id ? await testimonialControllerInternals.findRecord(id) : null;
    if (!current) return res.status(404).json({ message: 'Testimonial not found.' });

    const payload = plain(current.payload);
    const status = hasStatus ? body.status : statusOf(current);
    if (status === 'approved' && !consentGranted(current)) {
      return res.status(409).json({
        message: 'This testimonial has no recorded publication consent, so it cannot be published.',
      });
    }

    const nextDisplay = display || fieldsOf(payload.display);
    const nextPayload = {
      ...payload,
      status,
      display: nextDisplay,
      ...(hasStatus ? {
        moderatedAt: new Date().toISOString(),
        moderatedBy: String(req.user?._id || req.user?.id || ''),
      } : {}),
    };
    const updated = await testimonialControllerInternals.updateRecord(id, {
      title: nextDisplay.name || current.title,
      published: status === 'approved' && consentGranted(current),
      payload: nextPayload,
    });
    if (!updated) return res.status(404).json({ message: 'Testimonial not found.' });

    return res.json({ item: presentAdminTestimonial(updated) });
  } catch (error) {
    logFailure('admin update', error);
    return res.status(503).json(STORAGE_UNAVAILABLE);
  }
}
