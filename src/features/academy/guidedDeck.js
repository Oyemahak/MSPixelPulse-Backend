// Guided lesson decks: one slide plan becomes an editable PowerPoint and its matching private preview.
// Every slide is described with a small set of drawing steps on a 1280 × 720 canvas, so both files share one layout.
// Loaded through the CommonJS wrapper: the package's ES module entry does not load in the hosted function.
import PptxGenJS from './powerpoint.cjs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import logo from './logo.cjs';

const W = 1280, H = 720;
export const deckColors = {
  paper: 'FBF7F1', white: 'FFFFFF', ink: '1F2233', muted: '5A6075', brand: '2B3A8C', brandSoft: 'E6EAFB', line: 'E9E2D6',
  peach: 'FDE9D9', mint: 'DFF3E7', sky: 'DDEBFB', butter: 'FFF1C7', lilac: 'ECE6FB', rose: 'FBE1E4',
  dark: '1B1D2A', darkSoft: '2C2F40', mark: 'F27A1A', green: '1E8E5A',
};
const c = deckColors;
const tones = [c.sky, c.peach, c.mint, c.lilac, c.butter, c.rose];
export const deckLayouts = ['cover', 'places', 'picture', 'steps', 'shortcut', 'compare', 'flow', 'summary'];
export const deckArt = ['desktop', 'capture-full', 'capture-part', 'toolbar-record', 'toolbar-save', 'photos-export'];

const keyWidth = (size, name) => name.length > 1 && !/^(shift|command)$/i.test(name) ? size * (0.7 + name.length * 0.2) : size;
const keysWidth = (size, names) => names.reduce((sum, name) => sum + keyWidth(size, name), 0) + (names.length - 1) * size * 0.42;

class Canvas {
  constructor() { this.ops = []; }
  rect(x, y, w, h, fill, o = {}) { this.ops.push({ t: 'rect', x, y, w, h, fill, r: o.r ?? 0, stroke: o.stroke, sw: o.sw ?? 2, shadow: o.shadow, dash: o.dash }); return this; }
  text(x, y, w, h, text, o = {}) {
    this.ops.push({ t: 'text', x, y, w, h, text: String(text), size: o.size ?? 24, bold: Boolean(o.bold), color: o.color ?? c.ink, align: o.align ?? 'left', valign: o.valign ?? 'mid' });
    return this;
  }
  img(key, x, y, w, h) { this.ops.push({ t: 'img', key, x, y, w, h }); return this; }
  circle(x, y, d, fill, o = {}) { this.ops.push({ t: 'circle', x, y, d, fill, stroke: o.stroke, sw: o.sw ?? 2 }); return this; }
  arrow(x1, y, x2, color = c.muted) { this.ops.push({ t: 'arrow', x1, y, x2, color }); return this; }
  card(x, y, w, h, fill = c.white, r = 24) { return this.rect(x, y, w, h, fill, { r, shadow: true }); }
  badge(x, y, n, d = 44) { return this.circle(x, y, d, c.mark).text(x, y, d, d, n, { size: d * 0.5, bold: true, color: c.white, align: 'center' }); }
  pill(x, y, w, h, label, fill = c.brandSoft, color = c.brand) { return this.rect(x, y, w, h, fill, { r: h / 2 }).text(x, y, w, h, label, { size: h * 0.45, bold: true, color, align: 'center' }); }
  // A keyboard key: Shift and Command show their symbol above the word.
  key(x, y, size, name) {
    const symbol = { shift: 'key-shift', command: 'key-command' }[name.toLowerCase()], width = keyWidth(size, name);
    this.rect(x, y + 6, width, size, 'D9D3C7', { r: size * 0.2 }).rect(x, y, width, size, c.white, { r: size * 0.2, stroke: 'D9D3C7' });
    if (symbol) this.img(symbol, x + size * 0.28, y + size * 0.14, size * 0.44, size * 0.44).text(x, y + size * 0.6, size, size * 0.3, name, { size: size * 0.17, color: c.muted, align: 'center' });
    else this.text(x, y, width, size, name, { size: name.length > 1 ? size * 0.3 : size * 0.46, bold: true, align: 'center' });
    return this;
  }
  keys(x, y, size, names) {
    let left = x;
    names.forEach((name, index) => {
      if (index) { this.text(left, y, size * 0.42, size, '+', { size: size * 0.34, bold: true, color: c.muted, align: 'center' }); left += size * 0.42; }
      this.key(left, y, size, name);
      left += keyWidth(size, name);
    });
    return this;
  }
}

// ---- Illustrations. Each draws inside the box it is given and is always labelled as an illustration. ----

