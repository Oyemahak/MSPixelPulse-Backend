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
const MAX_RULES = 1000;
// Paths longer than this are not matched rule by rule; isPathAllowed treats them as not allowed.
export const MAX_MATCH_PATH_LENGTH = 2048;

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

/** Knuth-Morris-Pratt failure table for one literal piece of a pattern. */
function failureTable(piece) {
  const table = new Int32Array(piece.length);
  for (let index = 1, length = 0; index < piece.length;) {
    if (piece.charCodeAt(index) === piece.charCodeAt(length)) table[index++] = ++length;
    else if (length) length = table[length - 1];
    else table[index++] = 0;
  }
  return table;
}

/** First index of `piece` in `text` at or after `from`, in O(text + piece) time whatever the input. */
function linearIndexOf(text, { piece, table }, from) {
  if (!piece.length) return from;
  for (let index = from, matched = 0; index < text.length;) {
    if (text.charCodeAt(index) === piece.charCodeAt(matched)) {
      index += 1;
      matched += 1;
      if (matched === piece.length) return index - matched;
    } else if (matched) {
      matched = table[matched - 1];
    } else {
      index += 1;
    }
  }
  return -1;
}

/** Splits a pattern at "*" once, so matching many paths does not redo the preparation. */
export function compilePattern(pattern) {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const [first, ...rest] = body.split('*');
  return { anchored, first, rest: rest.map((piece) => ({ piece, table: failureTable(piece) })) };
}

/**
 * robots.txt pattern match: "*" matches any run of characters, a trailing "$" anchors the end, otherwise the
 * pattern is a prefix. Each literal piece between "*" is found at its leftmost position after the previous
 * one (leftmost placement is always optimal for "*"-only globs) with a KMP search, so one match costs
 * O(path + pattern) with no backtracking and no regular expression. String#indexOf is not used because its
 * worst case is quadratic for inputs such as "aaa...ab", and this work is synchronous: a hostile robots.txt
 * must not be able to stall the event loop beyond the audit's time budget.
 */
export function patternMatches(pattern, path) {
  const compiled = typeof pattern === 'string' ? compilePattern(pattern) : pattern;
  const { anchored, first, rest } = compiled;
  if (!path.startsWith(first)) return false;
  if (!rest.length) return !anchored || path.length === first.length;
  let position = first.length;
  for (let index = 0; index < rest.length - 1; index += 1) {
    const found = linearIndexOf(path, rest[index], position);
    if (found === -1) return false;
    position = found + rest[index].piece.length;
  }
  const last = rest[rest.length - 1].piece;
  if (!anchored) return linearIndexOf(path, rest[rest.length - 1], position) !== -1;
  return path.length - last.length >= position && path.endsWith(last);
}

/**
 * @param {object} [budget] optional shared work budget `{ remaining }`, counted in characters (path plus pattern
 *   length per rule tried). When it runs out the path is reported as not allowed, which is the cautious
 *   answer: the caller simply does not request that address.
 */
export function isPathAllowed(robots, path, userAgent, budget) {
  if (path === '/robots.txt') return true;
  if (path.length > MAX_MATCH_PATH_LENGTH) return false;
  let best = null;
  for (const rule of robotsRules(robots, userAgent)) {
    if (budget) {
      budget.remaining -= path.length + rule.pattern.length;
      if (budget.remaining < 0) return false;
    }
    rule.compiled ??= compilePattern(rule.pattern);
    if (!patternMatches(rule.compiled, path)) continue;
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule;
  }
  return !best || best.allow;
}
