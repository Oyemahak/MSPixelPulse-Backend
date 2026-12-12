// src/features/siteAudit/html.js
//
// Static HTML analysis for the public website audit. Pure functions over a string: no network, no DOM, no
// dependencies. The fetched page is untrusted and can be up to 1.5 MB, so the document is read with a
// single-pass tag scanner whose cost is linear in the input size. Paired constructs (comments, <script>,
// <style>, <title>...) are located with indexOf-style searches instead of lazy regular expressions, which
// would be quadratic on a hostile page such as a megabyte of "<!--" or "<script" with no closing tag.
//
// The check set and several helpers (decodeEntities, parseAttributes, JSON-LD type walk, link extraction,
// canonical comparison) are ported from the owner's Aurelion console audit engine
// (aurelion-workspace/apps/console/server/growth/audit.ts). Nothing returned from here contains raw page
// markup: only counts, booleans and a few strictly sanitised short tokens (schema.org type names, CMS name).

const MAX_TAGS = 120_000;
const MAX_TAG_LENGTH = 16_384;
const MAX_ATTR_SOURCE = 8_192;
const MAX_CAPTURE = 300;
const MAX_JSONLD_BLOCKS = 30;
const MAX_JSONLD_BYTES = 300_000;
const MAX_INTERNAL_LINKS = 200;
const MAX_LINK_RESOLVES = 2000;

// Elements whose content is text, not markup. <noscript> is treated the same way so that fallback markup is
// not counted as page content.
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'noscript', 'iframe', 'xmp', 'noembed', 'noframes']);
const RAW_CLOSERS = new Map([...RAW_TEXT].map((name) => [name, new RegExp(`</${name}(?=[\\s/>])`, 'gi')]));

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•' };

export function decodeEntities(text) {
  return String(text).replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,8});/gi, (match, entity) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

// For measuring text: a named entity outside the small table above (&eacute;, &euro; ...) still renders as one character.
const collapse = (text) => decodeEntities(text).replace(/&[a-z][a-z0-9]{1,30};/gi, '\uFFFD').replace(/\s+/g, ' ').trim();

export function parseAttributes(source) {
  const out = {};
  const text = String(source).slice(0, MAX_ATTR_SOURCE);
  for (const match of text.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const key = match[1].toLowerCase();
    if (!(key in out)) out[key] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return out;
}

const isLetter = (code) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
const isNameChar = (code) => isLetter(code) || (code >= 48 && code <= 57) || code === 45 || code === 58 || code === 95;

/**
 * Single-pass scanner. Calls onTag({ name, close, attrSource, rawStart, rawEnd }) for each tag and
 * onText(start, end) for text between tags. Returns { truncated } when the tag cap was reached.
 */
export function scanHtml(source, onTag, onText) {
  const length = source.length;
  let index = 0;
  let tags = 0;
  while (index < length) {
    const lt = source.indexOf('<', index);
    if (lt === -1) { onText(index, length); break; }
    if (lt > index) onText(index, lt);
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      index = end === -1 ? length : end + 3;
      continue;
    }
    const next = source.charCodeAt(lt + 1);
    const close = next === 47; // "/"
    const nameStart = lt + (close ? 2 : 1);
    if (!isLetter(source.charCodeAt(nameStart))) {
      if (next === 33 || next === 63) { // <!doctype ...>, <?xml ...?>
        const end = source.indexOf('>', lt + 1);
        index = end === -1 ? length : end + 1;
      } else {
        onText(lt, lt + 1);
        index = lt + 1;
      }
      continue;
    }
    let nameEnd = nameStart;
    while (nameEnd < length && nameEnd - nameStart < 48 && isNameChar(source.charCodeAt(nameEnd))) nameEnd += 1;
    const name = source.slice(nameStart, nameEnd).toLowerCase();
    // Find the ">" that ends the tag, skipping quoted attribute values (a quote only opens a value after "=").
    const limit = Math.min(length, nameEnd + MAX_TAG_LENGTH);
    let end = -1;
    let quote = 0;
    let previous = 0;
    for (let cursor = nameEnd; cursor < limit; cursor += 1) {
      const code = source.charCodeAt(cursor);
      if (quote) {
        if (code === quote) { quote = 0; previous = code; }
        continue;
      }
      if ((code === 34 || code === 39) && previous === 61) { quote = code; continue; }
      if (code === 62) { end = cursor; break; }
      if (code > 32) previous = code;
    }
    if (end === -1) {
      // Unterminated or oversized tag: drop the scanned window so the overall scan stays linear.
      index = limit;
      continue;
    }
    tags += 1;
    if (tags > MAX_TAGS) return { truncated: true };
    const tag = { name, close, attrSource: source.slice(nameEnd, end), rawStart: -1, rawEnd: -1 };
    index = end + 1;
    if (!close && RAW_TEXT.has(name)) {
      const closer = RAW_CLOSERS.get(name);
      closer.lastIndex = index;
      const found = closer.exec(source);
      tag.rawStart = index;
      if (!found) {
        tag.rawEnd = length;
        index = length;
      } else {
        tag.rawEnd = found.index;
        const gt = source.indexOf('>', found.index);
        index = gt === -1 ? length : gt + 1;
      }
    }
    onTag(tag);
  }
  return { truncated: false };
}

