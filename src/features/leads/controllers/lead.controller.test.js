import test from "node:test";
import assert from "node:assert/strict";
import { createLead, leadControllerInternals } from "./lead.controller.js";

const secret = ["intake", "test", "value"].join("-").padEnd(40, "k");

function fakeResponse() {
  return {
    statusCode: 0,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function fakeRequest(body) {
  return { body, ip: "203.0.113.9", get: () => "ExampleBrowser/1.0" };
}

async function withForwardingSpy(run) {
  const previous = {
    url: process.env.CONSOLE_INTAKE_URL,
    secret: process.env.CONSOLE_INTAKE_SECRET,
    fetch: globalThis.fetch,
    internals: { ...leadControllerInternals },
  };
  process.env.CONSOLE_INTAKE_URL = "https://console.example.com/api/intake/inquiry";
  process.env.CONSOLE_INTAKE_SECRET = secret;
  const calls = { fetch: 0, forward: 0, save: 0 };
  globalThis.fetch = async () => { calls.fetch += 1; return { ok: true, status: 202 }; };
  leadControllerInternals.startConsoleIntake = async () => { calls.forward += 1; };
  leadControllerInternals.saveLead = async () => { calls.save += 1; throw new Error("not expected"); };
  try {
    await run(calls);
  } finally {
    Object.assign(leadControllerInternals, previous.internals);
    globalThis.fetch = previous.fetch;
    if (previous.url === undefined) delete process.env.CONSOLE_INTAKE_URL;
    else process.env.CONSOLE_INTAKE_URL = previous.url;
    if (previous.secret === undefined) delete process.env.CONSOLE_INTAKE_SECRET;
    else process.env.CONSOLE_INTAKE_SECRET = previous.secret;
  }
}

const validBody = { name: "Example Visitor", email: "visitor@example.com", message: "Hello there." };

test("honeypot submissions are not stored or forwarded", async () => {
  await withForwardingSpy(async (calls) => {
    const res = fakeResponse();
    await createLead(fakeRequest({ ...validBody, _hp: "bot" }), res);
    assert.equal(res.statusCode, 201);
    assert.deepEqual(calls, { fetch: 0, forward: 0, save: 0 });
  });
});

test("validation failures are not stored or forwarded", async () => {
  await withForwardingSpy(async (calls) => {
    const res = fakeResponse();
    await createLead(fakeRequest({ name: "Example Visitor", email: "not-an-email", message: "Hi" }), res);
    assert.equal(res.statusCode, 400);
    assert.deepEqual(calls, { fetch: 0, forward: 0, save: 0 });
  });
});

test("duplicate submissions return the existing lead and are not forwarded", async () => {
  await withForwardingSpy(async (calls) => {
    leadControllerInternals.findRecentDuplicate = async () => ({ _id: "lead-1", confirmationEmailStatus: "sent" });
    const res = fakeResponse();
    await createLead(fakeRequest(validBody), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.duplicate, true);
    assert.deepEqual(calls, { fetch: 0, forward: 0, save: 0 });
  });
});

function fakeLead(record) {
  return {
    ...record,
    _id: `lead-${Math.random().toString(16).slice(2, 10)}`,
    createdAt: new Date(),
    async save() { return this; },
  };
}

async function withDeliverySpy(run) {
  const previous = { ...leadControllerInternals };
  const sent = [];
  leadControllerInternals.findRecentDuplicate = async () => null;
  leadControllerInternals.findRecentConfirmation = async () => null;
  leadControllerInternals.saveLead = async (record) => fakeLead(record);
  leadControllerInternals.startConsoleIntake = async () => {};
  leadControllerInternals.emitPortalEvent = async () => {};
  leadControllerInternals.operationalRecipient = () => "owner@example.com";
  leadControllerInternals.deliverNotification = async (input) => { sent.push(input); return { status: "sent" }; };
  leadControllerInternals.confirmationThrottle.clear();
  try {
    await run(sent);
  } finally {
    Object.assign(leadControllerInternals, previous);
    leadControllerInternals.confirmationThrottle.clear();
  }
}

test("the same address gets one confirmation per hour; every lead still reaches the owner", async () => {
  await withDeliverySpy(async (sent) => {
    const first = fakeResponse();
    await createLead(fakeRequest(validBody), first);
    assert.equal(first.statusCode, 201);
    assert.equal(first.body.confirmationEmailStatus, "sent");

    const second = fakeResponse();
    await createLead(fakeRequest({ ...validBody, email: "VISITOR@example.com", message: "A second, different message." }), second);
    assert.equal(second.statusCode, 201);
    assert.equal(second.body.confirmationEmailStatus, "skipped");
    assert.equal(second.body.emailDeliveryStatus, "sent");

    const types = sent.map((entry) => entry.type);
    assert.deepEqual(types.filter((type) => type === "contact_notification").length, 2);
    assert.deepEqual(types.filter((type) => type === "contact_confirmation").length, 1);
    for (const entry of sent.filter((item) => item.type === "contact_notification")) {
      assert.deepEqual(entry.recipients, ["owner@example.com"]);
    }

    const other = fakeResponse();
    await createLead(fakeRequest({ ...validBody, email: "someone-else@example.com" }), other);
    assert.equal(other.body.confirmationEmailStatus, "sent", "a different address is not affected");
  });
});

test("a stored confirmation from the last hour also suppresses the next one (cross-instance)", async () => {
  await withDeliverySpy(async (sent) => {
    leadControllerInternals.findRecentConfirmation = async () => ({ _id: "lead-earlier", confirmationEmailStatus: "sent" });
    const res = fakeResponse();
    await createLead(fakeRequest(validBody), res);
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.confirmationEmailStatus, "skipped");
    assert.equal(sent.filter((entry) => entry.type === "contact_confirmation").length, 0);
    assert.equal(sent.filter((entry) => entry.type === "contact_notification").length, 1);
  });
});

test("a failed throttle lookup never blocks the lead", async () => {
  await withDeliverySpy(async () => {
    leadControllerInternals.findRecentConfirmation = async () => { throw new Error("sheets unavailable"); };
    const res = fakeResponse();
    await createLead(fakeRequest(validBody), res);
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.confirmationEmailStatus, "sent");
  });
});

