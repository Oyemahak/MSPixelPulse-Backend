import test from "node:test";
import assert from "node:assert/strict";
import express from "express";

import {
  attributionObject,
  campaignSummary,
  cleanLandingPage,
  cleanReferrer,
  isUnverifiedPhone,
  normalizePhone,
  parseContactSubmission,
  phoneAsEntered,
  preferredContactOf,
} from "./contactFields.js";
import { canForwardToConsole, createLead, leadControllerInternals, recentDuplicateFilter } from "./controllers/lead.controller.js";
import { providerModelInternals } from "../../providers/providerModel.js";
import { GoogleSheetsRepository } from "../../google/sheets.js";
import { adminLeadView } from "../admin/controllers/admin.controller.js";
import { contactConfirmationEmail, contactNotificationEmail } from "../../lib/emailTemplates.js";

test("phone numbers are normalized to a display form and validated", () => {
  assert.equal(normalizePhone(""), "");
  assert.equal(normalizePhone("   "), "");
  assert.equal(normalizePhone("(416) 555-0100"), "416 555 0100");
  assert.equal(normalizePhone("+1 416.555.0100"), "+1 416 555 0100");
  assert.equal(normalizePhone("4165550100"), "4165550100");
  assert.equal(normalizePhone("555 0100"), "555 0100", "7 digits is the minimum");
  assert.equal(normalizePhone("+123456789012345"), "+123456789012345", "15 digits is the maximum");
  for (const bad of ["555 010", "+1234567890123456", "416-555-0100 x5", "4165550100+", "+ +4165550100", "phone", "416/555/0100"]) {
    assert.equal(normalizePhone(bad), null, bad);
  }
});

test("a phone kept as entered is sanitized, capped at 40 characters and flagged unverified", () => {
  assert.equal(phoneAsEntered("416-555-0100 ext. 5"), "416-555-0100 ext 5");
  assert.equal(phoneAsEntered("(416) 555-0100 Extension 22"), "(416) 555-0100 ext 22");
  assert.equal(phoneAsEntered("416 555 0100 x12 #3"), "416 555 0100 x12 #3");
  assert.equal(phoneAsEntered("<b>416</b> 555 0100"), "416 555 0100");
  assert.equal(phoneAsEntered("call me"), "");
  assert.equal(phoneAsEntered("1".repeat(60)).length, 40);
  assert.equal(isUnverifiedPhone("416-555-0100 ext 5"), true);
  assert.equal(isUnverifiedPhone("416 555 0100"), false);
  assert.equal(isUnverifiedPhone(""), false);
});

test("landing page and referrer keep only a path or origin + path", () => {
  assert.equal(cleanLandingPage("/pricing?utm_source=x#plans"), "/pricing");
  assert.equal(cleanLandingPage("https://mspixelpulse.com/seo?q=1"), "https://mspixelpulse.com/seo");
  assert.equal(cleanLandingPage("//evil.example/x"), "");
  assert.equal(cleanLandingPage("javascript:alert(1)"), "");
  assert.equal(cleanReferrer("https://user:pass@www.google.com/search?q=secret"), "https://www.google.com/search");
  assert.equal(cleanReferrer("not a url"), "");
});

test("attribution helpers read stored JSON text or objects and ignore unknown keys", () => {
  assert.deepEqual(attributionObject(""), {});
  assert.deepEqual(attributionObject(undefined), {});
  assert.deepEqual(attributionObject('{"utm_source":"google","other":"x"}'), { utm_source: "google" });
  assert.deepEqual(attributionObject({ gclid: "g" }), { gclid: "g" });
  assert.equal(campaignSummary({ utm_source: "google", utm_medium: "cpc" }), "google / cpc");
  assert.equal(campaignSummary(""), "");
});

test("preferred contact for older leads defaults from what was stored", () => {
  assert.equal(preferredContactOf({ email: "a@example.com" }), "email");
  assert.equal(preferredContactOf({ phone: "4165550100" }), "phone");
  assert.equal(preferredContactOf({ email: "a@example.com", preferredContact: "text" }), "text");
  assert.equal(preferredContactOf({ email: "a@example.com", preferredContact: "pigeon" }), "email");
});

