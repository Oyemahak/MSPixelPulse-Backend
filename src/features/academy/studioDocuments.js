import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { AcademyError } from './database.js';
import PptxGenJS from './powerpoint.cjs';
import logo from './logo.cjs';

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
  const mark = 'image/png;base64,' + logo.toString('base64');
  const { rect, roundRect, ellipse, chevron } = pptx.ShapeType;
  const surface = 'FFFFFF';
  const edge = 'DDD5EC';
  const green = 'E4F2EB';
  const fontFace = 'Arial';
  const shape = (slide, type, x, y, w, h, color, stroke) => {
    slide.addShape(type, {
      x, y, w, h, rectRadius: .15, fill: { color },
      line: stroke ? { color: stroke, width: 1.25 } : { transparency: 100 },
    });
  };
  const words = (slide, text, x, y, w, h, options) => {
    slide.addText(text, { x, y, w, h, color: brand.ink, fontFace, fontSize: 20,
      valign: 'mid', margin: 0, fit: 'shrink', ...options });
  };

  const cover = pptx.addSlide();
  cover.background = { color: brand.midnight };
  cover.addImage({ data: mark, x: .75, y: .64, w: .6, h: .6, altText: 'MSPixelPulse' });
  words(cover, 'MSPixelPulse Academy', 1.52, .76, 5.4, .34, { color: 'E9E2FF', fontSize: 16 });
  words(cover, module, .75, 1.57, 6.8, 2.6, { color: surface, fontSize: 43, bold: true, objectName: 'Title' });
  words(cover, course, .76, 4.58, 6.58, .95, { color: 'E9E2FF', fontSize: 21, objectName: 'Subtitle' });
  // Editable device illustration. Its three labels come from the module's featured walkthrough.
  const featured = slides.find((section) => section.points?.[0]?.includes('→'));
  const example = featured?.points[0].split('→').map((label) => label.trim()).slice(0, 3) ?? ['Learn', 'Practise', 'Review'];
  shape(cover, roundRect, 7.72, 1.52, 4.84, 4.42, '292246', 'AE9CEF');
  shape(cover, rect, 8.03, 1.89, 4.22, .25, brand.midnight);
  for (let i = 0; i < 3; i += 1) shape(cover, ellipse, 8.21 + i * .24, 1.97, .09, .09, 'AE9CEF');
  for (const [index, label] of example.entries()) {
    const y = 2.39 + .91 * index;
    shape(cover, roundRect, 8.06, y, 4.17, .69, index % 2 ? green : brand.tint);
    words(cover, String(index + 1), 8.19, y, .62, .69, { color: brand.violet, fontSize: 19, bold: true, align: 'center' });
    words(cover, label, 8.99, y + .06, 2.98, .57, { fontSize: 19, bold: true });
  }
  words(cover, 'Illustrated walkthrough', 8.06, 5.47, 4.17, .22, { color: 'E9E2FF', fontSize: 11 });

  for (const [index, section] of slides.entries()) {
    const slide = pptx.addSlide();
    slide.background = { color: brand.paper };
    words(slide, section.title, .75, .52, 11.83, 1.05, { fontSize: 35, bold: true, objectName: 'Title' });
    const flow = section.points[0].split('→').map((step) => step.trim());
    const process = flow.length >= 2 && flow.length <= 4 && flow.every((step) => step.length < 54);
    if (process) {
      const spacing = .34;
      const span = (11.83 - spacing * (flow.length - 1)) / flow.length;
      for (const [stepIndex, step] of flow.entries()) {
        const x = .75 + stepIndex * (span + spacing);
        shape(slide, roundRect, x, 1.8, span, 1.73, stepIndex % 2 ? green : brand.tint);
        shape(slide, ellipse, x + .21, 2.02, .43, .43, brand.violet);
        words(slide, String(stepIndex + 1), x + .21, 2.02, .43, .43, { color: surface, fontSize: 15, bold: true, align: 'center' });
        words(slide, step, x + .22, 2.56, span - .44, .74, { fontSize: 22, bold: true });
        if (stepIndex < flow.length - 1) shape(slide, chevron, x + span + .08, 2.51, .17, .29, brand.violet);
      }
    }
    const points = process ? section.points.slice(1) : section.points;
    const start = process ? 3.84 : 1.8;
    const row = Math.min(process ? 1.42 : 1.58, (6.66 - start) / Math.max(1, points.length));
    for (const [pointIndex, point] of points.entries()) {
      const y = start + pointIndex * row;
      const tint = process && pointIndex === points.length - 1 ? green : surface;
      shape(slide, roundRect, .75, y, 11.83, row - .14, tint, edge);
      if (!process) {
        words(slide, String(pointIndex + 1).padStart(2, '0'), 1.01, y + .03, .53, row - .20,
          { color: brand.violet, fontSize: 18, bold: true });
      }
      const x = process ? 1.02 : 1.64;
      words(slide, point, x, y + .035, 12.28 - x, row - .21, { fontSize: 21 });
    }
    slide.addImage({ data: mark, x: .76, y: 6.89, w: .34, h: .34, altText: 'MSPixelPulse' });
    words(slide, String(index + 2), 11.91, 6.94, .65, .23, { align: 'right', color: brand.muted, fontSize: 12 });
    if (section.notes) slide.addNotes(section.notes);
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
  const mark = await pdf.embedPng(logo);
  let page;
  let cursor;
  function nextPage() {
    page = pdf.addPage([612, 792]);
    page.drawRectangle({ x: 0, y: 729, width: 612, height: 63, color: rgb(.08, .07, .15) });
    page.drawImage(mark, { x: 42, y: 745, width: 28, height: 28 });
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