function menuBar(s, x, y, w, h, names, highlight, right = true) {
  s.rect(x, y, w, h, 'F1F2F6', { r: 0 }).img('apple-mark', x + h * 0.4, y + h * 0.18, h * 0.64, h * 0.64);
  let left = x + h * 1.5;
  const anchors = { apple: [x + h * 0.15, y, h * 1.15, h], bar: [x + h * 1.4, y, w - h * 1.4, h, 'right'] };
  names.forEach((name, index) => {
    const width = name.length * h * (index ? 0.3 : 0.34) + h * 0.8;
    anchors[name.toLowerCase()] = [left - h * 0.2, y, width, h];
    if (index === highlight) s.rect(left - h * 0.2, y + h * 0.12, width, h * 0.76, c.brand, { r: h * 0.2 });
    s.text(left, y, width, h, name, { size: h * 0.44, bold: index === 0, color: index === highlight ? c.white : c.ink });
    left += width;
  });
  if (right) s.img('wifi', x + w - h * 3.4, y + h * 0.2, h * 0.6, h * 0.6).text(x + w - h * 2.5, y, h * 2.2, h, '9:41 AM', { size: h * 0.42, color: c.ink });
  return anchors;
}

function desktop(s, x, y, w, h, o = {}) {
  s.rect(x - 10, y - 10, w + 20, h + 20, c.dark, { r: 22, shadow: true }).rect(x, y, w, h, o.dim ? '9FB3D9' : 'BFD6F6', { r: 10 });
  s.rect(x, y + h * 0.55, w, h * 0.45, o.dim ? '8FA4CC' : 'A9C6F0', { r: 10 });
  const bar = Math.max(22, h * 0.065);
  const anchors = menuBar(s, x, y, w, bar, ['Finder', 'File', 'Edit', 'View'], -1);
  const dock = h * 0.15, icons = ['finder', 'safari', 'mail', 'photos', 'calendar', 'settings'];
  const dockWidth = icons.length * dock * 0.92 + dock * 0.3;
  s.rect(x + (w - dockWidth) / 2, y + h - dock - 10, dockWidth, dock, 'F7F8FB', { r: dock * 0.28 });
  icons.forEach((icon, index) => s.img(icon, x + (w - dockWidth) / 2 + dock * 0.2 + index * dock * 0.92, y + h - dock - 4, dock * 0.84, dock * 0.84));
  s.img('folder', x + w - h * 0.24, y + bar + h * 0.06, h * 0.17, h * 0.17).text(x + w - h * 0.3, y + bar + h * 0.23, h * 0.29, h * 0.07, 'My Photos', { size: h * 0.04, color: c.ink, align: 'center', bold: true });
  return { ...anchors, dock: [x + (w - dockWidth) / 2 - 6, y + h - dock - 16, dockWidth + 12, dock + 12], desktop: [x + w - h * 0.32, y + bar + h * 0.04, h * 0.33, h * 0.28] };
}

function toolbar(s, x, y, w, highlight) {
  const h = w * 0.105, cell = h * 0.72, pad = (h - cell) / 2;
  s.rect(x, y, w, h, c.darkSoft, { r: h * 0.28, shadow: true });
  const icons = ['monitor-white', 'document-white', 'crosshair-white', 'video-white', 'stop-white'];
  icons.forEach((icon, index) => {
    const left = x + pad + index * (cell + pad) + (index > 2 ? pad * 2 : 0);
    if (index === highlight) s.rect(left - 3, y + pad - 3, cell + 6, cell + 6, c.mark, { r: cell * 0.24 });
    s.rect(left, y + pad, cell, cell, index === highlight ? '454A63' : '3A3D52', { r: cell * 0.22 }).img(icon, left + cell * 0.2, y + pad + cell * 0.2, cell * 0.6, cell * 0.6);
  });
  const options = x + pad * 4 + 5 * (cell + pad);
  if (highlight === 5) s.rect(options - 6, y + pad - 3, cell * 2.1 + 12, cell + 6, c.mark, { r: cell * 0.24 });
  s.rect(options, y + pad, cell * 2.1, cell, '3A3D52', { r: cell * 0.22 }).text(options, y + pad, cell * 2.1, cell, 'Options', { size: cell * 0.36, color: c.white, align: 'center' });
  const record = options + cell * 2.1 + pad * 2;
  if (highlight === 6) s.rect(record - 6, y + pad - 3, w - (record - x) - pad + 12, cell + 6, c.mark, { r: cell * 0.24 });
  s.rect(record, y + pad, w - (record - x) - pad, cell, 'F4F5F9', { r: cell * 0.22 }).text(record, y + pad, w - (record - x) - pad, cell, 'Record', { size: cell * 0.38, bold: true, color: c.ink, align: 'center' });
  return { h, options, cell, anchors: { options: [options - 4, y + pad - 4, cell * 2.1 + 8, cell + 8], record: [record - 4, y + pad - 4, w - (record - x) - pad + 8, cell + 8] } };
}

