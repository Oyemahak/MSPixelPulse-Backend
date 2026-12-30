// Draws one lesson video frame at a time. render-frames.mjs calls setup() once, then apply(beat) and step(ms).
(() => {
  let config, beats = [], current = null;
  const stage = () => document.getElementById('stage');
  const el = (tag, cls, html) => { const node = document.createElement(tag); if (cls) node.className = cls; if (html != null) node.innerHTML = html; return node; };
  const esc = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const flush = () => void document.body.offsetWidth;
  const picture = (name) => /^(icons|symbols|screenshots)\//.test(name) ? config.library + '/' + name + '.png' : config.assets + '/' + name;
  const iconUrl = (name) => name.includes('/') ? picture(name) : config.library + '/icons/' + name + '.png';
  const keyNames = { shift: ['⇧', 'shift'], command: ['⌘', 'command'], option: ['⌥', 'option'], control: ['⌃', 'control'], return: ['↩', 'return'], space: ['', 'space'], esc: ['esc', ''] };

  window.setup = async (options) => {
    config = options;
    const { format, data } = options;
    document.documentElement.dataset.theme = data.theme === 'night' ? 'night' : 'warm';
    const frame = document.getElementById('frame');
    frame.dataset.format = format;
    const tall = format === 'tall';
    frame.style.setProperty('--pad', tall ? '48px' : '64px');
    frame.style.setProperty('--top', tall ? '40px' : '38px');
    frame.style.setProperty('--stage-top', tall ? '116px' : '126px');
    frame.style.setProperty('--stage-bottom', tall ? '62px' : '64px');
    if (data.visualAspect) frame.style.setProperty('--visual-aspect', data.visualAspect);
    // Optional: keep the bottom part of the frame (a fraction of its height) free of anything to read, because a phone's
    // own full-screen player draws captions there and video players show their controls there. Off unless asked for.
    const safe = Math.min(0.3, Math.max(0, Number(data.safeBottom) || 0));
    if (safe) {
      frame.dataset.safe = '';
      frame.style.setProperty('--stage-top', tall ? '104px' : '108px');
      frame.style.setProperty('--stage-bottom', Math.ceil(window.innerHeight * safe) + 'px');
    }
    document.querySelector('.brand i').style.backgroundImage = `url("${options.logo}")`;
    document.querySelector('.brand span').textContent = data.brand || '';
    let visual = null;
    data.chapters.forEach((chapter, c) => chapter.beats.forEach((beat) => {
      const show = { type: 'split', ...beat.show };
      if (show.type === 'split') { if (show.visual) visual = show.visual; else show.visual = visual; }
      beats.push({ chapter: c, show });
    }));
    document.querySelector('.progress').innerHTML = data.chapters.map(() => '<b></b>').join('');
    await document.fonts.ready;
    return beats.length;
  };

  function titleScene(show) {
    const scene = el('div', 'scene title' + (show.items ? ' compact' : ''));
    scene.innerHTML = (show.kicker ? `<div class="kicker">${esc(show.kicker)}</div>` : '') + `<h1>${esc(show.title)}</h1>` + (show.subtitle ? `<p>${esc(show.subtitle)}</p>` : '')
      + (show.icons ? `<div class="icons">${show.icons.map((name) => `<img src="${iconUrl(name)}" alt="">`).join('')}</div>` : '')
      + (show.items ? `<div class="items">${show.items.map((item) => `<div><img src="${iconUrl(item.icon)}" alt="">${esc(item.label)}</div>`).join('')}</div>` : '');
    return scene;
  }

  function visualLayer(visual) {
    const layer = el('div', 'layer');
    if (visual.card) {
      layer.dataset.kind = 'card';
      layer.innerHTML = `<div class="card">${visual.card.icon ? `<img src="${iconUrl(visual.card.icon)}" alt="">` : ''}<h3>${esc(visual.card.label)}</h3>${(visual.card.examples || []).map((line) => `<div class="eg">${esc(line)}</div>`).join('')}${visual.card.note ? `<small>${esc(visual.card.note)}</small>` : ''}</div>`;
      layer.caption = visual.label ?? 'Illustration';
      return layer;
    }
    const canvas = el('div', 'canvas');
    let spots = {}, width, height, label = visual.label;
    if (visual.art) {
      const art = window.ART[visual.art](config.library);
      canvas.innerHTML = art.html; ({ width, height } = art);
      spots = Object.fromEntries(Object.entries(art.spots).map(([name, [x, y, w, h, text]]) => [name, { x, y, w, h, text }]));
      label = label ?? 'Illustration';
    } else {
      width = visual.width || 1800; height = visual.height || 1100;
      canvas.innerHTML = `<img class="shot" src="${picture(visual.image)}" alt="">`;
      for (const [name, [x, y, w, h, text]] of Object.entries(visual.spots || {})) spots[name] = { x: x * width, y: y * height, w: w * width, h: h * height, text };
    }
    canvas.style.width = width + 'px'; canvas.style.height = height + 'px';
    const ring = el('div', 'ring', '<span></span>');
    canvas.append(ring);
    layer.append(canvas);
    Object.assign(layer, { canvas, ring, spots, size: { width, height }, caption: label || '' });
    return layer;
  }

  // A drawing can mark a part with data-spot="name". Its place is measured where the browser actually drew it, so the
  // ring follows the words around it (a button inside a sentence moves when the sentence changes). The numbers in
  // the drawing's spots list are kept as the fallback, and for parts that are hidden at the moment.
  function measured(layer, name) {
    const spot = layer.spots[name];
    const part = layer.canvas.querySelector(`[data-spot="${name}"]`);
    if (!part) return spot;
    const frame = layer.canvas.getBoundingClientRect(), rect = part.getBoundingClientRect();
    if (!rect.width || !rect.height || !frame.width) return spot;
    const unit = layer.size.width / frame.width;
    return { x: (rect.left - frame.left) * unit, y: (rect.top - frame.top) * unit, w: rect.width * unit, h: rect.height * unit, text: spot?.text ?? part.dataset.spotLabel ?? '' };
  }

  function place(layer, show, instant) {
    if (!layer.canvas) return;
    const box = layer.parentElement.getBoundingClientRect();
    const { width, height } = layer.size;
    const fit = Math.min(box.width / width, box.height / height);
    const tall = config.format === 'tall';
    const art = layer.canvas.querySelector('.art');
    if (art) art.dataset.state = show.state || '';
    const spot = show.focus ? measured(layer, show.focus) : null;
    let scale = fit, cx = width / 2, cy = height / 2;
    if (spot && show.zoom !== false) {
      const margin = typeof show.zoom === 'number' ? show.zoom : 2.3;
      scale = Math.max(fit, Math.min(box.width / (spot.w * margin), box.height / (spot.h * margin), fit * (tall ? 3.4 : 2.7)));
      cx = spot.x + spot.w / 2; cy = spot.y + spot.h / 2;
    }
    const clamp = (centre, size, view) => size * scale <= view ? (view - size * scale) / 2 : Math.min(0, Math.max(view - size * scale, view / 2 - centre * scale));
    const tx = clamp(cx, width, box.width), ty = clamp(cy, height, box.height);
    const set = () => { layer.canvas.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`; layer.canvas.style.setProperty('--s', scale); };
    if (instant) { layer.canvas.style.transition = 'none'; set(); flush(); layer.canvas.style.transition = ''; } else set();
    const ring = layer.ring;
    if (spot) {
      const pad = 10 / scale;
      const position = () => { ring.style.left = spot.x - pad + 'px'; ring.style.top = spot.y - pad + 'px'; ring.style.width = spot.w + pad * 2 + 'px'; ring.style.height = spot.h + pad * 2 + 'px'; };
      const tag = ring.firstChild;
      tag.textContent = show.label === false ? '' : (show.label ?? spot.text ?? '');
      tag.className = (spot.y * scale + ty) > 90 ? 'above' : 'below';
      // A label starts at the ring's left edge; near the right side of the picture it would be cut off, so it ends at
      // the ring's right edge instead.
      const tagRight = (spot.x - pad) * scale + tx + tag.offsetWidth * scale;
      if (tag.textContent && tagRight > box.width - 12) tag.classList.add('end');
      if (!ring.classList.contains('on') || instant) { ring.style.transition = 'none'; position(); flush(); ring.style.transition = ''; } else position();
      ring.classList.add('on');
    } else ring.classList.remove('on');
  }

  function infoPanel(show) {
    const panel = el('div', 'panel');
    const keys = show.keys ? `<div class="keys">${show.keys.map((name, i) => { const [glyph, word] = keyNames[String(name).toLowerCase()] || [String(name), '']; return (i ? '<span class="plus">+</span>' : '') + `<div class="key"><b>${esc(glyph || word)}</b>${glyph && word ? `<small>${word}</small>` : ''}</div>`; }).join('')}</div>` : '';
    const list = show.list ? `<div class="list${show.list.length > 4 ? ' long' : ''}">${show.list.map((item, i) => { const entry = typeof item === 'string' ? { label: item } : item; return `<div>${entry.icon ? `<img src="${iconUrl(entry.icon)}" alt="">` : `<i>${show.numbered === false ? '✓' : i + 1}</i>`}<span>${esc(entry.label)}</span></div>`; }).join('')}</div>` : '';
    const heading = show.heading ? `<h2>${esc(show.heading)}</h2>` : '';
    const icon = show.icon ? `<img class="appicon" src="${iconUrl(show.icon)}" alt="">` : '';
    panel.innerHTML = (icon ? `<div class="head">${icon}${heading}</div>` : heading) + keys + (show.text ? `<p>${esc(show.text)}</p>` : '') + list;
    return panel;
  }

  function tune(panel, show) {
    panel.querySelectorAll('.key').forEach((key, i) => key.classList.toggle('down', i < (show.down ?? 0)));
    panel.querySelectorAll('.list > div').forEach((row, i) => {
      row.classList.toggle('active', show.active === i);
      row.classList.toggle('later', show.reveal !== false && show.active != null && i > show.active);
    });
  }

  window.apply = async (index) => {
    const { chapter, show } = beats[index];
    document.querySelectorAll('.gone').forEach((node) => node.remove());
    document.querySelector('.chapter').textContent = config.data.chapters[chapter].title;
    document.querySelectorAll('.progress b').forEach((bar, i) => bar.classList.toggle('on', i <= chapter));
    const fresh = [];
    const leave = (node) => { if (node) { node.classList.remove('on'); node.classList.add('gone'); } };
    if (show.type === 'title') {
      const key = JSON.stringify(show);
      if (!current || current.key !== key) { leave(current?.scene); const scene = titleScene(show); stage().append(scene); fresh.push(scene); current = { key, scene }; }
    } else {
      if (!current || current.key !== 'split') {
        leave(current?.scene);
        const scene = el('div', 'scene split', '<div class="vwrap"><div class="visual"></div><div class="vcap"></div></div><div class="info"></div>');
        stage().append(scene); fresh.push(scene);
        current = { key: 'split', scene, visual: scene.querySelector('.visual'), cap: scene.querySelector('.vcap'), info: scene.lastChild };
      }
      const visualKey = JSON.stringify(show.visual);
      let instant = false;
      if (current.visualKey !== visualKey) {
        leave(current.layer);
        current.layer = visualLayer(show.visual); current.visualKey = visualKey;
        current.visual.append(current.layer); fresh.push(current.layer); instant = true;
        current.cap.textContent = current.layer.caption || '';
      }
      const infoKey = JSON.stringify([show.icon, show.heading, show.text, show.keys, show.list, show.numbered]);
      if (current.infoKey !== infoKey) {
        leave(current.panel);
        current.panel = infoPanel(show); current.infoKey = infoKey;
        current.info.append(current.panel); fresh.push(current.panel);
        tune(current.panel, { ...show, down: 0 });
      }
      await Promise.all([...document.images].map((image) => image.decode().catch(() => {})));
      flush();
      place(current.layer, show, instant);
      tune(current.panel, show);
    }
    await Promise.all([...document.images].map((image) => image.decode().catch(() => {})));
    flush();
    fresh.forEach((node) => node.classList.add('on'));
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    window.step(0);
  };

  window.step = (ms) => { for (const animation of document.getAnimations()) { animation.pause(); animation.currentTime = Math.min(ms, animation.effect.getComputedTiming().endTime); } };
  window.settle = () => { for (const animation of document.getAnimations()) animation.finish(); document.querySelectorAll('.gone').forEach((node) => node.remove()); };
  window.poster = async (show) => {
    document.querySelector('.chapter').style.visibility = 'hidden'; document.querySelector('.progress').style.visibility = 'hidden';
    stage().innerHTML = ''; const scene = titleScene(show); scene.classList.add('on'); scene.style.transition = 'none'; stage().append(scene);
    await Promise.all([...document.images].map((image) => image.decode().catch(() => {})));
  };
})();
