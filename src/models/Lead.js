// src/models/Lead.js
import mongoose from "mongoose";
import { createProviderModel } from '../providers/providerModel.js';

// The single source of truth for lead pipeline statuses. Stored values are plain
// strings in the "Leads" tab; the Google provider does not apply this schema's
// enum, so the Admin controller validates against this list. Never remove or
// rename a value that may already be stored — only append new ones.
export const LEAD_STATUSES = Object.freeze([
  "new",
  "under-review",
  "contacted",
  "qualified",
  "demo-in-progress",
  "demo-ready",
  "preview-shared",
  "consultation-requested",
  "proposal-sent",
  "converted",
  "completed",
  "spam",
  "archived",
]);

const LeadSchema = new mongoose.Schema(
  {
    inquiryType: { type: String, trim: true, default: "Website Inquiry" },
    // Since the email-or-phone contact form, a lead needs an email OR a phone
    // (validated in features/leads/contactFields.js); name and message are optional.
    name: { type: String, trim: true, default: "" },
    email: { type: String, trim: true, lowercase: true, default: "" },
    message: { type: String, trim: true, default: "" },
    phone: { type: String, trim: true, default: "" },
    businessName: { type: String, trim: true, default: "" },
    service: { type: String, trim: true, default: "" },
    source: { type: String, trim: true, default: "public-contact" },
    sourceTitle: { type: String, trim: true, default: "" },
    sourceSlug: { type: String, trim: true, default: "" },
    sourceUrl: { type: String, trim: true, default: "" },
    // Added with the email-or-phone contact form. In the Google "Leads" tab these
    // are appended once, at the end, in this order, by the first new lead; older
    // rows simply have them empty. Admin responses fill defaults for older leads.
    preferredContact: { type: String, trim: true, default: "" },
    package: { type: String, trim: true, default: "" },
    interestLabel: { type: String, trim: true, default: "" },
    landingPage: { type: String, trim: true, default: "" },
    referrer: { type: String, trim: true, default: "" },
    attribution: { type: mongoose.Schema.Types.Mixed, default: "" },
    status: {
      type: String,
      enum: [...LEAD_STATUSES],
      default: "new",
      index: true,
    },
    // Admin-only follow-up fields. They are optional and are written only when
    // an administrator saves them, always together and in this order (see
    // admin.controller.js updateLead). They are deliberately NOT provider
    // defaults, so public lead creation never adds or depends on these columns.
    notes: { type: String, trim: true, default: "" },
    nextFollowUpAt: { type: String, trim: true, default: "" },
    emailDeliveryStatus: {
      type: String,
      enum: ["pending", "sent", "failed", "skipped"],
      default: "pending",
    },
    confirmationEmailStatus: {
      type: String,
      enum: ["pending", "sent", "failed", "skipped"],
      default: "pending",
    },
    ip: { type: String, select: false },
    ua: { type: String, select: false },
  },
  { timestamps: true }
);

LeadSchema.index({ createdAt: -1 });
LeadSchema.index({ source: 1, status: 1 });

const Lead = mongoose.model("Lead", LeadSchema);
export default createProviderModel(Lead, {
  modelName: 'Lead', tab: 'Leads',
  defaults: { inquiryType: 'Website Inquiry', status: 'new', source: 'public-contact', emailDeliveryStatus: 'pending', confirmationEmailStatus: 'pending' },
});
