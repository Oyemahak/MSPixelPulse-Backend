import assert from 'node:assert/strict';
import test from 'node:test';
import { academyRichField, sanitizeAcademyHtml } from './richText.js';

test('Academy rich text preserves its named tones and controlled paragraph alignment', () => {
  const input = '<h4 style="text-align: center"><span data-academy-color="blue"><span data-academy-highlight="amber">Practice</span></span></h4>';
  const result = academyRichField({ instructionsHtml: input }, 'instructions', 1000);
  assert.equal(result.text, 'Practice');
  assert.match(result.html, /<h4 style="text-align:center">/);
  assert.match(result.html, /<span data-academy-color="blue"><span data-academy-highlight="amber">Practice<\/span>/);
});

test('Academy rich text drops arbitrary tones, styles and attributes', () => {
  const input = '<p data-academy-color="teal"><span data-academy-color="red" data-academy-highlight="plum" style="background-image:url(https://example.test/x)" onclick="void 0">Read</span></p>';
  assert.equal(sanitizeAcademyHtml(input), '<p><span data-academy-highlight="plum">Read</span></p>');
});
