import Lead from "../../../models/Lead.js";
import { cleanPublicUrl, cleanText, isValidEmail, normalizeEmail } from "../../../lib/validation.js";
import { deliverNotification } from "../../../lib/notificationService.js";
import { contactConfirmationEmail, contactNotificationEmail } from "../../../lib/emailTemplates.js";
import { emitPortalEvent, portalEventInternals } from "../../../lib/portalEvents.js";
import { startConsoleIntake } from "../../../lib/consoleIntake.js";
import { createRecipientThrottle, ONE_HOUR_MS } from "../../../lib/recipientThrottle.js";

const maxLengths = {
  inquiryType: 80,
  name: 120,
  email: 254,
  message: 12000,
  phone: 80,
  businessName: 180,
  service: 180,
  source: 120,
  sourceTitle: 200,
  sourceSlug: 200,
};

// The same address gets at most one confirmation email per hour, so the form
// cannot be used to mail a third party repeatedly. The lead and the team
// notification are always kept. See lib/recipientThrottle.js for limitations.
const confirmationThrottle = createRecipientThrottle({ windowMs: ONE_HOUR_MS });

export const leadControllerInternals = {
  findRecentDuplicate: (payload) => Lead.findOne({
    email: payload.email,
    message: payload.message,
    source: payload.source,
    createdAt: { $gte: new Date(Date.now() - 5 * 60 * 1000) },
  }),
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
    const payload = {
      inquiryType: cleanText(req.body?.inquiryType, maxLengths.inquiryType) || "Website Inquiry",
      name: cleanText(req.body?.name, maxLengths.name),
      email: normalizeEmail(req.body?.email),
      message: cleanText(req.body?.message, maxLengths.message),
      phone: cleanText(req.body?.phone, maxLengths.phone),
      businessName: cleanText(req.body?.businessName, maxLengths.businessName),
      service: cleanText(req.body?.service, maxLengths.service),
      source: cleanText(req.body?.source, maxLengths.source) || "public-contact",
      sourceTitle: cleanText(req.body?.sourceTitle, maxLengths.sourceTitle),
      sourceSlug: cleanText(req.body?.sourceSlug, maxLengths.sourceSlug),
      sourceUrl: cleanPublicUrl(req.body?.sourceUrl),
    };
    if (!payload.name || !isValidEmail(payload.email) || !payload.message) {
      return res.status(400).json({ error: "Name, a valid email, and a message are required." });
    }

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
    const recentConfirmation = await Promise.resolve()
      .then(() => leadControllerInternals.findRecentConfirmation(payload.email))
      .catch(() => null);

    const lead = await leadControllerInternals.saveLead({
      ...payload,
      ip: req.ip,
      ua: cleanText(req.get("user-agent"), 500),
    });
    // Only a genuine new lead reaches this point. The copy is bounded, never throws and never changes the response.
    consoleIntake = leadControllerInternals.startConsoleIntake(lead);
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
    const isInternalAddress = internalRecipients.includes(lead.email);
    const sendConfirmation = !isInternalAddress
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
      type: 'lead_created', category: 'leads', title: `New website lead - ${lead.businessName || lead.name}`,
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