/* ---------------------------------------------------------------------------
   Email-or-phone contact contract
   --------------------------------------------------------------------------- */

async function withCapture(run) {
  await withDeliverySpy(async (sent) => {
    const captured = { saved: [], forwarded: [], duplicateQueries: [] };
    leadControllerInternals.saveLead = async (record) => { captured.saved.push(record); return fakeLead(record); };
    leadControllerInternals.startConsoleIntake = async (lead) => { captured.forwarded.push(lead); };
    leadControllerInternals.findRecentDuplicate = async (payload) => { captured.duplicateQueries.push(payload); return null; };
    await run(sent, captured);
  });
}

async function submit(body) {
  const res = fakeResponse();
  await createLead(fakeRequest(body), res);
  return res;
}

const ofType = (sent, type) => sent.filter((entry) => entry.type === type);

test("email-only: saved, owner notified, visitor confirmed, preferred contact defaults to email", async () => {
  await withCapture(async (sent, captured) => {
    const res = await submit({ email: " Visitor@Example.com " });
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.ok, true);
    assert.ok(res.body.leadId);
    assert.equal(res.body.confirmationEmailStatus, "sent");
    const [record] = captured.saved;
    assert.equal(record.email, "visitor@example.com");
    assert.equal(record.phone, "");
    assert.equal(record.name, "");
    assert.equal(record.message, "");
    assert.equal(record.preferredContact, "email");
    assert.equal(record.source, "public-contact");
    assert.equal(ofType(sent, "contact_notification").length, 1);
    assert.deepEqual(ofType(sent, "contact_confirmation")[0].recipients, ["visitor@example.com"]);
    // The console intake contract needs name + email + message: a bare email is not forwarded.
    assert.equal(captured.forwarded.length, 0);
  });
});

