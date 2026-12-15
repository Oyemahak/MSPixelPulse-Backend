// src/features/leads/contactFields.js
//
// Parsing and validation for the public contact form (POST /api/contact).
// A visitor can reach us with only an email OR only a phone number; name and
// message are optional. Everything here is plain text: nothing is trusted as
// HTML, every value is length-capped, and nothing is logged.

import { cleanPublicUrl, cleanText, isValidEmail, normalizeEmail } from "../../lib/validation.js";

export const PREFERRED_CONTACT_METHODS = Object.freeze(["email", "phone", "text"]);

export const PREFERRED_CONTACT_LABELS = Object.freeze({
  email: "Email",
  phone: "Phone call",
  text: "Text message",
});

export const ATTRIBUTION_FIELDS = Object.freeze([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "gclid",
]);

export const CONTACT_MAX_LENGTHS = Object.freeze({
  inquiryType: 80,
  name: 120,
  email: 254,
  message: 12000,
  phone: 80,
  businessName: 180,
  service: 180,
  package: 120,
  interestLabel: 160,
  source: 120,
  sourceTitle: 200,
  sourceSlug: 200,
  landingPage: 500,
  referrer: 500,
  attribution: 200,
});

const PHONE_ALLOWED = /^\+?[0-9\s().\-]+$/;
const PHONE_MIN_DIGITS = 7;
const PHONE_MAX_DIGITS = 15;

/**
 * Phone numbers: digits, spaces and + ( ) - . only, a "+" only at the start,
 * 7 to 15 digits. Returns the normalized display form (digit groups joined by
 * single spaces, leading "+" kept), "" when absent, or null when invalid.
 * "(416) 555-0100" -> "416 555 0100"; "+1 416.555.0100" -> "+1 416 555 0100".
 */
export function normalizePhone(value) {
  const raw = cleanText(value, CONTACT_MAX_LENGTHS.phone);
  if (!raw) return "";
  if (!PHONE_ALLOWED.test(raw)) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < PHONE_MIN_DIGITS || digits.length > PHONE_MAX_DIGITS) return null;
  const groups = raw.match(/\d+/g) || [];
  return `${raw.startsWith("+") ? "+" : ""}${groups.join(" ")}`;
}

const UNVERIFIED_PHONE_MAX_LENGTH = 40;

/**
 * A phone kept "as entered" next to a valid email: only digits, spaces,
 * + ( ) - . # x and the word "ext" survive; whitespace is collapsed and the
 * result capped at 40 characters. Returns "" when no digit is left.
 * "416-555-0100 ext. 5" -> "416-555-0100 ext 5".
 */
