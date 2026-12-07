import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import QRCode from 'qrcode';

// The two paths are the MSPixelPulse monogram in the agency frontend's public/logo.svg.
const agencyMark = [
  'M914 673L913 904L697 1040L483 904L483 546L560 588L560 858L697 948L836 857L836 641L348 359L348 861L270 861L270 222L483 345L483 186L697 63L913 186L913 255L836 296L836 231L697 152L559 229L559 369L562 392L914 597V673Z',
  'M1126 222V861H1048V359L865 465L843 456L784 420L1126 222Z',
];

const paper = rgb(.989, .980, .956);
const ink = rgb(.095, .15, .13);
const evergreen = rgb(.075, .33, .24);
const accent = rgb(.61, .46, .21);
const rule = rgb(.78, .76, .67);
const muted = rgb(.31, .39, .35);
const white = rgb(1, 1, 1);

function fittedSize(font, text, requested, maxWidth) {
  return Math.min(requested, requested * maxWidth / font.widthOfTextAtSize(text, requested));
}

function torontoDate(value) {
  return new Intl.DateTimeFormat('en-CA', {
    month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(String(value).slice(0, 10) + 'T12:00:00Z'));
}

export const sampleCertificate = Object.freeze({
  recipientName: 'Jordan Ellis',
  courseTitle: 'Digital Life Mastery',
  tutorName: 'Academy tutor',
  completedMinutes: 1200,
  completedAt: '2026-11-18',
  number: 'MSPA-SAMPLE',
  verificationUrl: 'https://mspixelpulse.com/academy/verify',
  sample: true,
});

export async function createCertificatePdf(certificate, template) {
  const document = await PDFDocument.create();
  document.setTitle('MSPixelPulse Academy Certificate of Completion');
  document.setAuthor('MSPixelPulse Academy');
  const page = document.addPage([792, 612]);
  const serif = await document.embedFont(StandardFonts.TimesRoman);
  const italic = await document.embedFont(StandardFonts.TimesRomanItalic);
  const sans = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const show = (text, x, y, size, font, color = ink, maxWidth = 632) => {
    const fitted = fittedSize(font, text, size, maxWidth);
    page.drawText(text, { x, y, size: fitted, font, color });
  };
  const center = (text, y, size, font, color = ink, maxWidth = 632) => {
    const fitted = fittedSize(font, text, size, maxWidth);
    show(text, (792 - font.widthOfTextAtSize(text, fitted)) / 2, y, fitted, font, color);
  };
  const line = (x, y, width, color = rule) =>
    page.drawLine({ start: { x, y }, end: { x: x + width, y }, thickness: .7, color });

  page.drawRectangle({ x: 0, y: 0, width: 792, height: 612, color: paper });
  page.drawRectangle({ x: 28, y: 28, width: 736, height: 556, borderWidth: 1, borderColor: evergreen });
  page.drawRectangle({ x: 38, y: 38, width: 716, height: 536, borderWidth: .4, borderColor: rule });
  page.drawCircle({ x: 396, y: 516, size: 27, color: evergreen });
  for (const path of agencyMark) {
    page.drawSvgPath(path, { x: 375.06, y: 532.54, scale: .03, color: white });
  }
  center('MSPixelPulse Academy', 467, 14, bold, evergreen);
  center('Certificate of Completion', 420, 39, serif);
  line(371, 401, 50, accent);
  center('This certificate is awarded to', 370, 15, italic, muted);
  center(certificate.recipientName, 320, 47, serif, evergreen, 636);
  center('For successfully completing', 282, 14, italic, muted);
  center(certificate.courseTitle, 245, 25, bold, ink, 620);
  const duration = new Intl.NumberFormat('en-CA', { maximumFractionDigits: 2 }).format(certificate.completedMinutes / 60);
  const qualifier = certificate.completionMethod === 'quiz' ? 'All course quizzes submitted' : duration + ' training hours';
  center(`${qualifier}  |  Completed ${torontoDate(certificate.completedAt)}`, 214, 12, sans, muted);
  line(68, 189, 656);

  if (template?.signaturePng) {
    const signature = await document.embedPng(template.signaturePng);
    const scale = Math.min(170 / signature.width, 44 / signature.height);
    page.drawImage(signature, { x: 78, y: 130, width: signature.width * scale, height: signature.height * scale });
  } else {
    show(certificate.completionMethod === 'quiz' ? 'Issued digitally' : 'Signature has not been applied', 80, 147, 11, italic, muted);
  }
  line(80, 124, 180);
  show(template?.signerName || (certificate.completionMethod === 'quiz' ? 'MSPixelPulse Academy' : 'Authorized signatory'), 80, 108, 12, bold, ink, 185);
  if (template?.signerName) show(template.signerTitle, 80, 92, 10, sans, muted, 185);
  show(`Tutor: ${certificate.tutorName}`, 288, 118, 12, sans, ink, 265);
  show(`Certificate: ${certificate.number}`, 288, 99, 11, sans, muted, 265);
  if (certificate.sample) show('REVIEW MODE  |  SAMPLE ONLY', 288, 79, 9, bold, evergreen, 265);

  if (certificate.sample) return Buffer.from(await document.save());

  const qr = QRCode.create(certificate.verificationUrl, { errorCorrectionLevel: 'M' }).modules;
  const square = 80 / (qr.size + 8);
  const markX = 620;
  const markY = 88;
  page.drawRectangle({ x: markX, y: markY, width: 80, height: 80, color: white });
  for (let row = 0; row < qr.size; row += 1) {
    for (let column = 0; column < qr.size; column += 1) {
      if (qr.get(row, column)) {
        page.drawRectangle({
          x: markX + (column + 4) * square,
          y: markY + (qr.size - row + 3) * square,
          width: square,
          height: square,
          color: ink,
        });
      }
    }
  }
  show('Scan to verify', 620, 75, 9, sans, muted, 88);
  center(certificate.verificationUrl.replace(/^https:\/\//, ''), 58, 8, sans, muted, 610);
  return Buffer.from(await document.save());
}
