// src/lib/recipientThrottle.js
//
// Best-effort, in-memory "at most one email per recipient per window" guard
// for emails sent to an address typed into a public form (contact
// confirmations, blog subscription confirmations). It stops a script from
// using the MSPixelPulse sending domain to mail the same third party over and
// over.
//
// LIMITATION: the memory lives in one warm Vercel Function instance. A cold
// start, a redeploy or a second concurrent instance starts with an empty map,
// so a determined sender can still get a few extra emails through. Callers
// combine it with a durable check against the stored rows where one exists,
// and the platform-level WAF rate limits remain the cross-instance layer.
//
// Addresses are kept only as SHA-256 digests, never as plain text.

import crypto from 'crypto';

export const ONE_HOUR_MS = 60 * 60 * 1000;

function digest(address) {
  return crypto
    .createHash('sha256')
    .update(String(address || '').trim().toLowerCase())
    .digest('hex');
}

export function createRecipientThrottle({ windowMs = ONE_HOUR_MS, maxEntries = 5000, now = Date.now } = {}) {
  const lastSent = new Map();

  function prune(current) {
    for (const [key, at] of lastSent) {
      if (current - at >= windowMs) lastSent.delete(key);
    }
    // Still too big (a flood of distinct addresses): drop the oldest entries.
    while (lastSent.size > maxEntries) {
      lastSent.delete(lastSent.keys().next().value);
    }
  }

  return {
    /** True when a send to this address is allowed now; records the send. */
    take(address) {
      const key = digest(address);
      const current = now();
      const previous = lastSent.get(key);
      if (previous !== undefined && current - previous < windowMs) return false;
      lastSent.delete(key);
      lastSent.set(key, current);
      if (lastSent.size > maxEntries) prune(current);
      return true;
    },
    /** True when a send to this address happened within the window. */
    recentlySent(address) {
      const previous = lastSent.get(digest(address));
      return previous !== undefined && now() - previous < windowMs;
    },
    size() {
      return lastSent.size;
    },
    clear() {
      lastSent.clear();
    },
  };
}
