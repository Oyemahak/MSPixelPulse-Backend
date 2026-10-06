import test from "node:test";
import assert from "node:assert/strict";
import { contactNotificationEmail } from "./emailTemplates.js";

test("contact notification opens the supported admin leads workspace", () => {
  const lead = {
    _id: "test-lead-123",
    name: "Example Visitor",
    email: "visitor@example.test",
    message: "A test website inquiry.",
    createdAt: new Date("2026-10-06T12:00:00Z"),
  };
  const email = contactNotificationEmail(lead);
  const href = email.html.match(/href="([^"]+)"[^>]*>Review contact inquiry<\/a>/)?.[1];

  assert.ok(href, "notification must contain a review action");
  const url = new URL(href);
  assert.equal(url.pathname, "/admin/leads");
  assert.equal(url.search, "", "current leads workspace does not support legacy tab/lead queries");
  assert.ok(email.text.includes(`Review contact inquiry: ${href}`));
  assert.ok(email.html.includes(lead._id), "lead reference remains available to the recipient");
  assert.ok(email.text.includes(`Lead ID: ${lead._id}`));
  assert.ok(!email.html.includes("/admin/blog-engagement"));
  assert.ok(!email.text.includes("/admin/blog-engagement"));
});