function menu(s, x, y, w, rows, highlight, row = 40) {
  s.rect(x, y, w, rows.length * row + 16, c.white, { r: 12, shadow: true, stroke: 'E3E4EA' });
  rows.forEach((label, index) => {
    const top = y + 8 + index * row, heading = label.startsWith('#');
    if (index === highlight) s.rect(x + 8, top + 2, w - 16, row - 4, c.brand, { r: 8 });
    s.text(x + 22, top, w - 44, row, heading ? label.slice(1) : label, { size: heading ? row * 0.38 : row * 0.46, bold: heading, color: index === highlight ? c.white : heading ? c.muted : c.ink });
  });
  return (index) => [x + 4, y + 8 + index * row - 2, w - 8, row + 4];
}

const art = {
  desktop: (s, x, y, w, h) => ({ anchors: desktop(s, x + 10, y + 10, w - 20, h - 20) }),
  'capture-full': (s, x, y, w, h) => {
    desktop(s, x + 18, y + 18, w - 36, h - 36);
    s.rect(x + 12, y + 12, w - 24, h - 24, null, { r: 14, stroke: c.mark, sw: 7 }).pill(x + w / 2 - 150, y + h / 2 - 30, 300, 60, 'The whole screen is captured', c.mark, c.white);
  },
  'capture-part': (s, x, y, w, h) => {
    desktop(s, x + 18, y + 18, w - 36, h - 36, { dim: true });
    const bx = x + w * 0.2, by = y + h * 0.3, bw = w * 0.44, bh = h * 0.34;
    s.rect(bx, by, bw, bh, 'EAF2FF', { r: 4, stroke: c.mark, sw: 5, dash: true }).text(bx, by, bw, bh, 'Only this part is captured', { size: 24, bold: true, align: 'center', color: c.ink });
    s.img('pointer', bx + bw - 14, by + bh - 14, 54, 54);
  },
  'toolbar-record': (s, x, y, w, h) => {
    desktop(s, x + 18, y + 18, w - 36, h - 36, { dim: true });
    toolbar(s, x + w * 0.12, y + h * 0.58, w * 0.76, 3);
    s.pill(x + w * 0.2, y + h * 0.36, w * 0.6, 54, 'Screenshot toolbar', c.white, c.ink);
  },
  'toolbar-save': (s, x, y, w, h) => {
    desktop(s, x + 18, y + 18, w - 36, h - 36, { dim: true });
    const bar = toolbar(s, x + w * 0.1, y + h * 0.74, w * 0.8, 5);
    const rows = menu(s, bar.options - 30, y + h * 0.74 - 6 * 38 - 30, 250, ['#Save to', 'Desktop', 'Documents', 'Clipboard', 'Mail', 'Other Location…'], 1, 38);
    return { anchors: { ...bar.anchors, place: rows(1) } };
  },
  'photos-export': (s, x, y, w, h) => {
    s.rect(x + 8, y + 8, w - 16, h - 16, 'F7F8FB', { r: 16, shadow: true, stroke: 'E3E4EA' });
    const bar = menuBar(s, x + 8, y + 8, w - 16, 44, ['Photos', 'File', 'Edit', 'Image', 'View'], 1, false);
    const first = menu(s, bar.file[0], y + 58, 240, ['New Album', 'Import…', 'Export', 'Print…'], 2, 46);
    const second = menu(s, bar.file[0] + 246, y + 58 + 2 * 46, Math.min(320, x + w - bar.file[0] - 262), ['Export 1 Photo…', 'Export Original…'], 0, 46);
    s.img('photos', x + 34, y + h - 150, 110, 110);
    return { anchors: { file: bar.file, export: first(2), photo: second(0) } };
  },
};

// ---- Slide layouts ----

function frame(s, slide, index, total) {
  s.rect(0, 0, W, H, c.paper);
  if (slide.layout !== 'cover') {
    s.text(72, 44, 1136, 64, slide.title, { size: 44, bold: true });
    if (slide.subtitle) s.text(72, 108, 1136, 44, slide.subtitle, { size: 25, color: c.muted });
  }
  s.rect(72, 656, 36, 36, c.dark, { r: 9 }).img('logo', 78, 662, 24, 24).text(120, 656, 400, 36, 'MSPixelPulse Academy', { size: 17, color: c.muted });
  s.text(1008, 656, 200, 36, index + 1 + ' of ' + total, { size: 17, color: c.muted, align: 'right' });
}

const top = 172, bottom = 632;