test("phone-only: saved with a normalized phone, no confirmation attempt, no console forward, no error", async () => {
  await withCapture(async (sent, captured) => {
    const res = await submit({ phone: " +1 (416) 555-0100 ", package: "google-ads-starter", interestLabel: "Google Ads Starter" });
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.confirmationEmailStatus, "skipped");
    assert.equal(res.body.emailDeliveryStatus, "sent");
    const [record] = captured.saved;
    assert.equal(record.phone, "+1 416 555 0100");
    assert.equal(record.email, "");
    assert.equal(record.preferredContact, "phone");
    assert.equal(record.package, "google-ads-starter");
    assert.equal(record.interestLabel, "Google Ads Starter");
    assert.equal(ofType(sent, "contact_confirmation").length, 0, "no email attempt without an email address");
    const [notification] = ofType(sent, "contact_notification");
    assert.deepEqual(notification.recipients, ["owner@example.com"]);
    assert.equal("replyTo" in notification.message, false, "no Reply-To without a visitor email");
    assert.match(notification.message.text, /Preferred contact: Phone call/);
    assert.match(notification.message.text, /Package: google-ads-starter/);
    assert.match(notification.message.text, /Interested in: Google Ads Starter/);
    assert.equal(captured.forwarded.length, 0);
  });
});

test("phone-only never looks up the confirmation throttle", async () => {
  await withCapture(async () => {
    let lookups = 0;
    leadControllerInternals.findRecentConfirmation = async () => { lookups += 1; return null; };
    const res = await submit({ phone: "416 555 0100" });
    assert.equal(res.statusCode, 201);
    assert.equal(lookups, 0);
  });
});

test("email and phone: preferred contact defaults to email; text and phone are accepted", async () => {
  await withCapture(async (sent, captured) => {
    assert.equal((await submit({ email: "a@example.com", phone: "416-555-0100" })).statusCode, 201);
    assert.equal(captured.saved[0].preferredContact, "email");
    assert.equal((await submit({ email: "b@example.com", phone: "416.555.0100", preferredContact: "TEXT" })).statusCode, 201);
    assert.equal(captured.saved[1].preferredContact, "text");
    assert.equal(captured.saved[1].phone, "416 555 0100");
    assert.equal((await submit({ email: "c@example.com", phone: "4165550100", preferredContact: "phone" })).statusCode, 201);
    assert.equal(captured.saved[2].preferredContact, "phone");
    // Confirmation still goes to the email even when phone is preferred.
    assert.equal(ofType(sent, "contact_confirmation").length, 3);
    const texts = ofType(sent, "contact_notification").map((entry) => entry.message.text);
    assert.match(texts[1], /Preferred contact: Text message/);
    // An unknown method falls back to the default instead of losing the lead.
    assert.equal((await submit({ phone: "4165550100", preferredContact: "fax" })).statusCode, 201);
    assert.equal(captured.saved[3].preferredContact, "phone");
  });
});

test("preferred contact must match a value that was given", async () => {
  await withCapture(async (sent, captured) => {
    for (const preferredContact of ["phone", "text"]) {
      const res = await submit({ email: "visitor@example.com", preferredContact });
      assert.equal(res.statusCode, 400, preferredContact);
      assert.equal(res.body.field, "phone");
      assert.match(res.body.error, /phone number/);
    }
    const res = await submit({ phone: "4165550100", preferredContact: "email" });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.field, "email");
    assert.equal(captured.saved.length, 0);
    assert.equal(sent.length, 0);
  });
});

test("invalid email, invalid phone and neither are rejected with a clear message", async () => {
  await withCapture(async (sent, captured) => {
    const badEmail = await submit({ email: "not-an-email", phone: "4165550100" });
    assert.equal(badEmail.statusCode, 400);
    assert.equal(badEmail.body.field, "email");
    assert.match(badEmail.body.error, /valid email/);

    // Phone is the only contact method: an invalid phone is rejected.
    for (const phone of ["abc", "12345", "1234567890123456", "416-555-0100 ext 5", "call me", "416+5550100", "++14165550100"]) {
      const res = await submit({ phone });
      assert.equal(res.statusCode, 400, phone);
      assert.equal(res.body.field, "phone", phone);
      assert.match(res.body.error, /valid phone number/);
    }
    // Phone is the chosen method: an invalid phone is rejected even with a valid email.
    for (const preferredContact of ["phone", "text"]) {
      const res = await submit({ email: "visitor@example.com", phone: "416-555-0100 ext 5", preferredContact });
      assert.equal(res.statusCode, 400, preferredContact);
      assert.equal(res.body.field, "phone");
    }

    for (const body of [{}, { name: "Example", message: "Hello" }, { email: "   ", phone: "  " }]) {
      const res = await submit(body);
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.field, "contact");
      assert.match(res.body.error, /email address or a phone number/);
    }
    assert.equal(captured.saved.length, 0);
    assert.equal(sent.length, 0);
  });
});