test("the duplicate filter matches the same email or the same phone digits, source, package and message", () => {
  const { matchesMongoFilter } = providerModelInternals;
  const now = Date.parse("2026-12-14T12:00:00.000Z");
  const recent = "2026-12-14T11:58:00.000Z";
  const old = "2026-12-14T11:50:00.000Z";
  const phoneOnly = parseContactSubmission({ phone: "+1 (416) 555-0100", package: "google-ads-starter" }).payload;
  const filter = recentDuplicateFilter(phoneOnly, now);

  // Stored rows: older leads have no package column and may hold a differently formatted phone.
  assert.equal(matchesMongoFilter({ phone: "+1 416 555 0100", email: "", message: "", source: "public-contact", package: "google-ads-starter", createdAt: recent }, filter), true);
  assert.equal(matchesMongoFilter({ phone: "1-416-555-0100", message: "", source: "public-contact", package: "google-ads-starter", createdAt: recent }, filter), true);
  assert.equal(matchesMongoFilter({ phone: "+1 416 555 0100", message: "", source: "public-contact", package: "seo", createdAt: recent }, filter), false, "different package");
  assert.equal(matchesMongoFilter({ phone: "+1 416 555 0100", message: "", source: "free-website-demo", package: "google-ads-starter", createdAt: recent }, filter), false, "different source");
  assert.equal(matchesMongoFilter({ phone: "+1 416 555 0101", message: "", source: "public-contact", package: "google-ads-starter", createdAt: recent }, filter), false, "different phone");
  assert.equal(matchesMongoFilter({ phone: "+1 416 555 01000", message: "", source: "public-contact", package: "google-ads-starter", createdAt: recent }, filter), false, "extra digit");
  assert.equal(matchesMongoFilter({ phone: "+1 416 555 0100", message: "", source: "public-contact", package: "google-ads-starter", createdAt: old }, filter), false, "outside the window");

  const legacy = parseContactSubmission({ name: "Example", email: "Visitor@example.com", message: "Hello" }).payload;
  const legacyFilter = recentDuplicateFilter(legacy, now);
  const legacyRow = { name: "Example", email: "visitor@example.com", message: "Hello", source: "public-contact", createdAt: recent };
  assert.equal(matchesMongoFilter(legacyRow, legacyFilter), true, "an older row without a package column still matches");
  assert.equal(matchesMongoFilter({ ...legacyRow, message: "Something else" }, legacyFilter), false, "a new message is a new lead");

  const both = parseContactSubmission({ email: "new@example.com", phone: "416 555 0100", package: "google-ads-starter" }).payload;
  assert.equal(matchesMongoFilter({ phone: "4165550100", email: "", message: "", source: "public-contact", package: "google-ads-starter", createdAt: recent }, recentDuplicateFilter(both, now)), true, "email OR phone");
});

test("the console intake only receives leads that meet its contract", () => {
  assert.equal(canForwardToConsole({ name: "A", email: "a@example.com", message: "Hi" }), true);
  assert.equal(canForwardToConsole({ name: "", email: "", phone: "4165550100", message: "" }), false);
  assert.equal(canForwardToConsole({ name: "A", email: "a@example.com", message: "" }), false);
});

