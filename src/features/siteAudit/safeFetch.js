// src/features/siteAudit/safeFetch.js
//
// Outbound fetching of a visitor-supplied public URL with SSRF defences:
//   - http/https only, default ports only, no URL credentials (netGuard.validateTarget)
//   - DNS is resolved here; EVERY A/AAAA answer must be a public unicast address or the request is refused
//   - the socket connects to the vetted address through a pinned `lookup`, so a second DNS answer
//     (DNS rebinding) can never swap the destination; Host and TLS SNI still carry the real host name
//   - redirects are followed manually and each hop is validated exactly like the first request
//   - bounded time, bounded (decoded) bytes, bounded request count, no cookies sent or stored
//
// Ported from the owner's Aurelion console audit engine
// (aurelion-workspace/apps/console/server/growth/fetch.ts: safeFetch / pinnedRequest), converted to plain
// JavaScript with Node 22 built-ins only. Tests inject behaviour through parameters (resolve,
// isAllowedAddress, allowPort); there is no environment bypass.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { lookup } from 'node:dns/promises';
import { pipeline } from 'node:stream';
import { AuditInputError, bareHost, isPublicAddress, validateTarget } from './netGuard.js';

export const AUDIT_USER_AGENT = 'MSPixelPulseSiteAudit/1.0 (+https://mspixelpulse.com/free-website-audit)';

export const FETCH_DEFAULTS = Object.freeze({
  timeoutMs: 8000,
  maxBytes: 1_500_000,
  maxRedirects: 4,
});

/** reason: invalid | blocked | dns | network | timeout | redirects | downgrade | budget | aborted */
export class FetchError extends Error {
  constructor(message, reason) {
    super(message);
    this.name = 'FetchError';
    this.reason = reason;
  }
}

const defaultResolve = (host) => lookup(host, { all: true, verbatim: true });

/**
 * Resolves a host and returns the single address to connect to. Refuses when ANY answer is not public, so a
 * record set that mixes a public and a private address cannot be used to reach the private one.
 */
export async function resolveAllowed(hostname, { resolve = defaultResolve, isAllowedAddress = isPublicAddress } = {}) {
  const host = bareHost(hostname);
  let answers;
  if (net.isIP(host)) {
    answers = [{ address: host, family: net.isIP(host) }];
  } else {
    try {
      answers = await resolve(host);
    } catch {
      throw new FetchError('The host name could not be resolved.', 'dns');
    }
  }
  if (!Array.isArray(answers) || !answers.length) throw new FetchError('The host name could not be resolved.', 'dns');
  const normalised = answers.map((answer) => ({ address: String(answer.address), family: answer.family === 6 || net.isIPv6(String(answer.address)) ? 6 : 4 }));
  if (normalised.some((answer) => !isAllowedAddress(answer.address))) {
    throw new FetchError('The address resolves to a private or reserved network.', 'blocked');
  }
  // Serverless functions usually have no IPv6 egress, so prefer an IPv4 answer when one exists.
  return normalised.find((answer) => answer.family === 4) || normalised[0];
}

function headerRecord(rawHeaders) {
  const out = {};
  for (let index = 0; index < rawHeaders.length; index += 2) {
    const key = String(rawHeaders[index]).toLowerCase();
    if (key === 'set-cookie') continue; // never kept, never replayed
    const value = String(rawHeaders[index + 1]);
    out[key] = key in out ? `${out[key]}, ${value}` : value;
  }
  return out;
}

/** Connects to the already-vetted address while keeping the host name for the Host header and TLS SNI. */
function pinnedRequest(url, pinned, { method, headers }, signal) {
  return new Promise((resolve, reject) => {
    const host = bareHost(url.hostname);
    const started = Date.now();
    const request = (url.protocol === 'https:' ? https : http).request(
      {
        protocol: url.protocol,
        hostname: host,
        port: url.port || undefined,
        path: url.pathname + url.search,
        method,
        signal,
        agent: false,
        headers: { ...headers, host: url.host, 'accept-encoding': 'gzip, deflate, br' },
        servername: net.isIP(host) ? undefined : host,
        lookup: (_hostname, options, callback) => (options && options.all
          ? callback(null, [{ address: pinned.address, family: pinned.family }])
          : callback(null, pinned.address, pinned.family)),
      },
      (res) => {
        const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
        const decoder = encoding === 'gzip' || encoding === 'x-gzip'
          ? zlib.createGunzip()
          : encoding === 'deflate'
            ? zlib.createInflate()
            : encoding === 'br'
              ? zlib.createBrotliDecompress()
              : null;
        const wire = { bytes: 0 };
        if (decoder) res.on('data', (chunk) => { wire.bytes += chunk.length; });
        // pipeline destroys the decoder when the socket fails, so a reader never waits on a dead stream.
        const body = decoder ? pipeline(res, decoder, () => {}) : res;
        resolve({
          status: res.statusCode || 0,
          headers: headerRecord(res.rawHeaders),
          body,
          wire,
          decoded: Boolean(decoder),
          headersMs: Date.now() - started,
          cancel: () => { res.destroy(); decoder?.destroy(); },
        });
      },
    );
    request.on('error', reject);
    request.end();
  });
}