// Where each numbered circle goes beside its highlighted box. Small boxes sit side by side in screenshots (a tab, a
// button), so a fixed corner would stack the numbers on top of each other or cover the thing being pointed at. Each
// number takes the first spot that keeps it inside the picture card, off every other number and off every other
// box; if none is completely clear, the spot that covers least is used.
export function markBadgeSpots(boxes, area, size = 40) {
  const half = size / 2, gap = 6, placed = [];
  const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return boxes.map(([x, y, w, h, side], index) => {
    const short = h < size * 1.5;
    const corners = [[x - half, y - half], [x + w - half, y - half], [x - half, y + h - half], [x + w - half, y + h - half]];
    if (side === 'right') corners.unshift(corners.splice(1, 1)[0]);
    const outside = [[x - size - gap, y + h / 2 - half], [x + w + gap, y + h / 2 - half], [x + w / 2 - half, y - size - gap], [x + w / 2 - half, y + h + gap],
      [x - half, y + h + gap], [x + w - half, y + h + gap], [x - half, y - size - gap], [x + w - half, y - size - gap],
      [x + w / 2 - half, y + h + gap * 2 + size], [x + w / 2 - half, y - size * 2 - gap * 2]];
    // A short box (a tab, a menu row) is mostly hidden by a number on its corner, so it is numbered from outside.
    const choices = short ? [...outside, ...corners] : [...corners, ...outside];
    let best = null;
    for (const [bx, by] of choices) {
      const spot = { x: bx, y: by, w: size, h: size };
      if (bx < area.x || by < area.y || bx + size > area.x + area.w || by + size > area.y + area.h) continue;
      const hits = placed.reduce((sum, other) => sum + overlap(spot, { x: other.x - gap, y: other.y - gap, w: size + gap * 2, h: size + gap * 2 }) * 4, 0)
        + boxes.reduce((sum, [ox, oy, ow, oh], other) => other === index ? sum : sum + overlap(spot, { x: ox, y: oy, w: ow, h: oh }), 0);
      if (!best || hits < best.hits) best = { ...spot, hits };
      if (!hits) break;
    }
    best ??= { x: x - half, y: y - half };
    placed.push(best);
    return [best.x, best.y];
  });
}

