import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyseHtml, decodeEntities, inspectSitemap, parseAttributes, safeToken, scanHtml } from './html.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const good = analyseHtml(fixture('good.html'), { finalUrl: 'https://bakery.example.org/' });
const bad = analyseHtml(fixture('problems.html'), { finalUrl: 'https://problems.example.org/problems' });

test('good fixture: title, description, language and viewport', () => {
  assert.deepEqual(good.title, { count: 1, length: 'Maple Street Bakery & Café | Fresh bread in Brampton'.length });
  assert.equal(good.metaDescription.count, 1);
  assert.equal(good.metaDescription.length, 126);
  assert.deepEqual(good.lang, { present: true, valid: true });
  assert.deepEqual(good.viewport, { present: true, deviceWidth: true, blocksZoom: false });
  assert.deepEqual(good.robots, { noindex: false, nofollow: false }, 'a commented-out noindex is ignored');
});

test('good fixture: headings ignore script, style, template and comments', () => {
  assert.equal(good.headings.h1, 1);
  assert.deepEqual(good.headings.levels, [1, 2, 3, 3, 2]);
  assert.equal(good.headings.skipped, 0);
  assert.equal(good.headings.empty, 0);
});

test('good fixture: canonical, social tags, favicon, structured data and platform', () => {
  assert.deepEqual(good.canonical, { count: 1, conflicting: false, valid: true, selfReferencing: true, sameHost: true });
  assert.deepEqual(good.openGraph, { title: true, description: true, image: true });
  assert.equal(good.twitterCard, true);
  assert.equal(good.favicon.declared, true);
  assert.equal(good.structuredData.jsonLdBlocks, 1);
  assert.equal(good.structuredData.invalidBlocks, 0);
  assert.deepEqual(good.structuredData.types.sort(), ['Bakery', 'Thing', 'WebSite']);
  assert.equal(good.platform.generator, 'WordPress', 'version numbers are not echoed');
  assert.deepEqual(good.platform.hints, ['WordPress']);
});

test('good fixture: images, form fields and links', () => {
  assert.deepEqual(good.images, { total: 4, missingAlt: 0 }, 'decorative and empty-alt images are fine; noscript/template/script images are not counted');
  assert.deepEqual(good.formControls, { total: 5, unlabelled: 0 }, 'hidden and submit inputs are skipped; textarea content is not parsed as markup');
  assert.equal(good.links.total, 9);
  assert.equal(good.links.withoutText, 0, 'image alt, aria-label and svg <title> all count as link text');
  assert.deepEqual(good.links.internal, ['https://bakery.example.org/menu', 'https://bakery.example.org/about', 'https://bakery.example.org/contact', 'https://bakery.example.org/cart']);
  assert.deepEqual(good.mixedContent, { active: 0, passive: 0 });
  assert.equal(good.content.appRoot, false);
  assert.ok(good.content.textLength > 300);
  assert.equal(good.truncatedAnalysis, false);
});

test('problem fixture: title, robots, viewport, language', () => {
  assert.deepEqual(bad.title, { count: 2, length: 4 });
  assert.equal(bad.metaDescription.count, 0);
  assert.deepEqual(bad.lang, { present: false, valid: false });
  assert.deepEqual(bad.viewport, { present: true, deviceWidth: false, blocksZoom: true });
  assert.equal(bad.robots.noindex, true);
});

test('problem fixture: headings', () => {
  assert.equal(bad.headings.h1, 2);
  assert.deepEqual(bad.headings.levels, [2, 1, 1, 4, 2]);
  assert.equal(bad.headings.skipped, 1);
  assert.equal(bad.headings.empty, 1);
});

test('problem fixture: canonical, social tags, structured data', () => {
  assert.deepEqual(bad.canonical, { count: 1, conflicting: false, valid: true, selfReferencing: false, sameHost: false });
  assert.deepEqual(bad.openGraph, { title: true, description: false, image: false }, 'an empty og:image does not count');
  assert.equal(bad.twitterCard, false);
  assert.equal(bad.favicon.declared, false);
  assert.equal(bad.structuredData.jsonLdBlocks, 1);
  assert.equal(bad.structuredData.invalidBlocks, 1);
  assert.equal(bad.structuredData.microdata, true);
  assert.deepEqual(bad.structuredData.types, ['LocalBusiness']);
});

