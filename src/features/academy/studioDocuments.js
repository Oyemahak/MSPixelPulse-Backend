import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { AcademyError } from './database.js';

// Use the CommonJS build because the package's ESM entry has a .js extension
// without a corresponding package type in Vercel's function bundle.
const PptxGenJS = createRequire(import.meta.url)('pptxgenjs');
const logoFile = new URL('./assets/mspixelpulse-mark.png', import.meta.url);
const brand = { midnight: '151326', violet: '5D49A2', ink: '211D34', muted: '4C4565', paper: 'FAF8FF', tint: 'EEE8FB' };
const ink = rgb(0.13, 0.11, 0.2);
const violet = rgb(0.36, 0.28, 0.63);

async function presentation(course, module, slides) {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.author = 'MSPixelPulse Academy';
  pptx.title = module;
  pptx.subject = course;
  pptx.lang = 'en-CA';
  const mark = 'image/png;base64,' + (await readFile(logoFile)).toString('base64');
  const cover = pptx.addSlide();
  cover.background = { color: brand.midnight };
  cover.addImage({ data: mark, x: .78, y: .55, w: .57, h: .57 });
  cover.addText('MSPixelPulse Academy', { x: 1.5, y: .65, w: 9, h: .35, color: 'E6DFFF', fontSize: 16, margin: 0 });
  cover.addShape(pptx.ShapeType.line, { x: .8, y: 1.6, w: 1, h: 0, line: { color: 'A994F7', width: 3 } });
  cover.addText(module, { x: .8, y: 2.0, w: 11.4, h: 2.4, color: 'FFFFFF', fontFace: 'Arial', fontSize: 44, fit: 'shrink', margin: 0, bold: true });
  cover.addShape(pptx.ShapeType.ellipse, { x: 10.05, y: 4.16, w: 1.65, h: 1.65,
    line: { color: 'A994F7', width: 1.3, transparency: 28 }, fill: { color: brand.midnight, transparency: 100 } });
  cover.addShape(pptx.ShapeType.ellipse, { x: 10.65, y: 4.76, w: 1.65, h: 1.65,
    line: { color: 'A994F7', width: 1.3, transparency: 52 }, fill: { color: brand.midnight, transparency: 100 } });
  cover.addText(course, { x: .8, y: 5.9, w: 11.2, h: .64, color: 'E6DFFF', fontSize: 19, margin: 0, fit: 'shrink' });
  for (const [index, section] of slides.entries()) {
    const slide = pptx.addSlide();
    slide.background = { color: brand.paper };
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.333, h: .14, line: { transparency: 100 }, fill: { color: brand.violet } });
    slide.addText(section.title, { x: .72, y: .58, w: 11.9, h: 1.02, color: brand.ink, fontSize: 33, bold: true, fontFace: 'Arial', fit: 'shrink', margin: 0 });
    const flow = section.points[0].split('→').map((step) => step.trim());
    const process = flow.length >= 2 && flow.length <= 4 && flow.every((step) => step.length < 42);
    const points = process ? section.points.slice(1) : section.points;
    if (process) {
      const span = 11.86 / flow.length;
      for (const [stepIndex, step] of flow.entries()) {
        const x = .72 + stepIndex * span;
        slide.addShape(pptx.ShapeType.roundRect, { x, y: 1.73, w: span - .32, h: .94,
          line: { transparency: 100 }, fill: { color: stepIndex % 2 ? 'E8F4EE' : brand.tint } });
        slide.addText(step, { x: x + .14, y: 1.87, w: span - .6, h: .66, align: 'center', valign: 'mid',
          fontFace: 'Arial', fontSize: 17, bold: true, color: brand.ink, fit: 'shrink', margin: 0 });
        if (stepIndex < flow.length - 1) slide.addText('→', { x: x + span - .31, y: 1.98, w: .3, h: .35,
          fontFace: 'Arial', fontSize: 17, color: brand.violet, margin: 0 });
      }
    }
    const rowHeight = points.length > 3 ? 1.12 : 1.42;
    for (const [pointIndex, point] of points.entries()) {
      const y = (process ? 2.95 : 1.74) + pointIndex * rowHeight;
      slide.addShape(pptx.ShapeType.roundRect, { x: .72, y, w: 11.86, h: rowHeight - .14, rectRadius: .1, line: { transparency: 100 }, fill: { color: pointIndex % 2 ? 'FFFFFF' : brand.tint } });
      slide.addText(String(pointIndex + 1), { x: .98, y, w: .42, h: rowHeight - .14, valign: 'mid', fontSize: 18, bold: true, color: brand.violet, margin: 0 });
      slide.addText(point, { x: 1.6, y: y + .06, w: 10.55, h: rowHeight - .27, valign: 'mid', fontSize: 21, color: brand.ink, fit: 'shrink', margin: 0 });
    }
    slide.addText('MSPixelPulse Academy', { x: .73, y: 7.01, w: 7.5, h: .22, color: brand.muted, fontSize: 11, margin: 0 });
    slide.addText(String(index + 2), { x: 11.95, y: 7.01, w: .6, h: .22, align: 'right', color: brand.muted, fontSize: 11, margin: 0 });
  }
  return Buffer.from(await pptx.write({ outputType: 'nodebuffer', compression: true }));
}