const layouts = {
  cover(s, d) {
    s.rect(640, 0, 640, H, c.brandSoft).circle(1010, -120, 420, 'D6DDF8').circle(560, 520, 300, c.peach);
    s.rect(72, 72, 56, 56, c.dark, { r: 14 }).img('logo', 82, 82, 36, 36).text(144, 72, 420, 56, 'MSPixelPulse Academy', { size: 24, bold: true });
    if (d.kicker) s.pill(72, 196, Math.min(560, d.kicker.length * 12.5 + 56), 46, d.kicker);
    s.text(72, 262, 560, 190, d.title, { size: 62, bold: true, valign: 'top' });
    if (d.subtitle) s.text(72, 462, 540, 110, d.subtitle, { size: 28, color: c.muted, valign: 'top' });
    s.rect(676, 176, 540, 344, c.dark, { r: 22, shadow: true });
    if (d.image) s.img(d.image, 690, 190, 512, 316); else desktop(s, 690, 190, 512, 316);
    s.rect(636, 520, 620, 24, 'C9CCD6', { r: 12 });
    (d.icons ?? []).slice(0, 4).forEach((icon, index) => {
      const [x, y] = [[1128, 96], [644, 384], [1150, 400], [700, 104]][index];
      s.card(x, y, 104, 104, c.white, 26).img(icon, x + 14, y + 14, 76, 76);
    });
  },
  places(s, d) {
    const items = d.items.slice(0, 6), gap = 24, width = (1136 - gap * (items.length - 1)) / items.length, height = d.note ? 372 : 440;
    items.forEach((item, index) => {
      const x = 72 + index * (width + gap), icon = Math.min(128, width - 72);
      s.card(x, top, width, height).rect(x + (width - icon - 36) / 2, top + 30, icon + 36, icon + 36, tones[index % tones.length], { r: 32 }).img(item.icon, x + (width - icon) / 2, top + 48, icon, icon);
      s.text(x + 16, top + icon + 86, width - 32, 44, item.label, { size: items.length > 4 ? 25 : 29, bold: true, align: 'center' });
      s.text(x + 20, top + icon + 136, width - 40, height - icon - 156, item.detail ?? '', { size: items.length > 4 ? 19 : 21, color: c.muted, align: 'center', valign: 'top' });
    });
    if (d.note) s.rect(72, 566, 1136, 62, c.butter, { r: 20 }).text(100, 566, 1080, 62, d.note, { size: 23, bold: true, align: 'center' });
  },
  picture(s, d, assets) {
    const x = 72, y = top, w = 700, h = bottom - top, pad = 18;
    s.card(x, y, w, h);
    let box = { x: x + pad, y: y + pad, w: w - pad * 2, h: h - pad * 2 - 34 };
    let anchors = {};
    if (d.art) anchors = art[d.art](s, box.x, box.y, box.w, box.h)?.anchors ?? {};
    else {
      const size = assets.size(d.image), scale = Math.min(box.w / size.w, box.h / size.h);
      box = { x: box.x + (box.w - size.w * scale) / 2, y: box.y + (box.h - size.h * scale) / 2, w: size.w * scale, h: size.h * scale };
      s.img(d.image, box.x, box.y, box.w, box.h);
    }
    s.text(x + pad, y + h - 46, w - pad * 2, 34, d.art || d.drawn ? 'Illustration' : 'Real screenshot from a Mac', { size: 16, color: c.muted });
    // An anchor may ask for its number on the right; markBadgeSpots keeps every number clear of the others.
    const marks = (d.marks ?? []).map((mark, index) => {
      const spot = mark.at ? anchors[mark.at] : null;
      if (mark.at && !spot) return null;
      return { index, box: spot ?? [box.x + mark.x * box.w, box.y + mark.y * box.h, mark.w * box.w, mark.h * box.h] };
    }).filter(Boolean);
    const badges = markBadgeSpots(marks.map((mark) => mark.box), { x: x + 4, y: y + 4, w: w - 8, h: h - 8 });
    marks.forEach(({ box: [mx, my, mw, mh] }) => s.rect(mx, my, mw, mh, null, { r: 10, stroke: c.mark, sw: 5 }));
    marks.forEach(({ index }, n) => s.badge(badges[n][0], badges[n][1], index + 1, 40));
    const rows = d.legend ?? [], row = Math.min(112, (h - (rows.length - 1) * 14) / Math.max(rows.length, 1));
    rows.forEach((item, index) => {
      const ry = y + index * (row + 14);
      s.card(800, ry, 408, row, c.white, 20).badge(818, ry + (row - 44) / 2, index + 1);
      s.text(878, ry + 8, 316, item.detail ? row * 0.42 : row - 16, item.label, { size: 25, bold: true });
      if (item.detail) s.text(878, ry + row * 0.44, 316, row * 0.5, item.detail, { size: 19, color: c.muted, valign: 'top' });
    });
  },
  steps(s, d) {
    const items = d.items.slice(0, 5), gap = 44, width = (1136 - gap * (items.length - 1)) / items.length, height = d.note ? 372 : 440;
    items.forEach((item, index) => {
      const x = 72 + index * (width + gap);
      // separate: the cards are independent tips, not steps in order, so no arrows lead from one to the next.
      if (index && !d.separate) s.arrow(x - gap + 8, top + height / 2, x - 8, c.brand);
      s.card(x, top, width, height).badge(x + 20, top + 20, index + 1);
      const icon = Math.min(112, width - 80);
      if (item.icon) s.img(item.icon, x + (width - icon) / 2, top + 62, icon, icon);
      s.text(x + 16, top + 70 + icon, width - 32, 64, item.label, { size: items.length > 4 ? 23 : 26, bold: true, align: 'center' });
      if (item.keys) s.keys(x + (width - keysWidth(58, item.keys)) / 2, top + 142 + icon, 58, item.keys);
      s.text(x + 18, top + (item.keys ? 214 : 138) + icon, width - 36, height - icon - (item.keys ? 226 : 150), item.detail ?? '', { size: 20, color: c.muted, align: 'center', valign: 'top' });
    });
    if (d.note) s.rect(72, 566, 1136, 62, c.butter, { r: 20 }).text(100, 566, 1080, 62, d.note, { size: 23, bold: true, align: 'center' });
  },
  shortcut(s, d) {
    s.card(72, top, 470, bottom - top).text(104, top + 26, 406, 40, 'Press these keys together', { size: 23, color: c.muted, align: 'center' });
    const size = d.keys.length > 3 ? 86 : 108, span = keysWidth(size, d.keys);
    s.keys(72 + (470 - span) / 2, top + 92, size, d.keys);
    s.rect(104, top + 240, 406, 2, c.line).text(104, top + 258, 406, 170, d.caption, { size: 27, bold: true, align: 'center' });
    s.card(574, top, 634, bottom - top);
    art[d.art](s, 592, top + 18, 598, bottom - top - 70);
    s.text(592, bottom - 48, 598, 34, 'Illustration', { size: 16, color: c.muted });
  },
  compare(s, d) {
    d.items.slice(0, 2).forEach((item, index) => {
      const x = 72 + index * 580, height = d.note ? 372 : 440;
      s.card(x, top, 556, height).rect(x, top, 556, 132, tones[index ? 1 : 0], { r: 24 }).img(item.icon, x + 28, top + 18, 96, 96);
      s.text(x + 144, top + 18, 392, 96, item.label, { size: 31, bold: true });
      item.points.slice(0, 3).forEach((point, row) => {
        s.img('check', x + 28, top + 156 + row * 68, 36, 36).text(x + 80, top + 148 + row * 68, 452, 56, point, { size: 22 });
      });
    });
    if (d.note) s.rect(72, 566, 1136, 62, c.butter, { r: 20 }).text(100, 566, 1080, 62, d.note, { size: 23, bold: true, align: 'center' });
  },
  flow(s, d) {
    const items = d.items.slice(0, 4), width = 230, gap = (1136 - width * items.length) / Math.max(items.length - 1, 1);
    items.forEach((item, index) => {
      const x = 72 + index * (width + gap);
      if (index) s.arrow(x - gap + 14, top + 110, x - 14, c.brand);
      s.card(x, top, width, 220).img(item.icon, x + 65, top + 22, 100, 100).text(x + 12, top + 130, width - 24, 40, item.label, { size: 25, bold: true, align: 'center' });
      s.text(x + 12, top + 170, width - 24, 40, item.detail ?? '', { size: 18, color: c.muted, align: 'center' });
    });
    const points = (d.points ?? []).slice(0, 4), column = 1136 / 2;
    s.card(72, top + 244, 1136, bottom - top - 244, c.mint, 24);
    points.forEach((point, index) => {
      const x = 100 + (index % 2) * column, y = top + 262 + Math.floor(index / 2) * 84;
      s.img('check', x, y + 14, 38, 38).text(x + 52, y, column - 96, 66, point, { size: 23 });
    });
  },
  summary(s, d) {
    const items = d.items.slice(0, 8), columns = items.length > 4 ? 2 : 1, rows = Math.ceil(items.length / columns), width = (1136 - (columns - 1) * 24) / columns;
    const height = Math.min(84, (bottom - top - (d.note ? 92 : 0) - (rows - 1) * 12) / rows);
    items.forEach((item, index) => {
      const x = 72 + (index % columns) * (width + 24), y = top + Math.floor(index / columns) * (height + 12);
      s.card(x, y, width, height, c.white, 20).img(item.icon ?? 'check', x + 18, y + (height - 52) / 2, 52, 52).text(x + 88, y, width - 108, height, item.label, { size: 24, bold: true });
    });
    if (d.note) s.rect(72, 558, 1136, 70, c.brand, { r: 24 }).text(100, 558, 1080, 70, d.note, { size: 27, bold: true, color: c.white, align: 'center' });
  },
};

