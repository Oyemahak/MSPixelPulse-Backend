// src/features/siteAudit/guards.js
//
// In-memory abuse limits for the public audit: a cap on audits running at once and a short cooldown per
// audited host, so this endpoint cannot be used to hammer one website. State lives in the process, which on
// serverless means "per warm instance": it is a courtesy limit that complements the per-IP rate limit, not a
// distributed lock.
export function createAuditGuards({ maxConcurrent = 4, cooldownMs = 20_000, maxHosts = 5_000, now = Date.now } = {}) {
  const lastAudit = new Map();
  let running = 0;

  const prune = (time) => {
    for (const [host, at] of lastAudit) {
      if (time - at >= cooldownMs || lastAudit.size > maxHosts) lastAudit.delete(host);
      else break; // insertion order is chronological
    }
  };

  return {
    /** @returns {{ok:true, release:() => void} | {ok:false, code:'busy'|'cooldown', retryAfterSeconds:number}} */
    acquire(hostname) {
      const time = now();
      const host = String(hostname).toLowerCase().replace(/^www\./, '');
      prune(time);
      const previous = lastAudit.get(host);
      if (previous !== undefined && time - previous < cooldownMs) {
        return { ok: false, code: 'cooldown', retryAfterSeconds: Math.max(1, Math.ceil((cooldownMs - (time - previous)) / 1000)) };
      }
      if (running >= maxConcurrent) return { ok: false, code: 'busy', retryAfterSeconds: 10 };
      running += 1;
      lastAudit.delete(host);
      lastAudit.set(host, time);
      let released = false;
      return {
        ok: true,
        release() {
          if (released) return;
          released = true;
          running -= 1;
        },
      };
    },
    stats: () => ({ running, trackedHosts: lastAudit.size }),
  };
}