test("legacy name + email + message payload behaves as before", async () => {
  await withCapture(async (sent, captured) => {
    const res = await submit(validBody);
    assert.equal(res.statusCode, 201);
    assert.deepEqual(Object.keys(res.body).sort(), ["confirmationEmailStatus", "emailDeliveryStatus", "leadId", "ok"]);
    const [record] = captured.saved;
    assert.equal(record.name, "Example Visitor");
    assert.equal(record.email, "visitor@example.com");
    assert.equal(record.message, "Hello there.");
    assert.equal(record.inquiryType, "Website Inquiry");
    assert.equal(record.preferredContact, "email");
    assert.equal(record.attribution, "");
    assert.equal(captured.forwarded.length, 1, "complete email leads are still forwarded to the console");
    assert.equal(ofType(sent, "contact_confirmation").length, 1);
    const [notification] = ofType(sent, "contact_notification");
    assert.equal(notification.message.replyTo, "Example Visitor <visitor@example.com>");
  });
});

test("every new lead carries the same keys in the same order (stable sheet headers)", async () => {
  await withCapture(async (sent, captured) => {
    await submit(validBody);
    await submit({ phone: "4165550100", utm_source: "google" });
    const [first, second] = captured.saved.map((record) => Object.keys(record));
    assert.deepEqual(first, second);
    assert.deepEqual(first.slice(-8), ["preferredContact", "package", "interestLabel", "landingPage", "referrer", "attribution", "ip", "ua"]);
  });
});

test("duplicate email and duplicate phone-only submissions return success without a second record or email", async () => {
  for (const body of [validBody, { phone: "416 555 0100", package: "google-ads-starter" }]) {
    await withCapture(async (sent, captured) => {
      leadControllerInternals.findRecentDuplicate = async (payload) => {
        captured.duplicateQueries.push(payload);
        return { _id: "lead-earlier", confirmationEmailStatus: body.email ? "sent" : "skipped" };
      };
      const res = await submit(body);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.ok, true);
      assert.equal(res.body.duplicate, true);
      assert.equal(res.body.leadId, "lead-earlier");
      assert.equal(captured.saved.length, 0);
      assert.equal(captured.forwarded.length, 0);
      assert.equal(sent.length, 0);
    });
  }
});

test("honeypot returns 201 silently for phone-only submissions too", async () => {
  await withCapture(async (sent, captured) => {
    const res = await submit({ phone: "4165550100", _hp: "bot" });
    assert.equal(res.statusCode, 201);
    assert.deepEqual(res.body, { ok: true });
    assert.equal(captured.saved.length, 0);
    assert.equal(sent.length, 0);
  });
});

test("interest and attribution are captured, cleaned and length-capped", async () => {
  await withCapture(async (sent, captured) => {
    const res = await submit({
      phone: "+44 20 7946 0958",
      inquiryType: "Google Ads",
      service: "Google Ads management",
      package: "google-ads-starter",
      interestLabel: "<b>Google Ads Starter</b>",
      source: "pricing-page",
      sourceTitle: "Pricing",
      sourceSlug: "pricing",
      sourceUrl: "https://mspixelpulse.com/pricing?x=1",
      landingPage: "/services/google-ads?utm_source=google&email=private@example.com#top",
      referrer: "https://www.google.com/search?q=private+words",
      utm_source: "google",
      utm_medium: "cpc",
      utm_campaign: "spring",
      utm_term: "web design",
      utm_content: "ad-1",
      gclid: "abc123",
      message: "x".repeat(20000),
    });
    assert.equal(res.statusCode, 201);
    const [record] = captured.saved;
    assert.equal(record.package, "google-ads-starter");
    assert.equal(record.interestLabel, "<b>Google Ads Starter</b>", "stored as plain text; escaped when rendered");
    assert.equal(record.source, "pricing-page");
    assert.equal(record.sourceUrl, "https://mspixelpulse.com/pricing?x=1");
    assert.equal(record.landingPage, "/services/google-ads");
    assert.equal(record.referrer, "https://www.google.com/search");
    assert.deepEqual(record.attribution, {
      utm_source: "google", utm_medium: "cpc", utm_campaign: "spring", utm_term: "web design", utm_content: "ad-1", gclid: "abc123",
    });
    assert.equal(record.message.length, 12000);
    const [notification] = ofType(sent, "contact_notification");
    assert.match(notification.message.text, /Campaign \(UTM\): google \/ cpc \/ spring \(term: web design, content: ad-1\)/);
    assert.match(notification.message.text, /Landing page: \/services\/google-ads/);
    assert.match(notification.message.text, /Google Ads click ID: abc123/);
    assert.doesNotMatch(notification.message.html, /<b>Google Ads Starter<\/b>/);
    assert.match(notification.message.html, /&lt;b&gt;Google Ads Starter&lt;\/b&gt;/);
  });
});