// ---- Validation ----

const clean = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';

// Keeps only what the layouts can draw. Unknown layouts, pictures and icons are dropped, never guessed.
export function validatedDeck(input, has = () => true) {
  const icon = (value, fallback) => typeof value === 'string' && has(value) ? value : fallback;
  const list = (value, max, map) => (Array.isArray(value) ? value : []).slice(0, max).map(map).filter(Boolean);
  const slides = list(input?.slides, 20, (slide) => {
    const layout = deckLayouts.includes(slide?.layout) ? slide.layout : null, title = clean(slide?.title, 70);
    if (!layout || !title) return null;
    const base = { layout, title, subtitle: clean(slide.subtitle, 110), note: clean(slide.note, 110), notes: clean(slide.notes, 900) };
    const items = list(slide.items, 8, (item) => clean(item?.label, 60) ? {
      label: clean(item.label, 60), detail: clean(item.detail, 120), icon: icon(item.icon, layout === 'summary' ? 'check' : 'document'),
      ...(Array.isArray(item.keys) ? { keys: list(item.keys, 4, (key) => clean(key, 10) || null) } : {}),
      ...(Array.isArray(item.points) ? { points: list(item.points, 3, (point) => clean(point, 90) || null) } : {}),
    } : null);
    if (layout === 'cover') return { ...base, kicker: clean(slide.kicker, 40), icons: list(slide.icons, 4, (key) => icon(key, null)), ...(icon(slide.image, null) ? { image: slide.image } : {}) };
    if (layout === 'picture') {
      // drawn: the picture is a drawing made for teaching, not a screenshot, and is labelled as one.
      const picture = deckArt.includes(slide.art) ? { art: slide.art } : icon(slide.image, null) ? { image: slide.image, ...(slide.drawn === true ? { drawn: true } : {}) } : null;
      if (!picture) return null;
      const number = (value) => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
      return { ...base, ...picture, marks: list(slide.marks, 5, (mark) => clean(mark?.at, 20) ? { at: clean(mark.at, 20) } : { x: number(mark?.x), y: number(mark?.y), w: number(mark?.w), h: number(mark?.h) }),
        legend: list(slide.legend, 5, (item) => clean(item?.label, 50) ? { label: clean(item.label, 50), detail: clean(item.detail, 110) } : null) };
    }
    if (layout === 'shortcut') {
      const keys = list(slide.keys, 4, (key) => clean(key, 10) || null);
      return keys.length && deckArt.includes(slide.art) ? { ...base, keys, art: slide.art, caption: clean(slide.caption, 120) } : null;
    }
    if (layout === 'compare' && (items.length !== 2 || items.some((item) => !item.points?.length))) return null;
    if (layout === 'flow') return items.length >= 2 ? { ...base, items, points: list(slide.points, 4, (point) => clean(point, 90) || null) } : null;
    if (layout === 'steps' && slide.separate === true) return items.length ? { ...base, items, separate: true } : null;
    return items.length ? { ...base, items } : null;
  });
  const title = clean(input?.title, 120);
  if (!title || slides.length < 3) throw new Error('A guided deck needs a title and at least three slides.');
  return { title, slides };
}

