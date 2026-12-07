import { PDFDocument, PDFString, StandardFonts, rgb } from 'pdf-lib';
import QRCode from 'qrcode';

// The two paths are the MSPixelPulse monogram in the agency frontend's public/logo.svg.
const agencyMark = [
  'M914 673L913 904L697 1040L483 904L483 546L560 588L560 858L697 948L836 857L836 641L348 359L348 861L270 861L270 222L483 345L483 186L697 63L913 186L913 255L836 296L836 231L697 152L559 229L559 369L562 392L914 597V673Z',
  'M1126 222V861H1048V359L865 465L843 456L784 420L1126 222Z',
];

const width = 792;
const height = 612;
const ink = rgb(.086, .153, .22);
const evergreen = rgb(.059, .318, .278);
const accent = rgb(.612, .439, .173);
const rule = rgb(.847, .886, .863);
const muted = rgb(.384, .427, .463);
const reviewFill = rgb(.948, .952, .956);
const white = rgb(1, 1, 1);
const black = rgb(0, 0, 0);
const website = 'mspixelpulse.com';
const contactEmail = 'ceo@mspixelpulse.com';

export const digitalLifeTutor = 'Mahak Patel';

export const sampleCertificate = Object.freeze({
  recipientName: 'Student Name',
  courseTitle: 'Digital Life Mastery',
  tutorName: digitalLifeTutor,
  completedMinutes: 0,
  number: 'MSPA-XXXXXX',
  sample: true,
});

function fittedSize(font, text, requested, maxWidth) {
  return Math.min(requested, requested * maxWidth / font.widthOfTextAtSize(text, requested));
}

