// src/features/siteAudit/netGuard.js
//
// URL and address policy for the public website audit. Everything here is pure (no network), so it is
// unit-tested exhaustively in netGuard.test.js.
//
// Ported and tightened from the owner's Aurelion console audit engine
// (aurelion-workspace/apps/console/server/growth/fetch.ts: isPublicAddress / validateTarget). Differences for a
// public, unauthenticated endpoint: every IPv4-mapped/compatible IPv6 form is refused outright, single-label
// hosts are refused, and input length is bounded.
import net from 'node:net';

export const MAX_URL_LENGTH = 2048;
export const MAX_HOST_LENGTH = 253;

/** Safe, generic reasons. `invalid` and `blocked` are both shown to visitors as a plain "cannot audit that address". */
export class AuditInputError extends Error {
  constructor(message, reason = 'invalid') {
    super(message);
    this.name = 'AuditInputError';
    this.reason = reason;
  }
}

// IPv4 ranges that are never a public website.
const V4_DENY = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, includes the 169.254.169.254 metadata service
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // deprecated 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, includes 255.255.255.255
];

// IPv6 is allow-listed to global unicast (2000::/3) minus special-purpose blocks. That single rule already
// refuses ::, ::1, IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96), NAT64 (64:ff9b::/96 and 64:ff9b:1::/48),
// unique-local fc00::/7, link-local fe80::/10 and multicast ff00::/8, because none of them sit inside 2000::/3.
const V6_ALLOW = ['2000::', 3];
const V6_DENY = [
  ['2001::', 23], // IETF protocol assignments (Teredo, ORCHID, benchmarking, ...)
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4, embeds an IPv4 address
  ['3fff::', 20], // documentation
];

function v4ToNumber(address) {
  return address.split('.').reduce((total, part) => total * 256 + Number(part), 0);
}

function inV4Range(value, [base, bits]) {
  const size = 2 ** (32 - bits);
  return Math.floor(value / size) === Math.floor(v4ToNumber(base) / size);
}

/** Expands any textual IPv6 address (including a dotted IPv4 tail) to eight 16-bit groups, or null. */
export function ipv6Groups(input) {
  let address = String(input).toLowerCase();
  const tail = [];
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (dotted) {
    if (!net.isIPv4(dotted[1])) return null;
    const value = v4ToNumber(dotted[1]);
    tail.push(Math.floor(value / 65536), value % 65536);
    address = address.slice(0, -dotted[1].length);
    if (address.endsWith(':') && !address.endsWith('::')) address = address.slice(0, -1);
  }
  const hasGap = address.includes('::');
  const [head, rest] = hasGap ? address.split('::') : [address, null];
  const parse = (text) => (text ? text.split(':').map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : NaN)) : []);
  const headGroups = parse(head);
  const restGroups = rest === null ? [] : parse(rest);
  const fill = 8 - tail.length - headGroups.length - restGroups.length;
  if (fill < 0 || (rest === null && fill !== 0)) return null;
  const groups = [...headGroups, ...Array(rest === null ? 0 : fill).fill(0), ...restGroups, ...tail];
  return groups.length === 8 && groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : null;
}

function v6ToBigInt(groups) {
  return groups.reduce((total, group) => (total << 16n) + BigInt(group), 0n);
}

function inV6Range(value, [base, bits]) {
  const shift = BigInt(128 - bits);
  return value >> shift === v6ToBigInt(ipv6Groups(base)) >> shift;
}

/** True only for an address that is publicly routable unicast. Anything unparseable is treated as not public. */
export function isPublicAddress(input) {
  const address = String(input ?? '').replace(/^\[|\]$/g, '').split('%')[0];
  if (net.isIPv4(address)) {
    const value = v4ToNumber(address);
    return !V4_DENY.some((range) => inV4Range(value, range));
  }
  if (!net.isIPv6(address)) return false;
  const groups = ipv6Groups(address);
  if (!groups) return false;
  const value = v6ToBigInt(groups);
  if (!inV6Range(value, V6_ALLOW)) return false;
  return !V6_DENY.some((range) => inV6Range(value, range));
}

