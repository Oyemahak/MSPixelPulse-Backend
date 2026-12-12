// src/features/siteAudit/checks.js
//
// Turns the facts gathered by the audit into the visitor-facing check list. Pure: no network.
//
// TONE RULE (applies to every string in this file): describe what was observed, in plain language, at its
// real severity. Never exaggerate a finding to pressure a visitor into buying something. "fail" is reserved
// for things that genuinely stop a page from being found, used safely or read; optional hardening is "info";
// anything we did not measure is "not_measured" and is never estimated.
//
// The verdict rules started from the owner's Aurelion console audit engine
// (aurelion-workspace/apps/console/server/growth/audit.ts) and were reworded and extended for public use.

export const STATUSES = ['pass', 'warn', 'fail', 'info', 'not_measured'];

export const GROUPS = [
  { id: 'search', label: 'Found by search engines' },
  { id: 'mobile_accessibility', label: 'Mobile & accessibility basics' },
  { id: 'security', label: 'Security' },
  { id: 'content_sharing', label: 'Content & sharing' },
  { id: 'speed', label: 'Speed signals' },
];

// `weight` orders the "most valuable fixes" list. It is not shown and is not a score.
export const CATALOGUE = {
  status_code: {
    group: 'search', label: 'Page loads successfully', weight: 100,
    why: 'Search engines and visitors can only use a page that answers with a success status. Error statuses are dropped from search results over time.',
    fix: 'Make sure this address returns status 200. If the page moved, redirect the old address to the new one with a permanent (301) redirect.',
  },
  indexability: {
    group: 'search', label: 'Allowed in search results', weight: 96,
    why: 'A "noindex" instruction tells search engines to leave the page out of their results, even when everything else is right.',
    fix: 'If the page should appear in search, remove "noindex" from the robots meta tag and from the X-Robots-Tag response header. Staging or private pages can keep it.',
  },
  robots_txt: {
    group: 'search', label: 'robots.txt', weight: 88,
    why: 'robots.txt tells crawlers which parts of a site they may request. A rule that blocks the whole site keeps search engines from reading any page.',
    fix: 'Check the file at /robots.txt. Remove any "Disallow: /" that applies to all crawlers unless the site is meant to stay private, and add a "Sitemap:" line.',
  },
  sitemap: {
    group: 'search', label: 'XML sitemap', weight: 50,
    why: 'A sitemap lists the pages you want indexed, which helps search engines discover new and updated pages sooner. Small sites can still be indexed without one.',
    fix: 'Publish a sitemap at /sitemap.xml (most site builders and SEO plugins can generate it), reference it in robots.txt, and submit it in Google Search Console.',
  },
  title: {
    group: 'search', label: 'Page title', weight: 86,
    why: 'The title is usually the clickable headline in search results and the label on the browser tab.',
    fix: 'Write one unique title per page, roughly 10 to 65 characters, that says what the page offers and for whom.',
  },
  meta_description: {
    group: 'search', label: 'Meta description', weight: 68,
    why: 'Search engines often show the meta description under the title. A clear one helps people decide to click; it is not a ranking factor on its own.',
    fix: 'Add a meta description of about 50 to 170 characters that summarises the page in plain words.',
  },
  h1: {
    group: 'search', label: 'Main heading (H1)', weight: 64,
    why: 'One clear main heading tells visitors, screen readers and search engines what the page is about.',
    fix: 'Use exactly one H1 for the page topic and H2/H3 for the sections under it.',
  },
  canonical: {
    group: 'search', label: 'Canonical address', weight: 54,
    why: 'A canonical link tells search engines which address is the main one when the same content is reachable at several addresses.',
    fix: 'Add a single <link rel="canonical"> in the page head that points to the preferred address of this page.',
  },
  structured_data: {
    group: 'search', label: 'Structured data', weight: 38,
    why: 'Structured data (schema.org) describes the business, products or articles in a machine-readable way and can make a page eligible for richer search results. It is optional.',
    fix: 'Add JSON-LD that matches what is visibly on the page (for example Organization, LocalBusiness or Article) and test it with Google\'s Rich Results Test.',
  },
  server_content: {
    group: 'search', label: 'Content readable without JavaScript', weight: 60,
    why: 'This audit, like some crawlers and link previews, reads the HTML before any JavaScript runs. If the text only appears after scripts run, it can be indexed later or less reliably.',
    fix: 'Serve the main text in the initial HTML (server rendering or prerendering), then confirm with the URL Inspection tool in Google Search Console.',
  },
  broken_links: {
    group: 'search', label: 'Internal links (small sample)', weight: 66,
    why: 'Links that lead to missing pages frustrate visitors and waste the attention search engines give a site.',
    fix: 'Update or remove the links listed here, or redirect the missing addresses to the right pages.',
  },
  viewport: {
    group: 'mobile_accessibility', label: 'Mobile viewport tag', weight: 90,
    why: 'Without a viewport tag, phones render the page at desktop width and shrink it, so text becomes tiny. This is a markup check, not a test on a real device.',
    fix: 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> to the page head and avoid settings that stop people zooming.',
  },
  lang: {
    group: 'mobile_accessibility', label: 'Page language', weight: 48,
    why: 'The lang attribute lets screen readers pronounce the text correctly and helps browsers offer translation.',
    fix: 'Set the language on the html element, for example <html lang="en">.',
  },
  heading_order: {
    group: 'mobile_accessibility', label: 'Heading order', weight: 26,
    why: 'People using screen readers often navigate by headings. Levels that skip (an H2 followed by an H4) make the outline harder to follow.',
    fix: 'Use heading levels in order (H1, then H2, then H3) and style them with CSS instead of picking a level for its size.',
  },
  image_alt: {
    group: 'mobile_accessibility', label: 'Image alternative text', weight: 60,
    why: 'Alternative text is what screen readers announce and what shows when an image fails to load. Search engines use it to understand images too.',
    fix: 'Give informative images a short alt description. Purely decorative images should have an empty alt attribute (alt="").',
  },
  form_labels: {
    group: 'mobile_accessibility', label: 'Form field labels', weight: 52,
    why: 'A field without a label is announced as just "edit text" by screen readers, and placeholder text disappears as soon as someone types.',
    fix: 'Connect a visible <label> to every field (matching for/id), or add an aria-label where a visible label is not possible.',
  },
  link_text: {
    group: 'mobile_accessibility', label: 'Links with readable text', weight: 46,
    why: 'A link with no text (often an icon or an image without alt text) gives screen reader users and search engines nothing to describe where it goes.',
    fix: 'Add visible text, an aria-label, or alt text on the image inside each link.',
  },
  https: {
    group: 'security', label: 'HTTPS', weight: 100,
    why: 'HTTPS encrypts what visitors send and receive. Browsers label plain http pages "Not secure", and search engines prefer the secure version.',
    fix: 'Install a TLS certificate (most hosts include a free one) and redirect every http address to https with a permanent redirect.',
  },
  mixed_content: {
    group: 'security', label: 'Mixed content', weight: 80,
    why: 'When a secure page loads files over plain http, browsers block the scripts and styles and may flag the page, which can break layout or features.',
    fix: 'Change those references to https (or to relative addresses) in the page templates and content.',
  },
  hsts: {
    group: 'security', label: 'Strict-Transport-Security header', weight: 12,
    why: 'This optional header tells browsers to always use HTTPS for the site, which protects visitors on the very first request after they have visited once.',
    fix: 'Once every page works over HTTPS, send "Strict-Transport-Security: max-age=31536000" from the server or CDN.',
  },
  content_type_options: {
    group: 'security', label: 'X-Content-Type-Options header', weight: 10,
    why: 'This optional header stops browsers from guessing file types, which closes off a class of content-sniffing attacks.',
    fix: 'Send "X-Content-Type-Options: nosniff" from the server or CDN.',
  },
  frame_protection: {
    group: 'security', label: 'Content-Security-Policy or frame protection', weight: 10,
    why: 'These optional headers limit where the page can be embedded and what it may load, which reduces the impact of clickjacking and injected scripts.',
    fix: 'Send "X-Frame-Options: SAMEORIGIN" or a Content-Security-Policy with a frame-ancestors rule. A full CSP needs testing so it does not block your own scripts.',
  },
  social_cards: {
    group: 'content_sharing', label: 'Link preview tags (Open Graph / Twitter card)', weight: 42,
    why: 'When someone shares the page in chat or on social media, these tags supply the preview title, description and image.',
    fix: 'Add og:title, og:description and og:image (an absolute image address) to the page head, plus twitter:card for large previews on X.',
  },
  favicon: {
    group: 'content_sharing', label: 'Favicon', weight: 20,
    why: 'The favicon identifies the site in browser tabs, bookmarks and some search results.',
    fix: 'Add <link rel="icon" href="/favicon.ico"> (or an SVG/PNG icon) to the page head.',
  },
  platform: {
    group: 'content_sharing', label: 'Platform hint', weight: 0,
    why: 'Knowing what a site is built with helps when planning fixes. This is context, not a problem.',
    fix: '',
  },
  response_time: {
    group: 'speed', label: 'Server response time', weight: 44,
    why: 'Everything else on the page waits for the first response from the server. This is one measurement from our server, not from your visitors\' devices or locations.',
    fix: 'If this is consistently slow, look at hosting, caching and a CDN. Confirm with real-user data in Google Search Console before changing anything.',
  },
  html_size: {
    group: 'speed', label: 'HTML size', weight: 30,
    why: 'Very large HTML documents take longer to download and process, especially on phones.',
    fix: 'Remove unused inline scripts, styles and data from the HTML and load long lists in smaller pieces.',
  },
  compression: {
    group: 'speed', label: 'Text compression', weight: 40,
    why: 'Compressing HTML with gzip or Brotli typically cuts the transfer size by more than half at no cost to visitors.',
    fix: 'Turn on gzip or Brotli compression for text files in the web server, host or CDN settings.',
  },
  pagespeed: {
    group: 'speed', label: 'Google PageSpeed lab test', weight: 58,
    why: 'Google\'s PageSpeed test loads the page in a simulated phone and reports how quickly it becomes usable. It is a lab simulation, not real visitor data.',
    fix: 'Open the full PageSpeed Insights report for this page and work through its largest opportunities first, usually images, unused scripts and render-blocking files.',
  },
};

