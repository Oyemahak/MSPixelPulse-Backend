import sanitizeHtml from 'sanitize-html';
import { AcademyError } from './database.js';

const tags = ['p', 'br', 'h2', 'h3', 'h4', 'strong', 'em', 'u', 's', 'a', 'span', 'ul', 'ol', 'li',
  'blockquote', 'pre', 'code', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'img'];
const tones = new Set(['teal', 'blue', 'plum', 'amber']);
const toneAttributes = ['data-academy-color', 'data-academy-highlight'];
const attributes = {
  a: ['href', 'target', 'rel'],
  span: toneAttributes,
  img: ['src', 'alt', 'title', 'loading', 'referrerpolicy'],
  th: ['colspan', 'rowspan'],
  td: ['colspan', 'rowspan'],
  p: ['style'],
  h2: ['style'],
  h3: ['style'],
  h4: ['style'],
};
const entityValues = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
};

export function httpsAcademyUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\//i.test(value.trim())) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function sanitizeAcademyHtml(html, { images = true } = {}) {
  if (typeof html !== 'string') return '';
  return sanitizeHtml(html, {
    allowedTags: images ? tags : tags.filter((tag) => tag !== 'img'),
    allowedAttributes: attributes,
    allowedSchemes: ['https'],
    allowProtocolRelative: false,
    nestingLimit: 18,
    allowedStyles: { '*': { 'text-align': [/^(left|center|right|justify)$/] } },
    transformTags: {
      b: 'strong',
      i: 'em',
      span: (_tag, attrs) => ({
        tagName: 'span',
        attribs: Object.fromEntries(toneAttributes.filter((key) => tones.has(attrs[key])).map((key) => [key, attrs[key]])),
      }),
      a: (_tag, attrs) => {
        const href = httpsAcademyUrl(attrs.href);
        return href
          ? { tagName: 'a', attribs: { href, target: '_blank', rel: 'noopener noreferrer' } }
          : { tagName: 'span', attribs: {} };
      },
      img: (_tag, attrs) => {
        const src = httpsAcademyUrl(attrs.src);
        return src
          ? { tagName: 'img', attribs: { src, alt: (attrs.alt || '').slice(0, 256), loading: 'lazy', referrerpolicy: 'no-referrer' } }
          : { tagName: 'span', attribs: {} };
      },
    },
  });
}

function plainFromHtml(html) {
  return sanitizeHtml(html.replace(/<\/(p|h[2-4]|li|td|th|blockquote|pre)>|<br\s*\/?>/gi, '\n'), {
    allowedTags: [], allowedAttributes: {},
  }).replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_match, key) => entityValues[key])
    .replace(/[\s\u200b]+/g, ' ').trim();
}

export function academyRichField(input, key, limit, { required = true, images = true, label = key } = {}) {
  const markup = input?.[key + 'Html'];
  if (markup !== undefined && markup !== null) {
    if (typeof markup !== 'string' || markup.length > limit * 6) {
      throw new AcademyError(400, 'Check the length of ' + label + '.');
    }
    const html = sanitizeAcademyHtml(markup, { images });
    const plain = plainFromHtml(html);
    const hasImage = images && html.includes('<img ');
    if ((required && !plain && !hasImage) || plain.length > limit || html.length > limit * 6) {
      throw new AcademyError(400, 'Check the length of ' + label + '.');
    }
    return { text: plain || (hasImage ? 'Image attachment' : ''), html: plain || hasImage ? html : null };
  }
  const plain = input?.[key];
  if (plain == null && !required) return { text: '', html: null };
  if (typeof plain !== 'string' || plain.length > limit || (required && !plain.trim())) {
    throw new AcademyError(400, 'Check the length of ' + label + '.');
  }
  return { text: plain.trim(), html: null };
}