const BLOCKED_HOST_SUFFIX = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|home\.arpa|test|invalid|example|onion)$/;

/** Host name without brackets, lower-cased, without a trailing dot. */
export function bareHost(hostname) {
  return String(hostname ?? '').replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
}

const defaultAllowPort = (port) => port === '';

/**
 * Validates one absolute URL (the first request and every redirect hop go through this).
 * Returns a normalised URL object or throws AuditInputError.
 * `allowPort` and `isAllowedAddress` exist only so tests can point at a loopback fixture server; there is no
 * environment switch that relaxes them.
 */
export function validateTarget(raw, { allowPort = defaultAllowPort, isAllowedAddress = isPublicAddress } = {}) {
  const text = raw instanceof URL ? raw.href : String(raw ?? '');
  if (!text || text.length > MAX_URL_LENGTH) throw new AuditInputError('Enter a website address.', 'invalid');
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new AuditInputError('Enter a valid website address.', 'invalid');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new AuditInputError('Only http and https addresses can be audited.', 'invalid');
  if (url.username || url.password) throw new AuditInputError('Addresses that contain a username or password cannot be audited.', 'invalid');
  // URL drops the default port for the scheme, so an empty port means 80 for http and 443 for https.
  if (!allowPort(url.port, url)) throw new AuditInputError('Only the standard web ports (80 and 443) can be audited.', 'invalid');
  const host = bareHost(url.hostname);
  if (!host || host.length > MAX_HOST_LENGTH) throw new AuditInputError('Enter a valid website address.', 'invalid');
  if (net.isIP(host)) {
    if (!isAllowedAddress(host)) throw new AuditInputError('That address points to a private or reserved network.', 'blocked');
  } else {
    if (BLOCKED_HOST_SUFFIX.test(host)) throw new AuditInputError('That address points to a private or reserved host.', 'blocked');
    if (!host.includes('.')) throw new AuditInputError('Enter a full domain name such as example.com.', 'blocked');
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host) || host.split('.').some((label) => label.length > 63)) {
      throw new AuditInputError('Enter a valid website address.', 'invalid');
    }
    // A purely numeric last label is not a real top-level domain; the URL parser already turned genuine
    // numeric hosts (e.g. 2130706433, 0x7f.1) into dotted IPv4, so anything left here is malformed.
    if (/^\d+$/.test(host.split('.').at(-1))) throw new AuditInputError('Enter a valid website address.', 'invalid');
  }
  url.hash = '';
  return url;
}

/**
 * Turns what a visitor typed into a URL to audit. Bare domains ("example.com", "www.example.com/pricing")
 * get https://. Returns { url, assumedScheme } or throws AuditInputError.
 */
export function normalizeAuditUrl(input, options = {}) {
  if (typeof input !== 'string') throw new AuditInputError('Enter a website address.', 'invalid');
  const text = input.trim();
  if (!text) throw new AuditInputError('Enter a website address.', 'invalid');
  if (text.length > MAX_URL_LENGTH) throw new AuditInputError('That address is too long.', 'invalid');
  // No whitespace, control characters or backslashes: browsers "repair" these in ways that differ from servers.
  if (/[\s\\\u0000-\u001f\u007f]/.test(text)) throw new AuditInputError('Enter a valid website address.', 'invalid');
  let candidate = text;
  let assumedScheme = false;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    // "mailto:x", "javascript:..." and "file:/etc/passwd" carry a scheme without "//"; "example.com:8080" does not.
    if (/^[a-z][a-z0-9+.-]*:(?!\d{1,5}(\/|\?|#|$))/i.test(text)) throw new AuditInputError('Only http and https addresses can be audited.', 'invalid');
    candidate = `https://${text.replace(/^\/+/, '')}`;
    assumedScheme = true;
  }
  return { url: validateTarget(candidate, options), assumedScheme };
}
