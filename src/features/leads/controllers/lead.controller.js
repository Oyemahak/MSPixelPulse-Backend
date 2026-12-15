import Lead from "../../../models/Lead.js";
import { cleanText } from "../../../lib/validation.js";
import { deliverNotification } from "../../../lib/notificationService.js";
import { contactConfirmationEmail, contactNotificationEmail } from "../../../lib/emailTemplates.js";
import { emitPortalEvent, portalEventInternals } from "../../../lib/portalEvents.js";
import { startConsoleIntake } from "../../../lib/consoleIntake.js";
import { createRecipientThrottle, ONE_HOUR_MS } from "../../../lib/recipientThrottle.js";
import { parseContactSubmission, phoneDigits, phoneMatchPattern } from "../contactFields.js";

export const DUPLICATE_WINDOW_MS = 5 * 60 * 1000;

/**
 * The filter for "the same submission was already saved a moment ago": same
 * source, package and message, and the same email OR the same phone digits,
 * within the last five minutes. A different message from the same person is a
 * new lead, so nothing a visitor typed is ever dropped.
 */
export function recentDuplicateFilter(payload, now = Date.now()) {
  const contactMatches = [];
  if (payload.email) contactMatches.push({ email: payload.email });
  const pattern = phoneMatchPattern(phoneDigits(payload.phone));
  if (payload.phone && pattern) contactMatches.push({ phone: { $regex: pattern } });
  return {
    $or: contactMatches,
    message: payload.message || { $in: ["", null] },
    source: payload.source,
    package: payload.package || { $in: ["", null] },
    createdAt: { $gte: new Date(now - DUPLICATE_WINDOW_MS) },
  };
}

// The Aurelion console intake contract requires a name, an email and a message.
// Leads without all three (for example phone-only) are saved and notified as
// usual but are not forwarded; email leads are forwarded exactly as before.
export function canForwardToConsole(lead) {
  return Boolean(lead?.name && lead?.email && lead?.message);
}

// The same address gets at most one confirmation email per hour, so the form
// cannot be used to mail a third party repeatedly. The lead and the team
// notification are always kept. See lib/recipientThrottle.js for limitations.
const confirmationThrottle = createRecipientThrottle({ windowMs: ONE_HOUR_MS });

export const leadControllerInternals = {
  findRecentDuplicate: (payload) => Lead.findOne(recentDuplicateFilter(payload)),
  // Durable part of the confirmation throttle: an earlier lead from this address
  // in the last hour whose confirmation was sent or is being sent.
  findRecentConfirmation: (email) => Lead.findOne({
    email,
    confirmationEmailStatus: { $in: ["sent", "pending"] },
    createdAt: { $gte: new Date(Date.now() - ONE_HOUR_MS) },
  }),
  saveLead: (record) => Lead.create(record),
  startConsoleIntake,
  deliverNotification,
  emitPortalEvent,
  operationalRecipient: () => portalEventInternals.operationalRecipient(),
  confirmationThrottle,
};

export async function createLead(req, res) {
  let consoleIntake = null;
  try {
    if (cleanText(req.body?._hp, 200)) return res.status(201).json({ ok: true });
    const parsed = parseContactSubmission(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error, field: parsed.field });
    const { payload } = parsed;

    const duplicate = await leadControllerInternals.findRecentDuplicate(payload);
    if (duplicate) {
      return res.status(200).json({
        ok: true,
        leadId: duplicate._id,
        duplicate: true,
        confirmationEmailStatus: duplicate.confirmationEmailStatus,
      });
    }

    // Read before saving: the new lead itself would otherwise match.
    // Phone-only leads get no confirmation, so there is nothing to look up.
    const recentConfirmation = !payload.email ? null : await Promise.resolve()
      .then(() => leadControllerInternals.findRecentConfirmation(payload.email))
      .catch(() => null);

    const lead = await leadControllerInternals.saveLead({
      ...payload,
      ip: req.ip,
      ua: cleanText(req.get("user-agent"), 500),
    });
    // Only a genuine new lead reaches this point. The copy is bounded, never throws and never changes the response.
    if (canForwardToConsole(lead)) {
      consoleIntake = leadControllerInternals.startConsoleIntake(lead);
    } else {
      console.info("[lead] console intake:", "CONSOLE_INTAKE_SKIPPED_PARTIAL_LEAD");
    }
    const internalRecipients = [leadControllerInternals.operationalRecipient()];
    const notificationPromise = leadControllerInternals.deliverNotification({
      type: "contact_notification",
      relatedEntityType: "Lead",
      relatedEntityId: lead._id,
      recipients: internalRecipients,
      message: contactNotificationEmail(lead),
      dedupeKey: `contact:${lead._id}`,
      metadata: { source: lead.source, sourceTitle: lead.sourceTitle, sourceUrl: lead.sourceUrl },
    });
    // The visitor confirmation needs an email address; phone-only leads skip it.
    const isInternalAddress = internalRecipients.includes(lead.email);
    const sendConfirmation = Boolean(lead.email)
      && !isInternalAddress
      && !recentConfirmation
      && leadControllerInternals.confirmationThrottle.take(lead.email);
    const confirmationPromise = !sendConfirmation
      ? Promise.resolve({ status: "skipped" })
      : leadControllerInternals.deliverNotification({
        type: "contact_confirmation",
        relatedEntityType: "Lead",
        relatedEntityId: lead._id,
        recipients: [lead.email],
        message: contactConfirmationEmail(lead),
        dedupeKey: `contact-confirmation:${lead._id}`,
        metadata: { source: lead.source },
      });

    const [notificationLog, confirmationLog] = await Promise.all([notificationPromise, confirmationPromise]);
    lead.emailDeliveryStatus = notificationLog.status;
    lead.confirmationEmailStatus = confirmationLog.status;
    await lead.save();

    await leadControllerInternals.emitPortalEvent({
      type: 'lead_created', category: 'leads', title: `New website lead - ${lead.businessName || lead.name || lead.interestLabel || 'contact details only'}`,
      message: `${lead.inquiryType || 'Website inquiry'} was saved for Administrator review.`,
      relatedEntityType: 'Lead', relatedEntityId: String(lead._id), actionUrl: '/admin/leads',
      targets: { admins: true }, dedupeKey: `lead-in-app:${String(lead._id)}`,
      operationalEmail: false, metadata: { reference: String(lead._id) },
    });

    await consoleIntake;
    return res.status(201).json({
      ok: true,
      leadId: lead._id,
      emailDeliveryStatus: lead.emailDeliveryStatus,
      confirmationEmailStatus: lead.confirmationEmailStatus,
    });
  } catch (error) {
    console.error("[lead] createLead error:", error?.code || error?.name || "FAILED");
    await consoleIntake;
    return res.status(500).json({ error: "Failed to save the message. Please try again later." });
  }
}

export async function retryLeadNotification(lead, existingLog) {
  const isConfirmation = existingLog.notificationType === "contact_confirmation";
  if (isConfirmation && !lead.email) return { status: "skipped" };
  return deliverNotification({
    type: existingLog.notificationType,
    relatedEntityType: "Lead",
    relatedEntityId: lead._id,
    recipients: isConfirmation ? [lead.email] : [portalEventInternals.operationalRecipient()],
    message: isConfirmation ? contactConfirmationEmail(lead) : contactNotificationEmail(lead),
    metadata: existingLog.metadata,
    existingLog,
  });
}