const INSECURE = /^\s*http:\/\//i;
const LANG_TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;
const UNLABELLED_INPUT_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image']);

const PLATFORM_HINTS = [
  ['WordPress', /\/wp-(content|includes)\//i],
  ['Shopify', /cdn\.shopify\.com|myshopify\.com/i],
  ['Wix', /wixstatic\.com|parastorage\.com/i],
  ['Squarespace', /squarespace-cdn\.com|static1\.squarespace\.com/i],
  ['Webflow', /website-files\.com|webflow\.(com|io)\//i],
  ['Framer', /framerusercontent\.com/i],
  ['GoDaddy Website Builder', /img1\.wsimg\.com/i],
  ['Duda', /irp\.cdn-website\.com/i],
  ['Weebly', /editmysite\.com|weebly\.com/i],
  ['Drupal', /\/sites\/default\/files\//i],
  ['Next.js', /\/_next\/static\//i],
  ['Nuxt', /\/_nuxt\//i],
];
const GENERATOR_NAMES = [
  ['WordPress', /wordpress/i], ['Wix', /wix/i], ['Squarespace', /squarespace/i], ['Shopify', /shopify/i],
  ['Webflow', /webflow/i], ['Joomla', /joomla/i], ['Drupal', /drupal/i], ['Ghost', /ghost/i], ['Hugo', /hugo/i],
  ['Jekyll', /jekyll/i], ['Gatsby', /gatsby/i], ['Astro', /astro/i], ['Framer', /framer/i], ['Elementor (WordPress)', /elementor/i],
  ['Moodle', /moodle/i], ['Blogger', /blogger/i], ['Typo3', /typo3/i], ['Docusaurus', /docusaurus/i], ['Eleventy', /eleventy/i],
];

/** Short display token from page-supplied text: letters, digits and a few separators only. */
export function safeToken(value, max = 40) {
  return String(value ?? '').replace(/[^A-Za-z0-9 ._-]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function jsonLdTypes(text) {
  const data = JSON.parse(text.trim().replace(/^<!\[CDATA\[|\]\]>$/g, ''));
  const types = new Set();
  let visited = 0;
  const walk = (value, depth) => {
    if (depth > 5 || !value || typeof value !== 'object' || visited > 500) return;
    visited += 1;
    if (Array.isArray(value)) { value.slice(0, 50).forEach((item) => walk(item, depth + 1)); return; }
    const type = value['@type'];
    (Array.isArray(type) ? type : [type]).forEach((item) => { if (typeof item === 'string') types.add(item); });
    if (value['@graph']) walk(value['@graph'], depth + 1);
  };
  walk(data, 0);
  return [...types];
}

function normalizeForCompare(href) {
  try {
    const url = new URL(href);
    url.hash = '';
    return url.origin.toLowerCase() + (url.pathname.replace(/\/+$/, '') || '/') + url.search;
  } catch {
    return href;
  }
}

/**
 * Reads the facts the audit needs from an HTML document.
 * @param {string} html
 * @param {{ finalUrl: string }} context  the URL the document was served from (for relative links)
 */
export function analyseHtml(html, { finalUrl }) {
  const source = String(html ?? '');
  const pageUrl = new URL(finalUrl);
  const secure = pageUrl.protocol === 'https:';

  const facts = {
    truncatedAnalysis: false,
    title: { count: 0, length: 0 },
    metaDescription: { count: 0, length: 0 },
    headings: { h1: 0, levels: [], skipped: 0, empty: 0 },
    lang: { present: false, valid: false },
    viewport: { present: false, deviceWidth: false, blocksZoom: false },
    canonical: { count: 0, conflicting: false, valid: false, selfReferencing: false, sameHost: false },
    robots: { noindex: false, nofollow: false },
    openGraph: { title: false, description: false, image: false },
    twitterCard: false,
    structuredData: { jsonLdBlocks: 0, invalidBlocks: 0, microdata: false, types: [] },
    favicon: { declared: false },
    images: { total: 0, missingAlt: 0 },
    formControls: { total: 0, unlabelled: 0 },
    links: { total: 0, withoutText: 0, internal: [] },
    mixedContent: { active: 0, passive: 0 },
    platform: { generator: '', hints: [] },
    content: { textLength: 0, appRoot: false },
    metaCsp: false,
  };

  let baseHref = '';
  let templateDepth = 0;
  let svgDepth = 0;
  let inHead = false;
  let labelDepth = 0;
  let anchor = null; // { text, labelled }
  let heading = null; // { text }
  const labelFor = new Set();
  const controls = [];
  const canonicals = [];
  const robotsDirectives = [];
  const types = new Set();
  const hints = new Set();
  const internal = new Set();
  const seenHrefs = new Set();
  let linkRoot = null;
  const ownHref = normalizeForCompare(pageUrl.href);

  const noteReference = (value) => {
    if (!value) return;
    for (const [label, pattern] of PLATFORM_HINTS) if (pattern.test(value)) hints.add(label);
  };
  const noteMixed = (value, kind) => { if (secure && value && INSECURE.test(value)) facts.mixedContent[kind] += 1; };
  const addType = (value) => {
    const token = safeToken(String(value).replace(/^https?:\/\/schema\.org\//i, ''), 40);
    if (token && types.size < 12) types.add(token);
  };
  const closeAnchor = () => {
    if (!anchor) return;
    facts.links.total += 1;
    if (!anchor.labelled && !collapse(anchor.text)) facts.links.withoutText += 1;
    anchor = null;
  };
  const closeHeading = () => {
    if (!heading) return;
    if (!heading.labelled && !collapse(heading.text)) facts.headings.empty += 1;
    heading = null;
  };

  const onText = (start, end) => {
    if (templateDepth) return;
    if (!anchor && !heading && (inHead || svgDepth)) return;
    const text = source.slice(start, end);
    if (anchor && anchor.text.length < MAX_CAPTURE) anchor.text += text.slice(0, MAX_CAPTURE);
    if (heading && heading.text.length < MAX_CAPTURE) heading.text += text.slice(0, MAX_CAPTURE);
    if (!inHead && !svgDepth) {
      const visible = text.replace(/\s+/g, ' ');
      if (visible !== ' ' && visible) facts.content.textLength += visible.length;
    }
  };

  const onTag = (tag) => {
    const { name, close } = tag;
    if (name === 'template') { templateDepth = Math.max(0, templateDepth + (close ? -1 : 1)); return; }
    if (templateDepth) return;
    if (close) {
      if (name === 'a') closeAnchor();
      else if (/^h[1-6]$/.test(name)) closeHeading();
      else if (name === 'label') labelDepth = Math.max(0, labelDepth - 1);
      else if (name === 'svg') svgDepth = Math.max(0, svgDepth - 1);
      else if (name === 'head') inHead = false;
      return;
    }
    if (/itemtype/i.test(tag.attrSource)) {
      const { itemtype } = parseAttributes(tag.attrSource);
      if (itemtype) { facts.structuredData.microdata = true; addType(itemtype.trim().split(/\s+/)[0]); }
    }
    switch (name) {
      case 'html': {
        if (!facts.lang.present) {
          const { lang } = parseAttributes(tag.attrSource);
          if (lang !== undefined && lang.trim()) facts.lang = { present: true, valid: LANG_TAG.test(lang.trim()) };
        }
        if (/data-wf-site/i.test(tag.attrSource)) hints.add('Webflow');
        return;
      }
      case 'head': inHead = true; return;
      case 'body': inHead = false; return;
      case 'base': {
        if (!baseHref) baseHref = parseAttributes(tag.attrSource).href || '';
        return;
      }
      case 'title': {
        if (svgDepth) {
          if (anchor && collapse(source.slice(tag.rawStart, Math.min(tag.rawEnd, tag.rawStart + MAX_CAPTURE)))) anchor.labelled = true;
          return;
        }
        facts.title.count += 1;
        if (facts.title.count === 1) facts.title.length = collapse(source.slice(tag.rawStart, Math.min(tag.rawEnd, tag.rawStart + 2000))).length;
        return;
      }
      case 'meta': {
        const attrs = parseAttributes(tag.attrSource);
        const key = (attrs.name || attrs.property || '').trim().toLowerCase();
        const content = (attrs.content ?? '').trim();
        if (key === 'description') {
          facts.metaDescription.count += 1;
          if (facts.metaDescription.count === 1) facts.metaDescription.length = collapse(content).length;
        } else if (key === 'viewport') {
          const maxScale = Number(/maximum-scale\s*=\s*([\d.]+)/i.exec(content)?.[1] ?? NaN);
          facts.viewport = {
            present: true,
            deviceWidth: /width\s*=\s*device-width/i.test(content),
            blocksZoom: /user-scalable\s*=\s*(no|0)\b/i.test(content) || (Number.isFinite(maxScale) && maxScale < 2),
          };
        } else if (key === 'robots' || key === 'googlebot') {
          robotsDirectives.push(content);
        } else if (key === 'generator') {
          if (!facts.platform.generator) {
            const known = GENERATOR_NAMES.find(([, pattern]) => pattern.test(content));
            facts.platform.generator = known ? known[0] : safeToken(content.replace(/\d[\d.]*.*$/, ''), 30);
          }
        } else if (key === 'og:title' || key === 'og:description' || key === 'og:image') {
          if (content) facts.openGraph[key.slice(3)] = true;
        } else if (key === 'twitter:card') {
          if (content) facts.twitterCard = true;
        }
        if ((attrs['http-equiv'] || '').trim().toLowerCase() === 'content-security-policy' && content) facts.metaCsp = true;
        return;
      }
      case 'link': {
        const attrs = parseAttributes(tag.attrSource);
        const rel = (attrs.rel || '').toLowerCase().split(/\s+/);
        const href = (attrs.href || '').trim();
        if (rel.includes('canonical')) canonicals.push(href);
        if (rel.includes('icon') || rel.includes('apple-touch-icon') || rel.includes('mask-icon')) { if (href) facts.favicon.declared = true; }
        if (rel.includes('stylesheet')) noteMixed(href, 'active');
        noteReference(href);
        return;
      }
      case 'script': {
        const attrs = parseAttributes(tag.attrSource);
        noteMixed(attrs.src, 'active');
        noteReference(attrs.src);
        if ((attrs.type || '').trim().toLowerCase() === 'application/ld+json' && facts.structuredData.jsonLdBlocks < MAX_JSONLD_BLOCKS) {
          facts.structuredData.jsonLdBlocks += 1;
          try {
            if (tag.rawEnd - tag.rawStart > MAX_JSONLD_BYTES) throw new Error('too large');
            jsonLdTypes(source.slice(tag.rawStart, tag.rawEnd)).forEach(addType);
          } catch {
            facts.structuredData.invalidBlocks += 1;
          }
        }
        return;
      }
      case 'iframe': noteMixed(parseAttributes(tag.attrSource).src, 'active'); return;
      case 'form': noteMixed(parseAttributes(tag.attrSource).action, 'active'); return;
      case 'object': noteMixed(parseAttributes(tag.attrSource).data, 'active'); return;
      case 'embed': noteMixed(parseAttributes(tag.attrSource).src, 'active'); return;
      case 'video': case 'audio': case 'source': noteMixed(parseAttributes(tag.attrSource).src, 'passive'); return;
      case 'img': {
        if (inHead) return;
        const attrs = parseAttributes(tag.attrSource);
        facts.images.total += 1;
        const decorative = attrs['aria-hidden'] === 'true' || ['presentation', 'none'].includes((attrs.role || '').toLowerCase());
        if (!('alt' in attrs) && !decorative) facts.images.missingAlt += 1;
        if (anchor && (attrs.alt || '').trim()) anchor.labelled = true;
        if (heading && (attrs.alt || '').trim()) heading.labelled = true;
        noteMixed(attrs.src, 'passive');
        noteReference(attrs.src);
        return;
      }
      case 'svg': {
        svgDepth += 1;
        if (anchor && /aria-label/i.test(tag.attrSource)) {
          const attrs = parseAttributes(tag.attrSource);
          if ((attrs['aria-label'] || '').trim() || attrs['aria-labelledby']) anchor.labelled = true;
        }
        if (/\/\s*$/.test(tag.attrSource)) svgDepth -= 1;
        return;
      }
      case 'a': {
        closeAnchor();
        const attrs = parseAttributes(tag.attrSource);
        if (!('href' in attrs)) return;
        anchor = { text: '', labelled: Boolean((attrs['aria-label'] || '').trim() || attrs['aria-labelledby'] || (attrs.title || '').trim()) };
        const href = attrs.href.trim();
        if (!href || href.startsWith('#') || /^(mailto|tel|javascript|data|sms|ftp|blob|file):/i.test(href)) return;
        if (internal.size >= MAX_INTERNAL_LINKS || href.length > 1024 || seenHrefs.has(href) || seenHrefs.size >= MAX_LINK_RESOLVES) return;
        seenHrefs.add(href);
        try {
          if (!linkRoot) {
            try { linkRoot = new URL(baseHref || pageUrl.href, pageUrl.href); } catch { linkRoot = pageUrl; }
          }
          const target = new URL(href, linkRoot);
          if ((target.protocol === 'http:' || target.protocol === 'https:') && target.origin === pageUrl.origin) {
            target.hash = '';
            if (normalizeForCompare(target.href) !== ownHref) internal.add(target.href);
          }
        } catch { /* unparseable href: not a link we can sample */ }
        return;
      }
      case 'label': {
        labelDepth += 1;
        const target = parseAttributes(tag.attrSource).for;
        if (target) labelFor.add(target);
        return;
      }
      case 'input': case 'select': case 'textarea': {
        const attrs = parseAttributes(tag.attrSource);
        if (name === 'input' && UNLABELLED_INPUT_TYPES.has((attrs.type || 'text').trim().toLowerCase())) return;
        controls.push({
          id: attrs.id || '',
          labelled: labelDepth > 0 || Boolean((attrs['aria-label'] || '').trim() || attrs['aria-labelledby'] || (attrs.title || '').trim()),
        });
        return;
      }
      case 'div': case 'main': case 'section': {
        if (/\bid\s*=/i.test(tag.attrSource) && /^(root|app|__next|__nuxt|svelte)$/.test(parseAttributes(tag.attrSource).id || '')) facts.content.appRoot = true;
        break;
      }
      default: break;
    }
    if (/^h[1-6]$/.test(name)) {
      closeHeading();
      const level = Number(name[1]);
      if (facts.headings.levels.length < 400) facts.headings.levels.push(level);
      if (level === 1) facts.headings.h1 += 1;
      heading = { text: '', labelled: /aria-label/i.test(tag.attrSource) };
    }
  };

  facts.truncatedAnalysis = scanHtml(source, onTag, onText).truncated;
  closeAnchor();
  closeHeading();

  let previousLevel = 0;
  for (const level of facts.headings.levels) {
    if (previousLevel && level > previousLevel + 1) facts.headings.skipped += 1;
    previousLevel = level;
  }

  facts.formControls.total = controls.length;
  facts.formControls.unlabelled = controls.filter((control) => !control.labelled && !(control.id && labelFor.has(control.id))).length;

  const distinct = [...new Set(canonicals)];
  facts.canonical.count = canonicals.length;
  facts.canonical.conflicting = distinct.length > 1;
  if (distinct.length === 1) {
    try {
      const target = new URL(distinct[0], pageUrl.href);
      if (distinct[0] && /^https?:$/.test(target.protocol)) {
        facts.canonical.valid = true;
        facts.canonical.selfReferencing = normalizeForCompare(target.href) === ownHref;
        facts.canonical.sameHost = target.hostname === pageUrl.hostname;
      }
    } catch { /* stays invalid */ }
  }

  const directives = robotsDirectives.join(',').toLowerCase();
  facts.robots.noindex = /\b(noindex|none)\b/.test(directives);
  facts.robots.nofollow = /\b(nofollow|none)\b/.test(directives);
  facts.structuredData.types = [...types];
  facts.platform.hints = [...hints];
  facts.links.internal = [...internal];
  return facts;
}

/** Counts <loc> entries in a sitemap body without a regular expression over the whole document. */
export function inspectSitemap(body) {
  const text = String(body ?? '');
  const head = text.slice(0, 4096).toLowerCase();
  if (/^\s*(<!doctype html|<html)/.test(head)) return { kind: 'html', entries: 0 };
  const kind = head.includes('<sitemapindex') ? 'index' : head.includes('<urlset') ? 'urlset' : 'unknown';
  let entries = 0;
  let position = 0;
  while (entries < 50_000) {
    const found = text.indexOf('<loc', position);
    if (found === -1) break;
    entries += 1;
    position = found + 4;
  }
  return { kind, entries };
}
