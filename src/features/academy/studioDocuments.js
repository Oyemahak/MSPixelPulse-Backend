import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { AcademyError } from './database.js';
import PptxGenJS from './powerpoint.cjs';
import logo from './logo.cjs';

const brand = { midnight: '151326', violet: '5D49A2', ink: '211D34', muted: '4C4565', paper: 'FAF8FF', tint: 'EEE8FB' };
const ink = rgb(0.13, 0.11, 0.2);
const violet = rgb(0.36, 0.28, 0.63);

const teachingIcons = [
  [/\bairdrop\b/i, 'transfer'], [/\bshare\b/i, 'share'],
  [/\b(iphone|phone)\b/i,'phone'], [/\bmac\b/i,'computer'],
  [/\b(calendar|due|reminders?)\b/i,'calendar'],
  [/\b(public start|destination|route|travel time)\b/i,'route'],
  [/\b(subject|message|sender|response)\b/i,'message'],
  [/\b(review|check|done|status|result)\b/i,'check'],
  [/\b(paper|pdf|scan|attachment|draft|file|downloads?)\b/i,'document'],
];

function addTeachingIcon(slide, types, label, x, y, size) {
  const name = teachingIcons.find(([pattern]) => pattern.test(label))?.[1] || 'document';
  const ink = brand.violet;
  const shape = (type,left,top,width,height,fill = false) => slide.addShape(type,{
    x:x + left * size,y:y + top * size,w:width * size,h:height * size,
    line:{ color:ink,width:1.3 },fill:{ color:ink,transparency:fill ? 0 : 100 },
  });
  const line = (left,top,right,bottom) => slide.addShape(types.line,{
    x:x + left * size,y:y + Math.min(top,bottom) * size,w:(right - left) * size,h:Math.abs(bottom - top) * size,
    flipV:bottom < top,line:{ color:ink,width:1.3 },
  });
  switch (name) {
    case 'phone':
      shape(types.roundRect,.25,.06,.5,.87);
      line(.41,.77,.59,.77);
      break;
    case 'computer':
      shape(types.rect,.09,.12,.82,.56);
      line(.5,.68,.5,.85);
      line(.26,.85,.74,.85);
      break;
    case 'calendar':
      shape(types.rect,.12,.23,.76,.64);
      line(.12,.42,.88,.42);
      line(.32,.09,.32,.31);
      line(.68,.09,.68,.31);
      break;
    case 'message':
      shape(types.rect,.1,.24,.8,.55);
      line(.1,.24,.5,.56);
      line(.5,.56,.9,.24);
      break;
    case 'transfer':
      shape(types.ellipse,.10,.10,.8,.8);
      shape(types.ellipse,.28,.28,.44,.44);
      shape(types.ellipse,.46,.46,.08,.08,true);
      break;
    case 'share':
      line(.5,.1,.5,.67);
      line(.28,.32,.5,.1);
      line(.5,.1,.72,.32);
      line(.18,.66,.18,.88);
      line(.18,.88,.82,.88);
      line(.82,.66,.82,.88);
      break;
    case 'route':
      shape(types.ellipse,.12,.65,.18,.18);
      line(.28,.71,.72,.29);
      shape(types.ellipse,.70,.15,.18,.18);
      break;
    case 'camera':
      shape(types.roundRect,.09,.29,.82,.51);
      shape(types.ellipse,.35,.38,.30,.30);
      line(.22,.19,.43,.19);
      break;
    case 'crop':
      line(.25,.07,.25,.75);
      line(.25,.75,.93,.75);
      line(.07,.25,.75,.25);
      line(.75,.25,.75,.93);
      break;
    case 'warning':
      shape(types.triangle,.08,.09,.84,.80);
      line(.50,.36,.50,.62);
      shape(types.ellipse,.48,.71,.04,.04,true);
      break;
    case 'spark':
      shape(types.star4,.10,.10,.80,.80);
      break;
    case 'check':
      shape(types.ellipse,.10,.10,.8,.8);
      line(.27,.50,.44,.67);
      line(.44,.67,.73,.34);
      break;
    default:
      shape(types.rect,.22,.09,.56,.82);
      line(.35,.41,.66,.41);
      line(.35,.56,.66,.56);
      line(.35,.71,.60,.71);
  }
}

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
    addTeachingIcon(cover, pptx.ShapeType, label, 8.25, y + .145, .39);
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
        if (section === featured) addTeachingIcon(slide, pptx.ShapeType, step, x + span - .75, 2.02, .46);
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
