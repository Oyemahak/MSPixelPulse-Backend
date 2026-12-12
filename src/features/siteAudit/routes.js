// src/features/siteAudit/routes.js
//
// POST /api/public/site-audit   body: { url, _hp }   ->   { ok: true, report }
//
// Public and unauthenticated, so every layer is defensive: per-IP rate limit, honeypot, per-host cooldown,
// concurrency cap, strict URL/address policy (netGuard + safeFetch), and generic error messages. The report
// contains findings only; fetched HTML is never returned or logged.
import net from 'node:net';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { AuditError, runAudit } from './audit.js';
import { AuditInputError, ipv6Groups, normalizeAuditUrl } from './netGuard.js';
import { createAuditGuards } from './guards.js';

const STATUS_BY_CODE = {
  invalid_url: 400,
  unreachable: 422,
  timeout: 422,
  too_many_redirects: 422,
  insecure_redirect: 422,
  not_html: 422,
};

/**
 * Rate-limit key for a visitor address. IPv4 addresses are used as they are; an IPv6 visitor is keyed by its
 * /64 network, because one household or server is usually handed a whole /64 and could otherwise rotate
 * addresses to escape the limit. express-rate-limit 7 keys by the full address, hence this key generator.
 */
export function rateLimitKey(ip) {
  const address = String(ip || '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
  if (net.isIPv6(address)) {
    const groups = ipv6Groups(address.split('%')[0]);
    if (groups) return `${groups.slice(0, 4).map((group) => group.toString(16)).join(':')}::/64`;
  }
  return address || 'unknown';
}

/**
 * @param {object} [options]
 * @param {object} [options.fetchOptions] test seams passed to the audit ({ resolve, isAllowedAddress, allowPort }).
 *                                        Production registers the router with no options, so the public-address
 *                                        policy cannot be relaxed by configuration or environment.
 * @param {object} [options.rateLimit]    { windowMs, limit }
 * @param {object} [options.guards]       createAuditGuards options
 * @param {object} [options.limits]       audit limit overrides
 * @param {object} [options.pagespeed]    { apiKey, fetchImpl }
 */
export function createSiteAuditRouter(options = {}) {
  const router = Router();
  const guards = createAuditGuards(options.guards);
  const policy = { allowPort: options.fetchOptions?.allowPort, isAllowedAddress: options.fetchOptions?.isAllowedAddress };

  const limiter = rateLimit({
    windowMs: options.rateLimit?.windowMs ?? 10 * 60 * 1000,
    limit: options.rateLimit?.limit ?? 6,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => rateLimitKey(req.ip),
    handler: (req, res) => {
      const resetTime = req.rateLimit?.resetTime instanceof Date ? req.rateLimit.resetTime.getTime() : Date.now() + 60_000;
      res.status(429).json({
        error: 'You have run several audits in a short time. Please wait a few minutes and try again.',
        code: 'rate_limited',
        retryAfterSeconds: Math.max(1, Math.ceil((resetTime - Date.now()) / 1000)),
      });
    },
  });

  router.post('/', limiter, async (req, res) => {
    const started = Date.now();
    // Honeypot: real visitors never fill this hidden field. Answer politely and do nothing.
    if (typeof req.body?._hp === 'string' ? req.body._hp.trim() : req.body?._hp) return res.status(200).json({ ok: true, report: null });

    let target;
    try {
      target = normalizeAuditUrl(req.body?.url, policy);
    } catch (error) {
      if (error instanceof AuditInputError) return res.status(400).json({ error: error.message, code: 'invalid_url' });
      throw error;
    }

    const slot = guards.acquire(target.url.hostname);
    if (!slot.ok) {
      res.set('Retry-After', String(slot.retryAfterSeconds));
      return res.status(slot.code === 'busy' ? 503 : 429).json({
        error: slot.code === 'busy'
          ? 'The audit tool is busy right now. Please try again in a few seconds.'
          : 'That website was audited a moment ago. Please wait a little before running it again.',
        code: slot.code === 'busy' ? 'busy' : 'target_cooldown',
        retryAfterSeconds: slot.retryAfterSeconds,
      });
    }

    try {
      const report = await runAudit(req.body.url, { fetchOptions: options.fetchOptions, limits: options.limits, pagespeed: options.pagespeed });
      console.info('[site-audit] completed', `ms=${Date.now() - started}`);
      return res.status(200).json({ ok: true, report });
    } catch (error) {
      if (error instanceof AuditError) {
        console.info('[site-audit] stopped', `code=${error.code}`, `ms=${Date.now() - started}`);
        return res.status(STATUS_BY_CODE[error.code] || 422).json({ error: error.message, code: error.code });
      }
      // Never log the address, the response body or the error message (it can quote remote content).
      console.error('[site-audit] failed', error?.name || 'Error');
      return res.status(500).json({ error: 'The audit could not be completed. Please try again.', code: 'audit_failed' });
    } finally {
      slot.release();
    }
  });

  return router;
}

export default createSiteAuditRouter();
