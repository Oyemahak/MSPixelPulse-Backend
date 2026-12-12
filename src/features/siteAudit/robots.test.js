import test from 'node:test';
import assert from 'node:assert/strict';
import { isPathAllowed, parseRobots, patternMatches, productToken, robotsRules } from './robots.js';

const UA = 'MSPixelPulseSiteAudit/1.0 (+https://mspixelpulse.com/free-website-audit)';

test('parses groups, rules and sitemaps', () => {
  const robots = parseRobots('﻿# comment\nUser-agent: *\nDisallow: /admin/ # trailing comment\nAllow: /admin/public\n\nUser-agent: Googlebot\nUser-agent: Bingbot\nDisallow:\n\nSitemap: https://a.example.org/sitemap.xml\nsitemap: /sitemap-2.xml\nCrawl-delay: 5\nnonsense line\n');
  assert.equal(robots.groups.length, 2);
  assert.deepEqual(robots.groups[0], { agents: ['*'], rules: [{ allow: false, pattern: '/admin/' }, { allow: true, pattern: '/admin/public' }] });
  assert.deepEqual(robots.groups[1], { agents: ['googlebot', 'bingbot'], rules: [] });
  assert.deepEqual(robots.sitemaps, ['https://a.example.org/sitemap.xml', '/sitemap-2.xml']);
});

test('longest match wins and Allow wins ties', () => {
  const robots = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/open\nDisallow: /tie\nAllow: /tie\n');
  assert.equal(isPathAllowed(robots, '/', UA), true);
  assert.equal(isPathAllowed(robots, '/private/x', UA), false);
  assert.equal(isPathAllowed(robots, '/private/open/page', UA), true);
  assert.equal(isPathAllowed(robots, '/tie', UA), true);
  assert.equal(isPathAllowed(robots, '/robots.txt', UA), true);
});

test('a group naming this tool overrides the wildcard group', () => {
  const robots = parseRobots('User-agent: *\nAllow: /\n\nUser-agent: MSPixelPulseSiteAudit\nDisallow: /\n');
  assert.equal(productToken(UA), 'mspixelpulsesiteaudit');
  assert.equal(robotsRules(robots, UA).length, 1);
  assert.equal(isPathAllowed(robots, '/any', UA), false);
  assert.equal(isPathAllowed(robots, '/any', 'Googlebot'), true);
});

test('disallow all, empty file and empty disallow', () => {
  assert.equal(isPathAllowed(parseRobots('User-agent: *\nDisallow: /'), '/', '*'), false);
  assert.equal(isPathAllowed(parseRobots(''), '/x', UA), true);
  assert.equal(isPathAllowed(parseRobots('User-agent: *\nDisallow:'), '/x', UA), true);
  assert.equal(isPathAllowed(parseRobots('User-agent: Googlebot\nDisallow: /'), '/', '*'), true);
  assert.equal(isPathAllowed(parseRobots('User-agent: Googlebot\nDisallow: /'), '/', 'Googlebot'), false);
});

test('wildcards and end anchors', () => {
  assert.equal(patternMatches('/a', '/abc'), true);
  assert.equal(patternMatches('/a$', '/abc'), false);
  assert.equal(patternMatches('/a$', '/a'), true);
  assert.equal(patternMatches('/*.pdf$', '/files/doc.pdf'), true);
  assert.equal(patternMatches('/*.pdf$', '/files/doc.pdf?x=1'), false);
  assert.equal(patternMatches('/*.pdf', '/files/doc.pdf?x=1'), true);
  assert.equal(patternMatches('/shop/*/reviews', '/shop/item-1/reviews/3'), true);
  assert.equal(patternMatches('/shop/*/reviews', '/shop/reviews'), false);
  assert.equal(patternMatches('*', '/anything'), true);
  assert.equal(patternMatches('/a*', '/a'), true);
  assert.equal(patternMatches('/a.b', '/aXb'), false, 'a dot is literal, not a regex wildcard');
  assert.equal(patternMatches('/a(b)+', '/a(b)+c'), true, 'regex metacharacters are literal');
  assert.equal(patternMatches('', '/x'), true);
});

test('a pattern with many wildcards cannot cause catastrophic backtracking', () => {
  const pattern = `/${'*a'.repeat(250)}*b`;
  const path = `/${'a'.repeat(2000)}`;
  const started = Date.now();
  assert.equal(patternMatches(pattern, path), false);
  const robots = parseRobots(`User-agent: *\n${`Disallow: ${pattern}\n`.repeat(500)}`);
  isPathAllowed(robots, path, UA);
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
});

test('oversized input is bounded', () => {
  const robots = parseRobots(`User-agent: *\n${'Disallow: /x\n'.repeat(10_000)}Disallow: /${'y'.repeat(5000)}\n${'Sitemap: https://a.example.org/s.xml\n'.repeat(100)}`);
  assert.ok(robots.groups[0].rules.length <= 2000);
  assert.ok(robots.sitemaps.length <= 20);
  assert.ok(robots.groups[0].rules.every((rule) => rule.pattern.length <= 512));
  assert.doesNotThrow(() => parseRobots(null));
});