const ORDER = Object.keys(CATALOGUE);
const plural = (count, word, pluralWord = `${word}s`) => `${count} ${count === 1 ? word : pluralWord}`;
const kb = (bytes) => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);

/**
 * @param {object} input
 * @param {object} input.page       safeFetch result for the audited page (+ requestedHttps, httpsUnavailable)
 * @param {object|null} input.facts analyseHtml result, or null when the response was not analysable HTML
 * @param {object} input.extras     { httpProbe, robots, sitemap, favicon, links, pagespeed } (each may be null)
 */
export function buildChecks({ page, facts, extras = {} }) {
  const results = new Map();
  // `fix` overrides the catalogue's generic advice when the finding calls for something more specific.
  const set = (id, status, finding, fix) => results.set(id, { status, finding, fix });
  const headers = page.headers || {};
  const secure = page.finalUrl.startsWith('https:');
  const ok = page.status >= 200 && page.status < 300;

  // ---- Page status -------------------------------------------------------------------------------------
  const hops = page.redirects?.length ? ` after ${plural(page.redirects.length, 'redirect')}` : '';
  if (ok) set('status_code', 'pass', `The page answered with status ${page.status}${hops}.`);
  else if (page.status >= 300 && page.status < 400) set('status_code', 'warn', `The page answered with a redirect status (${page.status}) that we could not follow.`);
  else set('status_code', 'fail', `The page answered with error status ${page.status}${hops}.`);

  // ---- HTTPS -------------------------------------------------------------------------------------------
  const probe = extras.httpProbe;
  if (!secure) {
    set('https', 'fail', page.httpsUnavailable
      ? 'The secure https address did not respond, so we audited the plain http version. Visitors are not protected by encryption.'
      : 'This page is served over plain http, without encryption, and does not redirect to https.');
  } else if (page.upgradedFromHttp || probe?.outcome === 'redirects') {
    set('https', 'pass', 'The page is served over HTTPS and the plain http address redirects to it.');
  } else if (probe?.outcome === 'serves_http') {
    set('https', 'warn', 'The page is served over HTTPS, but the plain http address also loads without redirecting to it.', 'Keep the certificate you have and add a permanent (301) redirect from every http address to its https version, in your hosting or site settings.');
  } else if (probe?.outcome === 'unreachable') {
    set('https', 'pass', 'The page is served over HTTPS. The plain http address did not answer, so visitors cannot land on an insecure copy.');
  } else {
    set('https', 'pass', 'The page is served over HTTPS. We did not confirm how the plain http address behaves.');
  }

  // ---- Security headers (informational) ----------------------------------------------------------------
  const hsts = headers['strict-transport-security'];
  const maxAge = Number(/max-age\s*=\s*"?(\d+)/i.exec(hsts || '')?.[1] ?? NaN);
  if (!secure) set('hsts', 'not_measured', 'Only applies once the page is served over HTTPS.');
  else if (!hsts) set('hsts', 'info', 'No Strict-Transport-Security header was sent. This is optional hardening, not an error.');
  else if (maxAge >= 15_552_000) set('hsts', 'pass', 'A Strict-Transport-Security header is sent with a long lifetime.');
  else set('hsts', 'info', 'A Strict-Transport-Security header is sent, with a lifetime shorter than the commonly recommended six months.');

  set('content_type_options', /nosniff/i.test(headers['x-content-type-options'] || '') ? 'pass' : 'info',
    /nosniff/i.test(headers['x-content-type-options'] || '')
      ? 'The X-Content-Type-Options: nosniff header is sent.'
      : 'No X-Content-Type-Options: nosniff header was sent. This is optional hardening, not an error.');

  const csp = headers['content-security-policy'];
  const frameAncestors = /frame-ancestors\s+[^;]+/i.test(csp || '');
  const xfo = /deny|sameorigin/i.test(headers['x-frame-options'] || '');
  if (frameAncestors || xfo) set('frame_protection', 'pass', csp ? 'A Content-Security-Policy header is sent and the page limits where it can be embedded.' : 'The page limits where it can be embedded (X-Frame-Options).');
  else if (csp || facts?.metaCsp) set('frame_protection', 'pass', 'A Content-Security-Policy is in place. It does not restrict embedding in other sites, which is optional.');
  else set('frame_protection', 'info', 'No Content-Security-Policy or X-Frame-Options header was sent. This is optional hardening, not an error.');

  // ---- Speed signals -----------------------------------------------------------------------------------
  const ttfb = page.headersMs;
  const measuredNote = 'One measurement from our server, not from a visitor\'s device.';
  if (typeof ttfb !== 'number') set('response_time', 'not_measured', 'Response time was not recorded for this audit.');
  else if (ttfb < 800) set('response_time', 'pass', `The server started responding in ${ttfb} ms. ${measuredNote}`);
  else set('response_time', 'warn', `The server took ${(ttfb / 1000).toFixed(1)} s to start responding. ${measuredNote} A single slow reading can be a one-off.`);

  const encoding = String(headers['content-encoding'] || '').toLowerCase().trim();
  const isHtml = Boolean(facts);
  if (!isHtml) {
    set('html_size', 'not_measured', 'Not checked because the response was not an HTML page we could read.');
    set('compression', 'not_measured', 'Not checked because the response was not an HTML page we could read.');
  } else {
    if (page.truncated) set('html_size', 'warn', `The HTML is larger than ${kb(page.bytes)}. We analysed the first ${kb(page.bytes)} only.`);
    else if (page.bytes > 500_000) set('html_size', 'warn', `The HTML document is ${kb(page.bytes)} before images, styles and scripts, which is large.`);
    else set('html_size', 'pass', `The HTML document is ${kb(page.bytes)} before images, styles and scripts.`);

    if (['gzip', 'x-gzip', 'br', 'deflate', 'zstd'].includes(encoding)) {
      const label = encoding === 'br' ? 'Brotli' : encoding === 'zstd' ? 'Zstandard' : encoding.replace('x-', '');
      const saved = page.wireBytes && page.wireBytes < page.bytes && !page.truncated ? ` (${kb(page.wireBytes)} transferred for ${kb(page.bytes)} of HTML)` : '';
      set('compression', 'pass', `The HTML is delivered compressed with ${label}${saved}.`);
    } else if (page.bytes < 1400) {
      set('compression', 'pass', 'The HTML is small enough that compression would make no practical difference.');
    } else {
      set('compression', 'warn', `The HTML (${kb(page.bytes)}) was sent without gzip or Brotli compression, although our request said it accepts both.`);
    }
  }

  const speed = extras.pagespeed;
  if (!speed || speed.state === 'not_configured') {
    set('pagespeed', 'not_measured', 'Google PageSpeed lab scores were not measured in this audit, and we do not estimate them. You can run the official free test at pagespeed.web.dev.');
  } else if (speed.state === 'unavailable') {
    set('pagespeed', 'not_measured', 'Google PageSpeed did not return a result within our time limit, and we do not estimate scores. You can run the official free test at pagespeed.web.dev.');
  } else {
    const { performanceScore, lcpMs, cls, tbtMs } = speed.lab;
    const seconds = (ms) => (ms === null ? 'n/a' : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);
    const details = `Largest Contentful Paint ${seconds(lcpMs)}, Cumulative Layout Shift ${cls === null ? 'n/a' : cls.toFixed(2)}, Total Blocking Time ${seconds(tbtMs)}`;
    const status = performanceScore === null ? 'info' : performanceScore >= 90 ? 'pass' : performanceScore >= 50 ? 'warn' : 'fail';
    set('pagespeed', status, `Google PageSpeed lab test (simulated phone): performance ${performanceScore ?? 'n/a'} out of 100. ${details}. Lab results vary between runs.`);
  }

  // ---- Site-level crawl signals ------------------------------------------------------------------------
  const robots = extras.robots;
  if (!robots || robots.state === 'not_checked') set('robots_txt', 'not_measured', 'robots.txt was not checked in this audit.');
  else if (robots.state === 'unreachable') set('robots_txt', 'not_measured', 'robots.txt could not be fetched, so it was not checked.');
  else if (robots.state === 'missing') set('robots_txt', 'info', 'No robots.txt file was found. Search engines crawl everything by default, so this is not an error.');
  else if (robots.state === 'server_error') set('robots_txt', 'warn', `robots.txt answered with a server error (${robots.httpStatus}). Crawlers may pause crawling the site until it works.`);
  else if (robots.blocksGoogle && robots.blocksOthers) set('robots_txt', 'fail', 'robots.txt tells search engines, Google included, not to crawl this page.');
  else if (robots.blocksGoogle) set('robots_txt', 'fail', 'robots.txt tells Google not to crawl this page.');
  else if (robots.blocksOthers) set('robots_txt', 'warn', 'robots.txt allows Google to crawl this page but its general rules (User-agent: *) block other crawlers, such as Bing, from it.');
  else set('robots_txt', 'pass', `robots.txt allows search engines to crawl this page${robots.sitemaps ? ` and lists ${plural(robots.sitemaps, 'sitemap')}` : '. It does not list a sitemap'}.`);

  const sitemap = extras.sitemap;
  if (!sitemap || sitemap.state === 'not_checked') set('sitemap', 'not_measured', 'The sitemap was not checked in this audit.');
  else if (sitemap.state === 'found') set('sitemap', 'pass', `An XML sitemap was found ${sitemap.declared ? 'through robots.txt' : 'at /sitemap.xml'}${sitemap.entries ? ` listing ${sitemap.partial ? 'at least ' : ''}${plural(sitemap.entries, sitemap.kind === 'index' ? 'child sitemap' : 'address', sitemap.kind === 'index' ? 'child sitemaps' : 'addresses')}` : ''}.`);
  else if (sitemap.state === 'empty') set('sitemap', 'warn', 'A sitemap file exists but lists no addresses.');
  else if (sitemap.state === 'external') set('sitemap', 'info', 'robots.txt lists a sitemap on a different host name, which this audit does not open.');
  else if (sitemap.state === 'compressed') set('sitemap', 'info', 'robots.txt lists a compressed (.gz) sitemap, which this audit does not open.');
  else if (sitemap.state === 'unreachable') set('sitemap', 'not_measured', 'The sitemap could not be fetched, so it was not checked.');
  else if (sitemap.declared) set('sitemap', 'warn', 'robots.txt lists a sitemap, but that address did not return a valid XML sitemap.');
  else set('sitemap', 'warn', 'No XML sitemap was found at /sitemap.xml or in robots.txt.');

  // ---- Page-level checks -------------------------------------------------------------------------------
  const PAGE_ONLY = ['indexability', 'title', 'meta_description', 'h1', 'canonical', 'structured_data', 'server_content', 'broken_links', 'viewport', 'lang', 'heading_order', 'image_alt', 'form_labels', 'link_text', 'mixed_content', 'social_cards', 'platform'];
  if (!facts || !ok) {
    const reason = !ok ? `Not checked because the page answered with status ${page.status}.` : 'Not checked because the response was not an HTML page we could read.';
    for (const id of PAGE_ONLY) set(id, 'not_measured', reason);
    // noindex can also arrive as a header on any response type.
    if (/\b(noindex|none)\b/i.test(headers['x-robots-tag'] || '')) set('indexability', 'fail', 'The server sends an X-Robots-Tag header that asks search engines not to index this address. If that is deliberate, you can ignore this.');
  } else {
    const headerNoindex = /\b(noindex|none)\b/i.test(headers['x-robots-tag'] || '');
    if (facts.robots.noindex || headerNoindex) {
      set('indexability', 'fail', `This page asks search engines not to index it (noindex in the ${facts.robots.noindex ? 'robots meta tag' : 'X-Robots-Tag header'}). If that is deliberate, for example on a private or staging page, you can ignore this.`);
    } else {
      set('indexability', 'pass', 'Nothing on the page asks search engines to keep it out of their results.');
    }

    const { title } = facts;
    if (!title.count) set('title', 'fail', 'The page has no <title> element.');
    else if (!title.length) set('title', 'fail', 'The page title is empty.');
    else if (title.count > 1) set('title', 'warn', `The page has ${title.count} <title> elements. Browsers and search engines use only the first.`);
    else if (title.length < 10) set('title', 'warn', `The page title is ${plural(title.length, 'character')} long, which is very short.`);
    else if (title.length > 65) set('title', 'warn', `The page title is ${title.length} characters long and may be cut off in search results.`);
    else set('title', 'pass', `The page has one title, ${title.length} characters long.`);

    const description = facts.metaDescription;
    if (!description.count) set('meta_description', 'warn', 'The page has no meta description, so search engines will pick their own snippet from the page text.');
    else if (!description.length) set('meta_description', 'warn', 'The meta description is empty.');
    else if (description.length < 50) set('meta_description', 'warn', `The meta description is ${description.length} characters long, which is short.`);
    else if (description.length > 170) set('meta_description', 'warn', `The meta description is ${description.length} characters long and may be cut off in search results.`);
    else set('meta_description', 'pass', `The page has a meta description, ${description.length} characters long.`);

    const { headings } = facts;
    if (headings.h1 === 1) set('h1', 'pass', 'The page has exactly one H1 heading.');
    else if (headings.h1 === 0) set('h1', 'warn', 'No H1 heading was found in the HTML.');
    else set('h1', 'warn', `The page has ${headings.h1} H1 headings. One main heading is easier to understand.`);

    if (!headings.levels.length) set('heading_order', 'info', 'No headings were found in the HTML, so there is no order to check.');
    else if (headings.skipped) set('heading_order', 'warn', `Heading levels skip in ${plural(headings.skipped, 'place')} (for example an H2 followed directly by an H4).`);
    else if (headings.empty) set('heading_order', 'warn', `${plural(headings.empty, 'heading')} ${headings.empty === 1 ? 'has' : 'have'} no text.`);
    else set('heading_order', 'pass', `The ${plural(headings.levels.length, 'heading')} on the page follow a logical order.`);

    const { canonical } = facts;
    if (!canonical.count) set('canonical', 'warn', 'The page has no canonical link. That is fine for many small sites, but it helps when the same page is reachable at several addresses.');
    else if (canonical.conflicting) set('canonical', 'warn', `The page has ${canonical.count} canonical links that point to different addresses, so search engines may ignore them.`);
    else if (!canonical.valid) set('canonical', 'warn', 'The canonical link does not contain a valid web address.');
    else if (canonical.selfReferencing) set('canonical', 'pass', 'The canonical link points to this page.');
    else set('canonical', 'warn', `The canonical link points to a different address${canonical.sameHost ? ' on the same site' : ' on another domain'}. That is right only if this page is a duplicate of that one.`);

    const data = facts.structuredData;
    const typeList = data.types.length ? ` Types: ${data.types.join(', ')}.` : '';
    if (data.invalidBlocks) set('structured_data', 'warn', `${data.invalidBlocks} of ${plural(data.jsonLdBlocks, 'JSON-LD block')} could not be read as valid JSON, so search engines will ignore ${data.invalidBlocks === 1 ? 'it' : 'them'}.${typeList}`);
    else if (data.jsonLdBlocks || data.microdata) set('structured_data', 'pass', `Structured data is present.${typeList || ' No schema.org types were declared.'}`);
    else set('structured_data', 'info', 'No structured data was found. It is optional, and useful mainly for businesses, products, articles and events.');

    const { content } = facts;
    if (content.textLength < 200 && content.appRoot) set('server_content', 'warn', 'The HTML we received contains very little text and looks like a JavaScript application shell. This audit reads the page before scripts run, so some results here may differ from what visitors see.');
    else if (content.textLength < 50) set('server_content', 'warn', 'The HTML we received contains almost no readable text before scripts run.');
    else set('server_content', 'pass', 'The main text is present in the HTML without needing JavaScript.');

    const { viewport } = facts;
    const markupNote = 'This is a markup check, not a test on a real phone.';
    if (!viewport.present) set('viewport', 'fail', `The page has no viewport meta tag, so phones will show it at desktop width. ${markupNote}`);
    else if (!viewport.deviceWidth) set('viewport', 'warn', `The viewport meta tag does not set width=device-width. ${markupNote}`);
    else if (viewport.blocksZoom) set('viewport', 'warn', `The viewport tag is present but stops people from zooming in, which makes small text hard to read. ${markupNote}`);
    else set('viewport', 'pass', `The page has a mobile viewport tag. ${markupNote}`);

    if (!facts.lang.present) set('lang', 'warn', 'The html element has no lang attribute.');
    else if (!facts.lang.valid) set('lang', 'warn', 'The lang attribute on the html element is not a valid language code.');
    else set('lang', 'pass', 'The page declares its language.');

    const { images } = facts;
    if (!images.total) set('image_alt', 'info', 'No <img> elements were found in the HTML, so there was nothing to check.');
    else if (!images.missingAlt) set('image_alt', 'pass', `All ${plural(images.total, 'image')} in the HTML have an alt attribute. We did not judge how well the text describes them.`);
    else set('image_alt', images.total >= 4 && images.missingAlt * 2 > images.total ? 'fail' : 'warn', `${images.missingAlt} of ${plural(images.total, 'image')} in the HTML ${images.missingAlt === 1 ? 'has' : 'have'} no alt attribute.`);

    const { formControls } = facts;
    if (!formControls.total) set('form_labels', 'info', 'No form fields were found in the HTML, so there was nothing to check.');
    else if (!formControls.unlabelled) set('form_labels', 'pass', `All ${plural(formControls.total, 'form field')} in the HTML ${formControls.total === 1 ? 'has' : 'have'} a label.`);
    else set('form_labels', 'warn', `${formControls.unlabelled} of ${plural(formControls.total, 'form field')} in the HTML ${formControls.unlabelled === 1 ? 'has' : 'have'} no label that a screen reader can announce.`);

    const linkFacts = facts.links;
    if (!linkFacts.total) set('link_text', 'info', 'No links were found in the HTML, so there was nothing to check.');
    else if (!linkFacts.withoutText) set('link_text', 'pass', `All ${plural(linkFacts.total, 'link')} in the HTML have readable text.`);
    else set('link_text', 'warn', `${linkFacts.withoutText} of ${plural(linkFacts.total, 'link')} in the HTML ${linkFacts.withoutText === 1 ? 'has' : 'have'} no readable text.`);

    const mixed = facts.mixedContent;
    if (!secure) set('mixed_content', 'not_measured', 'Only applies once the page is served over HTTPS.');
    else if (mixed.active) set('mixed_content', 'fail', `${plural(mixed.active, 'script, stylesheet, frame or form')} on this secure page ${mixed.active === 1 ? 'is' : 'are'} referenced over plain http. Browsers block these.`);
    else if (mixed.passive) set('mixed_content', 'warn', `${plural(mixed.passive, 'image or media file')} on this secure page ${mixed.passive === 1 ? 'is' : 'are'} referenced over plain http.`);
    else set('mixed_content', 'pass', 'No insecure (http) file references were found in the HTML of this secure page.');

    const og = facts.openGraph;
    const missing = ['title', 'description', 'image'].filter((key) => !og[key]).map((key) => `og:${key}`);
    if (!missing.length) set('social_cards', 'pass', `Open Graph title, description and image are set${facts.twitterCard ? ', along with a Twitter card' : ''}.`);
    else if (missing.length === 3) set('social_cards', 'warn', 'No Open Graph tags were found, so shared links will show a plain address or a guessed preview.');
    else set('social_cards', 'warn', `Some link preview tags are missing: ${missing.join(', ')}.`);

    const names = [...new Set([facts.platform.generator, ...facts.platform.hints].filter(Boolean))].slice(0, 3);
    set('platform', 'info', names.length
      ? `The page appears to be built with ${names.join(' and ')}, based on hints in the markup. This is a guess, not a certainty.`
      : 'The markup does not reveal which platform or site builder is used.');

    const links = extras.links;
    if (!links || links.state === 'not_checked') set('broken_links', 'not_measured', 'The link sample was not run in this audit.');
    else if (links.state === 'none') set('broken_links', 'info', 'No internal links were found in the HTML to sample.');
    else if (links.state === 'disallowed') set('broken_links', 'not_measured', 'This site\'s robots.txt asks automated tools not to request its pages, so we did not sample any links.');
    else if (links.broken.length) set('broken_links', 'fail', `${links.broken.length} of the ${plural(links.checked, 'internal link')} we sampled did not load: ${links.broken.join(', ')}.`);
    else if (!links.checked) set('broken_links', 'not_measured', 'The sampled links did not answer in time, so we could not tell whether they work.');
    else set('broken_links', 'pass', `All ${plural(links.checked, 'internal link')} we sampled loaded. This is a small sample, not a full crawl.`);
  }

  if (!results.has('favicon')) {
    const favicon = extras.favicon;
    if (facts?.favicon.declared) set('favicon', 'pass', 'The page declares a favicon.');
    else if (!facts) set('favicon', 'not_measured', 'Not checked because the response was not an HTML page we could read.');
    else if (!favicon || favicon.state === 'not_checked') set('favicon', 'not_measured', 'The page does not declare a favicon, and we did not check /favicon.ico.');
    else if (favicon.state === 'found') set('favicon', 'pass', 'A favicon is available at /favicon.ico.');
    else set('favicon', 'warn', 'No favicon is declared in the page and none was found at /favicon.ico.');
  }

  return ORDER.map((id) => {
    const entry = CATALOGUE[id];
    const result = results.get(id) || { status: 'not_measured', finding: 'This check was not run in this audit.' };
    return { id, group: entry.group, label: entry.label, status: result.status, finding: result.finding, why: entry.why, fix: result.fix || entry.fix };
  });
}

/** Counts plus the handful of fixes most worth doing first. No grade and no invented score. */
export function summarise(checks) {
  const counts = { pass: 0, warn: 0, fail: 0, info: 0, not_measured: 0 };
  for (const check of checks) counts[check.status] += 1;
  const measured = counts.pass + counts.warn + counts.fail;
  const topFixes = checks
    .filter((check) => check.status === 'fail' || check.status === 'warn')
    .map((check) => ({ check, rank: CATALOGUE[check.id].weight + (check.status === 'fail' ? 40 : 0) }))
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 5)
    .map(({ check }) => ({ id: check.id, label: check.label, status: check.status, finding: check.finding, fix: check.fix }));
  return {
    passed: counts.pass,
    warnings: counts.warn,
    failed: counts.fail,
    info: counts.info,
    notMeasured: counts.not_measured,
    measured,
    headline: `${counts.pass} of ${measured} checks passed`,
    topFixes,
  };
}
