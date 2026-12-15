// src/features/feedback/feedback.js
//
// POST /api/feedback — the home-page Feedback form.
//
// It only notifies the owner through the existing email service:
// - no confirmation email to the submitter (the address is used as Reply-To only);
// - no Aurelion console intake and no lead row (feedback is not a sales lead);
// - no new Sheets structure: the existing NotificationLog row records delivery
//   status, and its metadata holds no submitted text.
//
// The payload matches the frontend component (src/components/Feedback.jsx):
// { name, email, message } plus optional business, subject and a honeypot `_hp`.

import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { cleanText, isValidEmail, normalizeEmail } from '../../lib/validation.js';
import { deliverNotification } from '../../lib/notificationService.js';
import { brandedEmail } from '../../lib/mailer.js';
import { portalEventInternals } from '../../lib/portalEvents.js';

export const FEEDBACK_LIMITS = Object.freeze({
  name: 120,
  email: 254,
  business: 180,
  subject: 200,
  message: 8000,
});

const UNAVAILABLE = 'Feedback could not be sent right now. Please email info@mspixelpulse.com.';

export const feedbackLimiter = rateLimit({
  windowMs: 30 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many feedback messages. Please try again later or email info@mspixelpulse.com.' },
});

function oneLine(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

// Address-list syntax characters. A display name or address containing them
// could add extra Reply-To recipients to the owner's reply.
const ADDRESS_SYNTAX = /["<>,;:\\()[\]]/;

/** A single-recipient Reply-To value, or undefined when the address is unsafe. */
export function feedbackReplyTo(name, email) {
  const address = oneLine(email);
  if (!address || ADDRESS_SYNTAX.test(address) || /\s/.test(address)) return undefined;
  const displayName = oneLine(name).replace(new RegExp(ADDRESS_SYNTAX.source, 'g'), '').replace(/\s+/g, ' ').trim();
  return displayName ? `"${displayName}" <${address}>` : address;
}

export function feedbackNotificationEmail(feedback) {
  return {
    subject: `[MSP:FEEDBACK] Website feedback - ${oneLine(feedback.business || feedback.name).slice(0, 80)}`,
    headers: { 'X-MSPixelPulse-Category': 'feedback' },
    replyTo: feedbackReplyTo(feedback.name, feedback.email),
    ...brandedEmail({
      eyebrow: 'Website feedback',
      heading: feedback.subject || 'Home page feedback form',
      intro: 'Someone used the feedback form on mspixelpulse.com. No email was sent to them; reply to this message to answer.',
      rows: [
        { label: 'Name', value: feedback.name },
        { label: 'Email', value: feedback.email },
        { label: 'Business', value: feedback.business || 'Not provided' },
        { label: 'Subject', value: feedback.subject || 'Not provided' },
        { label: 'Message', value: feedback.message },
        { label: 'Submitted', value: new Date().toISOString() },
      ],
    }),
  };
}

export function feedbackHandler({
  deliver = deliverNotification,
  ownerRecipient = () => portalEventInternals.operationalRecipient(),
} = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      if (cleanText(body._hp, 200)) return res.status(201).json({ ok: true });

      const rawMessage = String(body.message ?? '');
      if (rawMessage.length > FEEDBACK_LIMITS.message) {
        return res.status(400).json({ error: `Please keep the message under ${FEEDBACK_LIMITS.message} characters.` });
      }
      const feedback = {
        name: cleanText(body.name, FEEDBACK_LIMITS.name),
        email: normalizeEmail(body.email),
        business: cleanText(body.business, FEEDBACK_LIMITS.business),
        subject: cleanText(body.subject, FEEDBACK_LIMITS.subject),
        message: cleanText(rawMessage, FEEDBACK_LIMITS.message),
      };
      if (!feedback.name || !isValidEmail(feedback.email) || feedback.message.length < 2) {
        return res.status(400).json({ error: 'Please fill out all fields with a valid email address.' });
      }

      // The same person sending the same text twice gets one owner email.
      const fingerprint = crypto
        .createHash('sha256')
        .update(`${feedback.email}\n${feedback.message}`)
        .digest('hex')
        .slice(0, 32);
      const log = await deliver({
        type: 'feedback_notification',
        relatedEntityType: 'Feedback',
        relatedEntityId: null,
        recipients: [ownerRecipient()],
        message: feedbackNotificationEmail(feedback),
        dedupeKey: `feedback:${fingerprint}`,
        metadata: { source: 'home-feedback' },
      });
      if (log?.status !== 'sent') return res.status(503).json({ error: UNAVAILABLE });
      return res.status(201).json({ ok: true, message: 'Sent' });
    } catch (error) {
      console.error('[feedback] delivery failed:', error?.code || error?.name || 'FAILED');
      return res.status(503).json({ error: UNAVAILABLE });
    }
  };
}