test('problem fixture: images, form fields, links, mixed content', () => {
  assert.deepEqual(bad.images, { total: 7, missingAlt: 4 });
  assert.deepEqual(bad.formControls, { total: 5, unlabelled: 4 }, 'a placeholder is not a label');
  assert.equal(bad.links.total, 11);
  assert.equal(bad.links.withoutText, 3, 'empty, whitespace-only and image-without-alt links');
  assert.deepEqual(bad.links.internal, [
    'https://problems.example.org/empty', 'https://problems.example.org/icon', 'https://problems.example.org/icon-ok', 'https://problems.example.org/spaces',
    'https://problems.example.org/named', 'https://problems.example.org/dup', 'https://problems.example.org/protocol-relative',
  ], 'deduplicated, same-origin only, without the page itself or iframe content');
  assert.deepEqual(bad.mixedContent, { active: 4, passive: 2 }, 'stylesheet, script, form action and iframe are active; image and video are passive');
  assert.equal(bad.content.appRoot, true);
});

test('mixed content is only counted on https pages', () => {
  const facts = analyseHtml('<html><body><script src="http://x.example.net/a.js"></script><img src="http://x.example.net/a.png" alt=""></body></html>', { finalUrl: 'http://plain.example.org/' });
  assert.deepEqual(facts.mixedContent, { active: 0, passive: 0 });
});

test('canonical variants', () => {
  const run = (head, url = 'https://site.example.org/page') => analyseHtml(`<html><head>${head}</head><body></body></html>`, { finalUrl: url }).canonical;
  assert.equal(run('').count, 0);
  assert.equal(run('<link rel="canonical" href="/page/">').selfReferencing, true, 'trailing slash and relative form');
  assert.equal(run('<link rel="CANONICAL" href="https://SITE.example.org/page">').selfReferencing, true);
  assert.equal(run('<link rel="canonical" href="/a"><link rel="canonical" href="/b">').conflicting, true);
  assert.equal(run('<link rel="canonical" href="/a"><link rel="canonical" href="/a">').conflicting, false);
  assert.equal(run('<link rel="canonical" href="">').valid, false);
  assert.equal(run('<link rel="canonical" href="javascript:alert(1)">').valid, false);
  assert.deepEqual(run('<link rel="canonical" href="/other">'), { count: 1, conflicting: false, valid: true, selfReferencing: false, sameHost: true });
});

test('robots meta variants', () => {
  const run = (content, name = 'robots') => analyseHtml(`<meta name="${name}" content="${content}">`, { finalUrl: 'https://a.example.org/' }).robots;
  assert.equal(run('index, follow').noindex, false);
  assert.equal(run('noindex').noindex, true);
  assert.equal(run('none').noindex, true);
  assert.equal(run('max-snippet:-1, NoIndex', 'googlebot').noindex, true);
  assert.equal(run('nofollow').nofollow, true);
  assert.equal(run('noindexing-is-not-a-directive').noindex, false);
});

test('language and viewport variants', () => {
  const lang = (attr) => analyseHtml(`<html ${attr}><body></body></html>`, { finalUrl: 'https://a.example.org/' }).lang;
  assert.deepEqual(lang('lang="fr"'), { present: true, valid: true });
  assert.deepEqual(lang('lang=pt-BR'), { present: true, valid: true });
  assert.deepEqual(lang('lang="english language"'), { present: true, valid: false });
  assert.deepEqual(lang('lang=""'), { present: false, valid: false });
  assert.deepEqual(lang('class="x"'), { present: false, valid: false });
  const viewport = (content) => analyseHtml(`<meta name="viewport" content="${content}">`, { finalUrl: 'https://a.example.org/' }).viewport;
  assert.equal(viewport('width=device-width').blocksZoom, false);
  assert.equal(viewport('width=device-width, maximum-scale=1').blocksZoom, true);
  assert.equal(viewport('width=device-width, maximum-scale=5').blocksZoom, false);
  assert.equal(viewport('width=device-width, user-scalable=0').blocksZoom, true);
  assert.equal(analyseHtml('<p>x</p>', { finalUrl: 'https://a.example.org/' }).viewport.present, false);
});