test("visitor confirmation: friendly copy, no response-time promise, no visitor text", () => {
  const email = contactConfirmationEmail({ _id: "abcdef12-3456", name: "Spam Name", message: "spam body", interestLabel: "spam label", inquiryType: "Website Inquiry" });
  assert.equal(email.subject, "Thanks for reaching out!");
  assert.match(email.html, /Thanks for reaching out!/);
  assert.match(email.text, /We've received your contact details and look forward to learning about your business\./);
  const body = JSON.stringify(email);
  assert.doesNotMatch(body, /24 hours|business day|within \d/i);
  assert.doesNotMatch(body, /Spam Name|spam body|spam label/);
  assert.doesNotMatch(body, /subscribe/i);
});

test("owner notification shows preferred method, contact details, interest and attribution", () => {
  const email = contactNotificationEmail({
    _id: "lead-9",
    email: "visitor@example.com",
    phone: "+1 416 555 0100",
    preferredContact: "text",
    package: "google-ads-starter",
    interestLabel: "Google Ads Starter",
    service: "Google Ads",
    source: "pricing-page",
    landingPage: "/pricing",
    attribution: '{"utm_source":"google","utm_medium":"cpc","utm_campaign":"spring"}',
  });
  assert.equal(email.replyTo, "visitor@example.com", "no name: plain address");
  assert.match(email.subject, /visitor@example\.com/);
  for (const expected of [
    "Preferred contact: Text message", "Email: visitor@example.com", "Phone: +1 416 555 0100",
    "Package: google-ads-starter", "Interested in: Google Ads Starter", "Source: pricing-page",
    "Landing page: /pricing", "Campaign (UTM): google / cpc / spring", "Name: Not provided",
    "Message: No message (contact details only)",
  ]) assert.ok(email.text.includes(expected), expected);

  const phoneOnly = contactNotificationEmail({ _id: "lead-10", phone: "4165550100", preferredContact: "phone" });
  assert.equal("replyTo" in phoneOnly, false);
  assert.match(phoneOnly.subject, /4165550100/);
  assert.match(phoneOnly.text, /Email: Not provided/);
});

test("admin lead view fills the new fields for older leads and parses attribution", () => {
  const older = adminLeadView({ _id: "lead-1", name: "Old", email: "old@example.com", message: "Hi", status: "new" });
  assert.equal(older.preferredContact, "email");
  assert.equal(older.phone, "");
  assert.equal(older.package, "");
  assert.equal(older.interestLabel, "");
  assert.equal(older.landingPage, "");
  assert.equal(older.referrer, "");
  assert.deepEqual(older.attribution, {});
  assert.equal(older.status, "new");

  const newer = adminLeadView({
    _id: "lead-2", email: "", phone: "4165550100", preferredContact: "phone", package: "starter",
    interestLabel: "Starter", landingPage: "/pricing", referrer: "https://www.google.com/", attribution: { utm_source: "google", gclid: "g" },
  });
  assert.equal(newer.preferredContact, "phone");
  assert.equal(newer.phone, "4165550100");
  assert.equal(newer.package, "starter");
  assert.deepEqual(newer.attribution, { utm_source: "google", gclid: "g" });

  const documentLike = { _id: "lead-3", email: "d@example.com", toObject() { return { _id: "lead-3", email: "d@example.com" }; } };
  assert.equal(adminLeadView(documentLike).email, "d@example.com");
  assert.equal(adminLeadView(null), null);
});

/* Storage contract: the real GoogleSheetsRepository against an in-memory sheet. */

function columnIndex(letters) {
  return [...letters].reduce((total, letter) => total * 26 + (letter.charCodeAt(0) - 64), 0) - 1;
}

function fakeLeadsSheet(rows) {
  const writes = [];
  const values = {
    async get() { return { data: { values: rows.map((row) => [...row]) } }; },
    async update({ range, requestBody }) {
      const match = range.match(/!([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
      const rowIndex = Number(match[2]) - 1;
      const start = columnIndex(match[1]);
      writes.push({ operation: "update", row: rowIndex + 1 });
      while (rows.length <= rowIndex) rows.push([]);
      requestBody.values[0].forEach((value, offset) => { rows[rowIndex][start + offset] = value; });
      return { data: {} };
    },
    async append({ requestBody }) {
      for (const row of requestBody.values) { writes.push({ operation: "append", row: rows.length + 1 }); rows.push([...row]); }
      return { data: {} };
    },
  };
  return { values, writes };
}

test("storage contract: new lead fields are appended once at the end; existing columns and rows are untouched", async () => {
  const headers = ["id", "createdAt", "updatedAt", "inquiryType", "name", "email", "message", "phone", "businessName", "service", "source", "sourceTitle", "sourceSlug", "sourceUrl", "status", "notes", "nextFollowUpAt"];
  const legacyRow = ["lead-1", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z", "Website Inquiry", "Example One", "one@example.com", "Hello", "", "", "", "contact-page", "", "", "", "new", "", ""];
  const rows = [[...headers], [...legacyRow]];
  const sheet = fakeLeadsSheet(rows);
  const repository = new GoogleSheetsRepository("Leads", { spreadsheet: "synthetic-test-spreadsheet" });
  repository.valuesApi = async () => sheet.values;

  const phoneOnly = parseContactSubmission({ phone: "416 555 0100", package: "starter", utm_source: "google" }).payload;
  await repository.create({ id: "lead-2", ...phoneOnly });
  const added = ["preferredContact", "package", "interestLabel", "landingPage", "referrer", "attribution"];
  assert.deepEqual(rows[0], [...headers, ...added]);
  assert.deepEqual(rows[1], legacyRow, "the existing row is not rewritten");
  assert.equal(sheet.writes.filter((write) => write.row === 1).length, 1);

  // A second lead (legacy shape) reuses the columns: no second header write.
  const legacy = parseContactSubmission({ name: "Example", email: "two@example.com", message: "Hi" }).payload;
  await repository.create({ id: "lead-3", ...legacy });
  assert.equal(sheet.writes.filter((write) => write.row === 1).length, 1);

  const savedPhone = await repository.findById("lead-2", { fresh: true });
  assert.equal(savedPhone.phone, "416 555 0100");
  assert.equal(savedPhone.email, "");
  assert.equal(savedPhone.preferredContact, "phone");
  assert.deepEqual(savedPhone.attribution, { utm_source: "google" });
  const untouched = await repository.findById("lead-1", { fresh: true });
  assert.equal(untouched.preferredContact, "");
  assert.equal(adminLeadView(untouched).preferredContact, "email");
  assert.deepEqual(adminLeadView(untouched).attribution, {});
});

test("URL-encoded bodies from src/lib/forms.js (meta.* keys) are parsed through Express", async () => {
  const previous = { ...leadControllerInternals };
  const saved = [];
  leadControllerInternals.findRecentDuplicate = async () => null;
  leadControllerInternals.findRecentConfirmation = async () => null;
  leadControllerInternals.saveLead = async (record) => { saved.push(record); return { ...record, _id: "lead-x", async save() { return this; } }; };
  leadControllerInternals.startConsoleIntake = async () => {};
  leadControllerInternals.emitPortalEvent = async () => {};
  leadControllerInternals.operationalRecipient = () => "owner@example.com";
  leadControllerInternals.deliverNotification = async () => ({ status: "sent" });
  leadControllerInternals.confirmationThrottle.clear();

  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.post("/api/contact", createLead);
  const server = await new Promise((resolve) => { const listener = app.listen(0, "127.0.0.1", () => resolve(listener)); });
  try {
    const { port } = server.address();
    const body = new URLSearchParams({
      phone: "+1 416 555 0100",
      preferredContact: "text",
      "meta.package": "google-ads-starter",
      "meta.interestLabel": "Google Ads Starter",
      "meta.landingPage": "/google-ads",
      "attribution.utm_source": "google",
      "attribution.gclid": "g-1",
    });
    const response = await fetch(`http://127.0.0.1:${port}/api/contact`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body,
    });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).ok, true);
    assert.equal(saved[0].phone, "+1 416 555 0100");
    assert.equal(saved[0].preferredContact, "text");
    assert.equal(saved[0].package, "google-ads-starter");
    assert.equal(saved[0].interestLabel, "Google Ads Starter");
    assert.equal(saved[0].landingPage, "/google-ads");
    assert.deepEqual(saved[0].attribution, { utm_source: "google", gclid: "g-1" });

    const invalid = await fetch(`http://127.0.0.1:${port}/api/contact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Example", message: "Hello" }),
    });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).field, "contact");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    Object.assign(leadControllerInternals, previous);
    leadControllerInternals.confirmationThrottle.clear();
  }
});