/**
 * Decides where a redirect may go. Every hop is validated exactly like the first request (scheme, credentials,
 * port, host policy); its DNS answers are vetted by resolveAllowed before any connection is made.
 */
export function nextHop(currentUrl, location, policy = {}) {
  let next;
  try {
    next = new URL(location, currentUrl);
  } catch {
    throw new FetchError('The server sent an invalid redirect.', 'network');
  }
  try {
    next = validateTarget(next, policy);
  } catch (error) {
    throw error instanceof AuditInputError ? new FetchError(error.message, error.reason) : error;
  }
  // A secure page that bounces visitors to plain http is not followed.
  if (currentUrl.protocol === 'https:' && next.protocol === 'http:') throw new FetchError('The site redirects from https to http.', 'downgrade');
  return next;
}

function decodeBody(buffer, contentType) {
  const label = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] || 'utf-8';
  try {
    return new TextDecoder(label).decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

/**
 * @param {string|URL} raw
 * @param {object} [opts]
 * @param {'GET'|'HEAD'} [opts.method]
 * @param {number} [opts.timeoutMs]      per call, across all redirect hops
 * @param {number} [opts.maxBytes]       decoded body cap; the stream is destroyed beyond it
 * @param {number} [opts.maxRedirects]
 * @param {boolean} [opts.followRedirects]
 * @param {RegExp} [opts.acceptContentType] when set and the response type does not match, the body is not read
 * @param {AbortSignal} [opts.signal]    overall audit budget
 * @param {() => void} [opts.onRequest]  called before every network request (redirect hops included); may throw
 * @param {Function} [opts.resolve] @param {Function} [opts.isAllowedAddress] @param {Function} [opts.allowPort]  test seams
 */
export async function safeFetch(raw, opts = {}) {
  const started = Date.now();
  const maxBytes = opts.maxBytes ?? FETCH_DEFAULTS.maxBytes;
  const maxRedirects = opts.maxRedirects ?? FETCH_DEFAULTS.maxRedirects;
  const timeoutMs = opts.timeoutMs ?? FETCH_DEFAULTS.timeoutMs;
  const method = opts.method || 'GET';
  const policy = { allowPort: opts.allowPort, isAllowedAddress: opts.isAllowedAddress };
  const redirects = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const signal = opts.signal ? AbortSignal.any([controller.signal, opts.signal]) : controller.signal;
  const bounded = (work) => new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason ?? new Error('Request aborted'));
    if (signal.aborted) { work.catch(() => {}); stop(); return; }
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
  const toFetchError = (error) => (error instanceof AuditInputError ? new FetchError(error.message, error.reason) : error);

  try {
    let url;
    try { url = validateTarget(raw, policy); } catch (error) { throw toFetchError(error); }
    for (;;) {
      signal.throwIfAborted();
      const pinned = await bounded(resolveAllowed(url.hostname, opts));
      opts.onRequest?.();
      const headers = {
        'user-agent': AUDIT_USER_AGENT,
        accept: opts.accept || 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
        'accept-language': 'en',
      };
      const res = await bounded(pinnedRequest(url, pinned, { method, headers }, signal));
      if (opts.followRedirects !== false && [301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
        res.cancel();
        if (redirects.length >= maxRedirects) throw new FetchError(`Too many redirects (more than ${maxRedirects}).`, 'redirects');
        const next = nextHop(url, res.headers.location, policy);
        redirects.push({ status: res.status, toHttps: next.protocol === 'https:', crossHost: next.hostname !== url.hostname });
        url = next;
        continue;
      }
      const contentType = res.headers['content-type'] || '';
      const typeAccepted = !opts.acceptContentType || opts.acceptContentType.test(contentType);
      const chunks = [];
      let bytes = 0;
      let truncated = false;
      if (method === 'HEAD' || !res.body || !typeAccepted || maxBytes <= 0) {
        res.cancel();
      } else {
        const read = async () => {
          for await (const chunk of res.body) {
            const piece = Buffer.from(chunk);
            if (bytes + piece.length > maxBytes) {
              chunks.push(piece.subarray(0, maxBytes - bytes));
              bytes = maxBytes;
              truncated = true;
              res.cancel();
              break;
            }
            chunks.push(piece);
            bytes += piece.length;
          }
        };
        try { await bounded(read()); } catch (error) { res.cancel(); throw error; }
      }
      return {
        status: res.status,
        finalUrl: url.href,
        headers: res.headers,
        body: decodeBody(Buffer.concat(chunks), contentType),
        bytes,
        wireBytes: res.decoded ? res.wire.bytes : bytes,
        truncated,
        typeAccepted,
        headersMs: res.headersMs,
        ms: Date.now() - started,
        redirects,
      };
    }
  } catch (error) {
    if (error instanceof FetchError) throw error;
    if (opts.signal?.aborted) throw new FetchError('The audit ran out of time.', 'aborted');
    if (controller.signal.aborted) throw new FetchError('The request timed out.', 'timeout');
    throw new FetchError('The site could not be reached.', 'network');
  } finally {
    clearTimeout(timer);
  }
}
