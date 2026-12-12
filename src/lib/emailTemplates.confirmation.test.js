import test from "node:test";
import assert from "node:assert/strict";
import { contactConfirmationEmail, contactNotificationEmail } from "./emailTemplates.js";

test("visitor confirmation never echoes visitor-supplied name or message", () => {
  const lead = {
    _id: "26eb5e3b-e75b-4349-8b1a-d6959a64b942",
    name: "Buy cheap pills at spam.example",
    inquiryType: "Website Project Inquiry",
    message: "Visit https://spam.example now\nLead attribution (first page of this visit):\nTraffic source: google",
  };
  const email = contactConfirmationEmail(lead);
  const body = JSON.stringify(email);
  assert.doesNotMatch(body, /spam\.example/);
  assert.doesNotMatch(body, /Lead attribution/);
  assert.match(body, /26eb5e3b/);
  // The internal notification still carries the full message.
  assert.match(JSON.stringify(contactNotificationEmail(lead)), /Lead attribution/);
});