export function phoneAsEntered(value) {
  const marker = "\u0001";
  const kept = cleanText(value, 200)
    .toLowerCase()
    .replace(/ext(?:ension)?\.?/g, ` ${marker} `)
    .replace(/[^0-9+()\-.\s#x\u0001]/g, "")
    .replace(/\u0001/g, "ext")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, UNVERIFIED_PHONE_MAX_LENGTH)
    .trim();
  return /\d/.test(kept) ? kept : "";
}

/** True when a stored phone is not in the validated form (kept as entered). */
export function isUnverifiedPhone(value) {
  return Boolean(value) && normalizePhone(value) === null;
}

/** Digits only, for duplicate matching ("+1 416 555 0100" -> "14165550100"). */
export function phoneDigits(value) {
  return String(value ?? "").replace(/\D/g, "");
}

/** Regex source matching a stored phone whose digits equal `digits`, whatever its separators. */
export function phoneMatchPattern(digits) {
  if (!/^\d+$/.test(String(digits || ""))) return null;
  return `^\\+?\\D*${String(digits).split("").join("\\D*")}\\D*$`;
}

/** A landing page: a site path ("/pricing") or an http(s) URL, kept as path only (no query or hash). */
export function cleanLandingPage(value) {
  const raw = cleanText(value, 2000);
  if (!raw) return "";
  if (raw.startsWith("/") && !raw.startsWith("//")) {
    const path = raw.split(/[?#]/)[0].replace(/\s+/g, "");
    return path.slice(0, CONTACT_MAX_LENGTHS.landingPage);
  }
  return cleanOriginAndPath(raw);
}

/** A referrer: an http(s) URL reduced to origin + path (no query, hash or credentials). */
export function cleanReferrer(value) {
  return cleanOriginAndPath(cleanText(value, 2000));
}

function cleanOriginAndPath(value) {
  const url = cleanPublicUrl(value);
  if (!url) return "";
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}`.slice(0, CONTACT_MAX_LENGTHS.landingPage);
}

function scalar(value) {
  if (Array.isArray(value)) return scalar(value[0]);
  if (value === null || value === undefined) return undefined;
  if (typeof value === "object") return undefined;
  return value;
}

/**
 * Reads an optional field from a JSON or URL-encoded body. Looks at the top-level
 * key first, then the flattened `meta.<key>` / `attribution.<key>` forms that
 * src/lib/forms.js produces, then nested `meta` / `attribution` objects. Aliases
 * are tried in the same order after the main key.
 */
export function bodyField(body, key, aliases = []) {
  const source = body && typeof body === "object" ? body : {};
  for (const name of [key, ...aliases]) {
    const candidates = [
      source[name],
      source[`meta.${name}`],
      source[`attribution.${name}`],
      source.meta && typeof source.meta === "object" ? source.meta[name] : undefined,
      source.attribution && typeof source.attribution === "object" ? source.attribution[name] : undefined,
    ];
    for (const candidate of candidates) {
      const value = scalar(candidate);
      if (value !== undefined && String(value).trim() !== "") return value;
    }
  }
  return undefined;
}

function camel(snake) {
  return snake.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
}

/**
 * Builds the lead payload from a request body.
 * Returns { payload } on success or { error, field } for a 400 response.
 */
export function parseContactSubmission(body = {}) {
  const source = body && typeof body === "object" ? body : {};
  const text = (key, aliases) => cleanText(bodyField(source, key, aliases), CONTACT_MAX_LENGTHS[key]);

  const rawEmail = cleanText(scalar(source.email), CONTACT_MAX_LENGTHS.email);
  const rawPhone = cleanText(scalar(source.phone), CONTACT_MAX_LENGTHS.phone);

  const email = rawEmail ? normalizeEmail(rawEmail) : "";
  if (email && !isValidEmail(email)) {
    return { error: "Please enter a valid email address.", field: "email" };
  }
  const requestedMethod = cleanText(bodyField(source, "preferredContact", ["preferred_contact"]), 20).toLowerCase();
  let phone = normalizePhone(rawPhone);
  if (phone === null) {
    // Backward compatibility: forms already deployed send the phone box verbatim
    // (for example "416-555-0100 ext 5"). When a valid email is the way to reach
    // the visitor, keep the lead and store the phone as entered (sanitized,
    // unverified). The phone must be valid only when it is the sole contact
    // method or the chosen one.
    if (!email || requestedMethod === "phone" || requestedMethod === "text") {
      return {
        error: "Please enter a valid phone number: 7 to 15 digits, using only numbers, spaces and + ( ) - .",
        field: "phone",
      };
    }
    phone = phoneAsEntered(rawPhone);
  }
  if (!email && !phone) {
    return { error: "Please share an email address or a phone number so we can reach you.", field: "contact" };
  }

  // An unknown value falls back to the default rather than losing the lead.
  const preferredContact = PREFERRED_CONTACT_METHODS.includes(requestedMethod)
    ? requestedMethod
    : (email ? "email" : "phone");
  if (preferredContact === "email" && !email) {
    return { error: "Please add your email address, or choose phone as the way to reach you.", field: "email" };
  }
  if ((preferredContact === "phone" || preferredContact === "text") && !phone) {
    const verb = preferredContact === "text" ? "text" : "call";
    return { error: `Please add a phone number so we can ${verb} you, or choose email instead.`, field: "phone" };
  }

  const attribution = {};
  for (const field of ATTRIBUTION_FIELDS) {
    const value = cleanText(bodyField(source, field, [camel(field)]), CONTACT_MAX_LENGTHS.attribution);
    if (value) attribution[field] = value;
  }

  // Key order matters: the Google Sheets provider appends a header for every new
  // key the first time it is written, in this order. Every lead always carries
  // all of these keys so the header write is the same on every instance.
  const payload = {
    inquiryType: cleanText(scalar(source.inquiryType), CONTACT_MAX_LENGTHS.inquiryType) || "Website Inquiry",
    name: cleanText(scalar(source.name), CONTACT_MAX_LENGTHS.name),
    email,
    message: cleanText(scalar(source.message), CONTACT_MAX_LENGTHS.message),
    phone,
    businessName: cleanText(scalar(source.businessName), CONTACT_MAX_LENGTHS.businessName),
    service: text("service"),
    source: text("source") || "public-contact",
    sourceTitle: text("sourceTitle"),
    sourceSlug: text("sourceSlug"),
    sourceUrl: cleanPublicUrl(scalar(source.sourceUrl)),
    // New columns (appended once, at the end of the Leads tab, in this order).
    preferredContact,
    package: text("package", ["packageId", "package_id"]),
    interestLabel: text("interestLabel", ["interest_label"]),
    landingPage: cleanLandingPage(bodyField(source, "landingPage", ["landing_page", "landing"])),
    referrer: cleanReferrer(bodyField(source, "referrer", ["referer"])),
    attribution: Object.keys(attribution).length ? attribution : "",
  };
  return { payload };
}

/** Attribution as an object whatever the stored form ("" / JSON text / object). */
export function attributionObject(value) {
  let parsed = value;
  if (typeof parsed === "string" && parsed.trim().startsWith("{")) {
    try { parsed = JSON.parse(parsed); } catch { parsed = null; }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const result = {};
  for (const field of ATTRIBUTION_FIELDS) {
    const item = cleanText(parsed[field], CONTACT_MAX_LENGTHS.attribution);
    if (item) result[field] = item;
  }
  return result;
}

/** One-line campaign summary for the owner email, or "". */
export function campaignSummary(attribution) {
  const value = attributionObject(attribution);
  const main = [value.utm_source, value.utm_medium, value.utm_campaign].filter(Boolean).join(" / ");
  const extra = [
    value.utm_term ? `term: ${value.utm_term}` : "",
    value.utm_content ? `content: ${value.utm_content}` : "",
  ].filter(Boolean).join(", ");
  return [main, extra ? `(${extra})` : ""].filter(Boolean).join(" ");
}

/** The preferred contact method stored on a lead, or the default for older leads. */
export function preferredContactOf(lead) {
  const stored = String(lead?.preferredContact ?? "").trim().toLowerCase();
  if (PREFERRED_CONTACT_METHODS.includes(stored)) return stored;
  if (lead?.email) return "email";
  if (lead?.phone) return "phone";
  return "email";
}