test("flattened meta.* / attribution.* keys and nested objects are accepted", async () => {
  await withCapture(async (sent, captured) => {
    await submit({
      email: "visitor@example.com",
      "meta.package": "seo-growth",
      "meta.interestLabel": "SEO Growth",
      "meta.landingPage": "/seo",
      "attribution.utm_source": "newsletter",
      "attribution.utmMedium": "email",
      "meta.preferredContact": "email",
    });
    await submit({
      phone: "4165550100",
      meta: { package: "starter", referrer: "https://example.org/blog/post?id=1" },
      attribution: { utm_campaign: "winter", gclid: "g-1" },
    });
    const [flat, nested] = captured.saved;
    assert.equal(flat.package, "seo-growth");
    assert.equal(flat.interestLabel, "SEO Growth");
    assert.equal(flat.landingPage, "/seo");
    assert.deepEqual(flat.attribution, { utm_source: "newsletter", utm_medium: "email" });
    assert.equal(nested.package, "starter");
    assert.equal(nested.referrer, "https://example.org/blog/post");
    assert.deepEqual(nested.attribution, { utm_campaign: "winter", gclid: "g-1" });
  });
});

test("backward compatibility: a valid email keeps the lead when the phone box holds free text", async () => {
  await withCapture(async (sent, captured) => {
    const res = await submit({ ...validBody, phone: "416-555-0100 ext 5" });
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.ok, true);
    const [record] = captured.saved;
    assert.equal(record.phone, "416-555-0100 ext 5", "kept as entered, not normalized");
    assert.equal(record.preferredContact, "email");
    const [notification] = ofType(sent, "contact_notification");
    assert.match(notification.message.text, /Phone: 416-555-0100 ext 5 \(phone as entered, unverified\)/);
    assert.equal(ofType(sent, "contact_confirmation").length, 1);

    // preferredContact=email explicitly behaves the same; junk is stripped and capped.
    const second = await submit({ email: "other@example.com", phone: "  (416) 555-0100 Extension 22 <script>  ", preferredContact: "email" });
    assert.equal(second.statusCode, 201);
    assert.equal(captured.saved[1].phone, "(416) 555-0100 ext 22");

    // Free text without a digit is dropped rather than stored.
    const third = await submit({ email: "third@example.com", phone: "call me" });
    assert.equal(third.statusCode, 201);
    assert.equal(captured.saved[2].phone, "");

    // A valid phone next to an email is still normalized, with no unverified note.
    await submit({ email: "fourth@example.com", phone: "(416) 555-0100" });
    assert.equal(captured.saved[3].phone, "416 555 0100");
    assert.doesNotMatch(ofType(sent, "contact_notification")[3].message.text, /unverified/);
  });
});

test("phone-only with an invalid phone is rejected", async () => {
  await withCapture(async (sent, captured) => {
    const res = await submit({ phone: "abc" });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.field, "phone");
    assert.equal(captured.saved.length, 0);
    assert.equal(sent.length, 0);
  });
});

test("preferredContact=phone with an invalid phone and a valid email is rejected on the phone", async () => {
  await withCapture(async (sent, captured) => {
    const res = await submit({ email: "visitor@example.com", phone: "416-555-0100 ext 5", preferredContact: "phone" });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.field, "phone");
    assert.match(res.body.error, /valid phone number/);
    assert.equal(captured.saved.length, 0);
  });
});