function pdfText(value, font) {
  const normalized = value.normalize('NFC');
  try {
    font.encodeText(normalized.replace(/\n/g, ''));
  } catch {
    throw new AcademyError(422, 'This handout uses characters beyond the PDF template fonts. The lesson and PowerPoint can still keep that text.');
  }
  return normalized;
}

function wrap(value, font, size, width) {
  const lines = [];
  for (const paragraph of value.split('\n')) {
    let line = '';
    for (const word of paragraph.trim().split(/\s+/u).filter(Boolean)) {
      const next = line ? line + ' ' + word : word;
      if (font.widthOfTextAtSize(next, size) <= width) {
        line = next;
      } else {
        if (line) lines.push(line);
        line = '';
        for (const character of word) {
          if (line && font.widthOfTextAtSize(line + character, size) > width) {
            lines.push(line);
            line = '';
          }
          line += character;
        }
      }
    }
    lines.push(line);
  }
  return lines;
}

async function handout(course, module, body) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(module);
  pdf.setAuthor('MSPixelPulse Academy');
  const normal = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logo = await pdf.embedPng(await readFile(logoFile));
  let page;
  let cursor;
  function nextPage() {
    page = pdf.addPage([612, 792]);
    page.drawRectangle({ x: 0, y: 729, width: 612, height: 63, color: rgb(.08, .07, .15) });
    page.drawImage(logo, { x: 42, y: 745, width: 28, height: 28 });
    page.drawText('MSPixelPulse Academy', { x: 80, y: 753, size: 13, font: bold, color: rgb(1, 1, 1) });
    page.drawText(String(pdf.getPageCount()), { x: 552, y: 30, size: 10, font: normal, color: violet });
    cursor = 696;
  }
  function paragraph(value, font = normal, size = 12, color = ink) {
    for (const line of wrap(pdfText(value, font), font, size, 528)) {
      if (cursor < 62) nextPage();
      if (line) page.drawText(line, { x: 42, y: cursor, font, size, color });
      cursor -= size * 1.48;
    }
    cursor -= 9;
  }
  nextPage();
  paragraph(course, normal, 11, violet);
  paragraph(module, bold, 27);
  paragraph(body);
  return Buffer.from(await pdf.save());
}

export async function studioFile(draft, moduleIndex, format) {
  const module = draft.modules[moduleIndex];
  if (!module || !['pptx', 'pdf'].includes(format)) throw new AcademyError(404, 'File format or draft module not found.');
  const stem = module.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) || 'academy-module';
  if (format === 'pptx' && module.slides.length) return {
    name: stem + '.pptx',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    buffer: await presentation(draft.title, module.title, module.slides),
  };
  if (format === 'pdf' && module.handout) return {
    name: stem + '.pdf', mimeType: 'application/pdf',
    buffer: await handout(draft.title, module.title, module.handout),
  };
  throw new AcademyError(422, 'Generate and review that material before exporting it.');
}