// ---- Output ----

function pngSize(buffer) { return { w: buffer.readUInt32BE(16), h: buffer.readUInt32BE(20) }; }

function assetStore(images) {
  const all = new Map([...images, ['logo', logo]]);
  return {
    has: (key) => all.has(key),
    get(key) { return all.get(key); },
    size(key) { return all.has(key) ? pngSize(all.get(key)) : { w: 1, h: 1 }; },
  };
}

function contain(size, op) {
  const scale = Math.min(op.w / size.w, op.h / size.h);
  return { x: op.x + (op.w - size.w * scale) / 2, y: op.y + (op.h - size.h * scale) / 2, w: size.w * scale, h: size.h * scale };
}

async function pptxFile(title, canvases, notes, assets) {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE'; pptx.author = 'MSPixelPulse Academy'; pptx.title = title; pptx.lang = 'en-CA';
  const inch = (value) => value / 96;
  const data = new Map();
  canvases.forEach((canvas, index) => {
    const slide = pptx.addSlide();
    for (const op of canvas.ops) {
      const box = { x: inch(op.x), y: inch(op.y), w: inch(op.w ?? op.d), h: inch(op.h ?? op.d) };
      if (op.t === 'rect' || op.t === 'circle') {
        slide.addShape(op.t === 'circle' ? pptx.ShapeType.ellipse : op.r ? pptx.ShapeType.roundRect : pptx.ShapeType.rect, {
          ...box, ...(op.r ? { rectRadius: inch(Math.min(op.r, op.w / 2, op.h / 2)) } : {}),
          fill: op.fill ? { color: op.fill } : { transparency: 100, color: 'FFFFFF' },
          line: op.stroke ? { color: op.stroke, width: op.sw * 0.75, ...(op.dash ? { dashType: 'dash' } : {}) } : { transparency: 100, color: 'FFFFFF' },
          ...(op.shadow ? { shadow: { type: 'outer', color: '4A4030', opacity: 0.16, blur: 14, offset: 5, angle: 90 } } : {}),
        });
      } else if (op.t === 'text') {
        slide.addText(op.text, { ...box, fontFace: 'Arial', fontSize: Math.round(op.size * 0.75 * 10) / 10, bold: op.bold, color: op.color, align: op.align, valign: op.valign === 'top' ? 'top' : 'mid', margin: 0, wrap: true });
      } else if (op.t === 'img') {
        if (!assets.has(op.key)) continue; // a picture that is not in the library is simply left out
        if (!data.has(op.key)) data.set(op.key, 'image/png;base64,' + assets.get(op.key).toString('base64'));
        const fit = contain(assets.size(op.key), op);
        slide.addImage({ data: data.get(op.key), x: inch(fit.x), y: inch(fit.y), w: inch(fit.w), h: inch(fit.h) });
      } else if (op.t === 'arrow') {
        slide.addShape(pptx.ShapeType.line, { x: inch(op.x1), y: inch(op.y), w: inch(op.x2 - op.x1), h: 0, line: { color: op.color, width: 3, endArrowType: 'triangle' } });
      }
    }
    if (notes[index]) slide.addNotes(notes[index]);
  });
  return Buffer.from(await pptx.write({ outputType: 'nodebuffer', compression: true }));
}

const color = (hex) => rgb(parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255);