function torontoDate(value) {
  return new Intl.DateTimeFormat('en-CA', {
    month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(String(value).slice(0, 10) + 'T12:00:00Z'));
}

function titleLines(title, font, size, maxWidth) {
  const words = title.split(/\s+/);
  if (font.widthOfTextAtSize(title, size) <= maxWidth || words.length < 2) return [title];
  let cut = 1;
  let smallestWidth = Infinity;
  for (let index = 1; index < words.length; index += 1) {
    const longLine = Math.max(font.widthOfTextAtSize(words.slice(0, index).join(' '), size),
      font.widthOfTextAtSize(words.slice(index).join(' '), size));
    if (longLine < smallestWidth) {
      smallestWidth = longLine;
      cut = index;
    }
  }
  return [words.slice(0, cut).join(' '), words.slice(cut).join(' ')];
}

function completionSummary(certificate) {
  if (certificate.sample) return 'Completion details appear once the course is finished.';
  const parts = [];
  if (certificate.completionMethod === 'quiz') {
    const count = certificate.quizCount;
    parts.push(count > 0 ? `${count} course ${count === 1 ? 'quiz' : 'quizzes'} submitted` : 'All course quizzes submitted');
  }
  if (certificate.completedMinutes > 0) {
    const hours = new Intl.NumberFormat('en-CA', { maximumFractionDigits: 2 }).format(certificate.completedMinutes / 60);
    parts.push(`${hours} recorded training ${certificate.completedMinutes === 60 ? 'hour' : 'hours'}`);
  }
  return parts.join('  /  ');
}

function drawVerificationQr(page, url, x, y, size) {
  const qr = QRCode.create(url, { errorCorrectionLevel: 'M' }).modules;
  const square = size / (qr.size + 8);
  page.drawRectangle({ x, y, width: size, height: size, color: white });
  for (let row = 0; row < qr.size; row += 1) {
    for (let column = 0; column < qr.size; column += 1) {
      if (qr.get(row, column)) {
        page.drawRectangle({ x: x + (column + 4) * square, y: y + (qr.size - row + 3) * square,
          width: square, height: square, color: black });
      }
    }
  }
}

export async function createCertificatePdf(certificate, template) {
  const document = await PDFDocument.create();
  document.setTitle(certificate.sample ? 'Sample Certificate | MSPixelPulse Academy' : 'Certificate of Completion | MSPixelPulse Academy');
  document.setAuthor('MSPixelPulse Academy');
  document.setSubject(certificate.courseTitle);
  const page = document.addPage([width, height]);
  const serif = await document.embedFont(StandardFonts.TimesRoman);
  const italic = await document.embedFont(StandardFonts.TimesRomanItalic);
  const sans = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const show = (value, x, y, size, font, color = ink, maxWidth = 620) => {
    if (!value) return;
    page.drawText(value, { x, y, size: fittedSize(font, value, size, maxWidth), font, color });
  };
  const center = (value, y, size, font, color = ink, maxWidth = 620) => {
    const fitted = fittedSize(font, value, size, maxWidth);
    show(value, (width - font.widthOfTextAtSize(value, fitted)) / 2, y, fitted, font, color);
  };
  const line = (x, y, length, color = rule, thickness = .7) =>
    page.drawLine({ start: { x, y }, end: { x: x + length, y }, thickness, color });
  const link = (label, url, x, y, size) => {
    const labelWidth = sans.widthOfTextAtSize(label, size);
    show(label, x, y, size, sans, evergreen);
    const annotation = document.context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [x, y - 2, x + labelWidth, y + size], Border: [0, 0, 0],
      Contents: PDFString.of(label), A: { S: 'URI', URI: PDFString.of(url) },
    });
    page.node.addAnnot(document.context.register(annotation));
  };
  const field = (label, value, x, y, { placeholder = false, maxWidth = 224 } = {}) => {
    show(label, x, y, 9, bold, evergreen);
    show(value, x, y - 20, 14, sans, placeholder ? muted : ink, maxWidth);
  };
  const placeholder = Boolean(certificate.sample);

  page.drawRectangle({ x: 28, y: 28, width: 736, height: 556, borderWidth: .9, borderColor: evergreen });
  page.drawRectangle({ x: 36, y: 36, width: 720, height: 540, borderWidth: .55, borderColor: rule });
  line(58, 575.8, 76, accent, 2.1);
  page.drawCircle({ x: 77, y: 538, size: 19, color: evergreen });
  for (const path of agencyMark) {
    page.drawSvgPath(path, { x: 58.15, y: 552.9, scale: .027, color: white });
  }
  show('MSPixelPulse Academy', 106, 535, 15, bold, evergreen);
  if (placeholder) {
    page.drawRectangle({ x: 595, y: 524, width: 139, height: 27, color: reviewFill, borderColor: rule, borderWidth: .6 });
    show('SAMPLE / REVIEW MODE', 608, 534, 9.4, bold, muted);
  }
  line(58, 502, 676);

  center('Certificate of Completion', 443, 42, serif);
  center('This certificate is awarded to', 406, 15, italic, muted);
  center(certificate.recipientName, 350, 49, serif, placeholder ? muted : evergreen);
  line(357, 332, 78, accent, 1.2);
  center('For successfully completing', 301, 14, italic, muted);
  const courseLines = titleLines(certificate.courseTitle, bold, 25, 616);
  const courseSize = Math.min(...courseLines.map((value) => fittedSize(bold, value, 25, 616)));
  courseLines.forEach((value, index) => center(value, courseLines.length === 1 ? 262 : 270 - 28 * index, courseSize, bold));
  center(completionSummary(certificate), 210, 11.7, sans, muted);
  line(58, 187, 676);

  field('TUTOR', certificate.tutorName, 58, 162);
  field('COMPLETION DATE', placeholder ? 'DD Month YYYY' : torontoDate(certificate.completedAt), 328, 162, { placeholder });
  field('CERTIFICATE ID', certificate.number, 58, 110, { placeholder });
  field('ISSUED BY', template?.signerName || 'MSPixelPulse Academy', 328, 110,
    { maxWidth: template?.signaturePng ? 182 : 224 });
  if (template?.signerTitle) show(template.signerTitle, 328, 76, 9, sans, muted, 182);
  if (template?.signaturePng) {
    const signature = await document.embedPng(template.signaturePng);
    const scale = Math.min(104 / signature.width, 26 / signature.height);
    page.drawImage(signature, { x: 515, y: 84, width: signature.width * scale, height: signature.height * scale });
  }
  if (!placeholder) {
    drawVerificationQr(page, certificate.verificationUrl, 653, 89, 78);
    show('Scan to verify', 666, 76, 9, sans, muted);
  }
  line(58, 67, 676);
  const footer = placeholder ? 'Review copy only. An official certificate is issued after course completion.' :
    `Verify online: ${certificate.verificationUrl.replace(/^https:\/\//, '')}`;
  center(footer, 54, 8.8, sans, muted, 666);
  const contactSize = 9.5;
  const separator = '   |   ';
  const contactStart = (width - sans.widthOfTextAtSize(website + separator + contactEmail, contactSize)) / 2;
  link(website, 'https://' + website, contactStart, 41, contactSize);
  show(separator, contactStart + sans.widthOfTextAtSize(website, contactSize), 41, contactSize, sans, muted);
  link(contactEmail, 'mailto:' + contactEmail, contactStart + sans.widthOfTextAtSize(website + separator, contactSize), 41, contactSize);
  return Buffer.from(await document.save());
}
