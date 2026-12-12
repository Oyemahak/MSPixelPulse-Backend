// src/features/siteAudit/robots.js
//
// robots.txt parsing and matching (RFC 9309): groups by product token (case-insensitive), "*" fallback,
// longest match wins, Allow wins ties.
//
// Ported from the owner's Aurelion console audit engine
// (aurelion-workspace/apps/console/server/growth/fetch.ts: parseRobots / isPathAllowed). The pattern matcher
// was rewritten without regular expressions because robots.txt is untrusted input on a public endpoint and a
// pattern with many "*" wildcards must not be able to trigger catastrophic backtracking.

const MAX_LINES = 5000;
const MAX_LINE_LENGTH = 2000;
const MAX_PATTERN_LENGTH = 512;
const MAX_RULES = 2000;

export function parseRobots(text) {
  const robots = { groups: [], sitemaps: [] };
  let current = null;
  let lastWasAgent = false;
  let rules = 0;
  const lines = String(text ?? '').replace(/^﻿/, '').split(/\r\n|\r|\n/, MAX_LINES);
  for (const rawLine of lines) {
    const hash = rawLine.indexOf('#');
    const line = (hash === -1 ? rawLine : rawLine.slice(0, hash)).slice(0, MAX_LINE_LENGTH).trim();
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'sitemap') {
      if (value && robots.sitemaps.length < 20) robots.sitemaps.push(value);
      continue;
    }
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        robots.groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    if ((key === 'allow' || key === 'disallow') && current) {
      if (value && value.length <= MAX_PATTERN_LENGTH && rules < MAX_RULES) {
        current.rules.push({ allow: key === 'allow', pattern: value });
        rules += 1;
      }
      lastWasAgent = false;
      continue;
    }
    lastWasAgent = false;
  }
  return robots;
}

export function productToken(userAgent) {
  return String(userAgent).split('/')[0].trim().toLowerCase();
}

export function robotsRules(robots, userAgent) {
  const token = productToken(userAgent);
  const named = robots.groups.filter((group) => group.agents.some((agent) => agent.split('/')[0] === token));
  return (named.length ? named : robots.groups.filter((group) => group.agents.includes('*'))).flatMap((group) => group.rules);
}

/**
 * robots.txt pattern match: "*" matches any run of characters, a trailing "$" anchors the end, otherwise the
 * pattern is a prefix. Iterative two-pointer wildcard matching: O(pattern x path), no regular expression.
 */
export function patternMatches(pattern, path) {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  let p = 0;
  let s = 0;
  let starP = -1;
  let starS = 0;
  while (s < path.length) {
    if (p === body.length && !anchored) return true; // prefix match
    if (p < body.length && body[p] === '*') {
      starP = p;
      starS = s;
      p += 1;
    } else if (p < body.length && body[p] === path[s]) {
      p += 1;
      s += 1;
    } else if (starP !== -1) {
      p = starP + 1;
      starS += 1;
      s = starS;
    } else {
      return false;
    }
  }
  while (p < body.length && body[p] === '*') p += 1;
  return p === body.length;
}

export function isPathAllowed(robots, path, userAgent) {
  if (path === '/robots.txt') return true;
  let best = null;
  for (const rule of robotsRules(robots, userAgent)) {
    if (!patternMatches(rule.pattern, path)) continue;
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule;
  }
  return !best || best.allow;
}