function roundedPath(w, h, r) {
  const k = Math.min(r, w / 2, h / 2);
  return k ? `M ${k} 0 H ${w - k} Q ${w} 0 ${w} ${k} V ${h - k} Q ${w} ${h} ${w - k} ${h} H ${k} Q 0 ${h} 0 ${h - k} V ${k} Q 0 0 ${k} 0 Z` : `M 0 0 H ${w} V ${h} H 0 Z`;
}

function encodable(text, font) {
  let result = '';
  for (const character of text.normalize('NFC')) {
    try { font.encodeText(character); result += character; } catch { result += character === '→' ? '>' : ' '; }
  }
  return result;
}

function wrapped(text, font, size, width) {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? line + ' ' + word : word;
      if (!line || font.widthOfTextAtSize(next, size) <= width) line = next; else { lines.push(line); line = word; }
    }
    lines.push(line);
  }
  return lines;
}

async function pdfFile(title, canvases, assets) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(title); pdf.setAuthor('MSPixelPulse Academy');
  const regular = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const embedded = new Map(), k = 0.75, height = H * k;
  for (const canvas of canvases) {
    const page = pdf.addPage([W * k, height]);
    for (const op of canvas.ops) {
      if (op.t === 'rect') {
        const path = roundedPath(op.w * k, op.h * k, op.r * k), x = op.x * k, y = height - op.y * k;
        if (op.shadow) page.drawSvgPath(path, { x, y: y - 4, color: rgb(0.29, 0.25, 0.19), opacity: 0.1 });
        page.drawSvgPath(path, { x, y, ...(op.fill ? { color: color(op.fill) } : {}),
          ...(op.stroke ? { borderColor: color(op.stroke), borderWidth: op.sw * k, ...(op.dash ? { borderDashArray: [9, 6] } : {}) } : {}) });
      } else if (op.t === 'circle') {
        page.drawEllipse({ x: (op.x + op.d / 2) * k, y: height - (op.y + op.d / 2) * k, xScale: op.d * k / 2, yScale: op.d * k / 2, color: color(op.fill) });
      } else if (op.t === 'text') {
        const font = op.bold ? bold : regular;
        let size = op.size * k, lines = wrapped(encodable(op.text, font), font, size, op.w * k);
        while (size > 9 && lines.length * size * 1.22 > op.h * k + 1) { size -= 0.75; lines = wrapped(encodable(op.text, font), font, size, op.w * k); }
        const block = lines.length * size * 1.22, start = op.valign === 'top' ? op.y * k : op.y * k + (op.h * k - block) / 2;
        lines.forEach((line, index) => {
          const width = font.widthOfTextAtSize(line, size);
          const x = op.align === 'center' ? (op.x + op.w / 2) * k - width / 2 : op.align === 'right' ? (op.x + op.w) * k - width : op.x * k;
          page.drawText(line, { x, y: height - (start + index * size * 1.22 + size * 0.92), size, font, color: color(op.color) });
        });
      } else if (op.t === 'img') {
        if (!assets.has(op.key)) continue;
        if (!embedded.has(op.key)) embedded.set(op.key, await pdf.embedPng(assets.get(op.key)));
        const fit = contain(assets.size(op.key), op);
        page.drawImage(embedded.get(op.key), { x: fit.x * k, y: height - (fit.y + fit.h) * k, width: fit.w * k, height: fit.h * k });
      } else if (op.t === 'arrow') {
        const y = height - op.y * k;
        page.drawLine({ start: { x: op.x1 * k, y }, end: { x: (op.x2 - 10) * k, y }, thickness: 3, color: color(op.color) });
        page.drawSvgPath('M 0 -7 L 12 0 L 0 7 Z', { x: (op.x2 - 12) * k, y, color: color(op.color) });
      }
    }
  }
  return Buffer.from(await pdf.save());
}

// images: Map of picture name to PNG buffer (app icons, symbols, screenshots). Returns the same pair shape as presentationPair.
export async function guidedDeckPair(input, images = new Map()) {
  const assets = assetStore(images);
  const deck = validatedDeck(input, assets.has);
  const canvases = deck.slides.map((slide, index) => {
    const canvas = new Canvas();
    frame(canvas, slide, index, deck.slides.length);
    layouts[slide.layout](canvas, slide, assets);
    return canvas;
  });
  const stem = deck.title.replace(/[\u0000-\u001f\u007f/\\]/g, '').trim().slice(0, 120);
  const [buffer, preview] = await Promise.all([pptxFile(deck.title, canvases, deck.slides.map(({ notes }) => notes), assets), pdfFile(deck.title, canvases, assets)]);
  return {
    slideCount: deck.slides.length,
    deck: { name: stem + '.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer },
    preview: { name: stem + '-slides.pdf', mimeType: 'application/pdf', buffer: preview },
  };
}