test('page-supplied names are reduced to safe tokens and never echo markup', () => {
  const facts = analyseHtml(
    '<meta name="generator" content="<script>alert(1)</script>Evil&quot;Builder 9.1">'
    + '<script type="application/ld+json">{"@type":"<img src=x onerror=alert(1)>"}</script>'
    + '<title><script>alert(2)</script></title>',
    { finalUrl: 'https://a.example.org/' },
  );
  const serialised = JSON.stringify(facts);
  assert.ok(!/[<>]/.test(serialised), 'no angle brackets leave the analyser');
  assert.ok(!serialised.includes('alert('), 'no script text leaves the analyser');
  assert.equal(safeToken('  Hello <b>World</b> & "friends"  '), 'Hello bWorldb friends');
  assert.equal(safeToken('x'.repeat(100)).length, 40);
});

test('base href is used for relative links', () => {
  const facts = analyseHtml('<base href="/shop/"><a href="item-1">One</a><a href="../about">About</a>', { finalUrl: 'https://a.example.org/index' });
  assert.deepEqual(facts.links.internal, ['https://a.example.org/shop/item-1', 'https://a.example.org/about']);
});

test('tag scanner handles quotes, comments and odd markup', () => {
  const tags = [];
  const texts = [];
  const source = '<a title="a > b" href=\'/x\'>one</a><!-- <b> --><br/>2 < 3<p data-x=it\'s>done</p><>';
  scanHtml(source, (tag) => tags.push((tag.close ? '/' : '') + tag.name), (start, end) => texts.push(source.slice(start, end)));
  assert.deepEqual(tags, ['a', '/a', 'br', 'p', '/p']);
  assert.deepEqual(texts, ['one', '2 ', '<', ' 3', 'done', '<', '>']);
  assert.equal(parseAttributes(' title="a > b" href=\'/x\' disabled data-n=5').title, 'a > b');
  assert.deepEqual(parseAttributes(' HREF="/a?x=1&amp;y=2" Disabled'), { href: '/a?x=1&y=2', disabled: '' });
  assert.equal(decodeEntities('&lt;p&gt; &#169; &#x1F600; &unknown; &amp;amp;'), '<p> © 😀 &unknown; &amp;');
});

test('hostile documents are analysed in linear time', () => {
  const size = 1_500_000;
  const cases = ['<!--', '<script', '<script>', '<a ', '<a "', '<a href="', '<title>', '<h1>', '<a href=x>', '<svg><title>', '<meta name="a', '<label>', '<img ', '<', '<<<<', '</', '<a href=/x><a', '<style>', '<noscript>', '<textarea>', '&amp;', '<p itemtype=x>', '"', '<a b=\'c" '];
  for (const piece of cases) {
    const html = piece.repeat(Math.floor(size / piece.length));
    const started = Date.now();
    analyseHtml(html, { finalUrl: 'https://a.example.org/' });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 3000, `${JSON.stringify(piece)} took ${elapsed} ms`);
  }
});

test('very large tag counts stop early and are reported as partial', () => {
  const facts = analyseHtml('<p>x</p>'.repeat(100_000), { finalUrl: 'https://a.example.org/' });
  assert.equal(facts.truncatedAnalysis, true);
});

test('empty and non-string input do not throw', () => {
  for (const value of ['', null, undefined, 42]) {
    const facts = analyseHtml(value, { finalUrl: 'https://a.example.org/' });
    assert.equal(facts.title.count, 0);
  }
});

test('sitemap inspection', () => {
  assert.deepEqual(inspectSitemap('<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://a/</loc></url><url><loc>https://a/b</loc></url></urlset>'), { kind: 'urlset', entries: 2 });
  assert.deepEqual(inspectSitemap('<sitemapindex><sitemap><loc>https://a/s1.xml</loc></sitemap></sitemapindex>'), { kind: 'index', entries: 1 });
  assert.deepEqual(inspectSitemap('<!DOCTYPE html><html><body>Not found</body></html>'), { kind: 'html', entries: 0 });
  assert.deepEqual(inspectSitemap('hello'), { kind: 'unknown', entries: 0 });
  assert.equal(inspectSitemap('<urlset>' + '<loc>'.repeat(60_000)).entries, 50_000);
});
