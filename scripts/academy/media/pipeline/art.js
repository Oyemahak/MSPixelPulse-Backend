// Original teaching illustrations, drawn in HTML on a 1600 × 1000 canvas. Each returns its markup and the named
// regions ("spots") a beat can point at. `lib` is the URL of the private picture library (icons, symbols).
(() => {
  const W = 1600, H = 1000;
  const dockIcons = ['finder', 'safari', 'mail', 'photos', 'calendar', 'notes', 'passwords', 'iphone-mirroring', 'settings'];
  const dock = { size: 92, gap: 20, pad: 22 };
  dock.w = dockIcons.length * dock.size + (dockIcons.length - 1) * dock.gap + dock.pad * 2;
  dock.x = (W - dock.w) / 2; dock.y = H - 124 - 22;
  const iconX = (name) => dock.x + dock.pad + dockIcons.indexOf(name) * (dock.size + dock.gap);
  const menubar = (lib, app, menus, hot) => `<div class="menubar"><img class="apple" src="${lib}/symbols/apple-mark.png" alt=""><b>${app}</b>${menus.map((name) => name === hot ? `<span class="filehot">${name}</span>` : `<span>${name}</span>`).join('')}
    <div class="right"><i class="stopbtn"></i><img src="${lib}/symbols/wifi.png" alt=""><i class="batt"></i><span>Fri 9:41 AM</span></div></div>`;
  const dockHtml = (lib) => `<div class="dock" style="left:${dock.x}px;top:${dock.y}px;width:${dock.w}px">${dockIcons.map((name) => `<img src="${lib}/icons/${name}.png" style="left:${iconX(name) - dock.x}px" alt="">`).join('')}</div>`;
  const tb = { x: 372, y: 716, w: 856 };
  const optX = tb.x + 520;

  function mac(lib) {
    const colours = ['#59C173', '#F5A65B', '#5B8DEF', '#EF6F6C', '#F2C94C', '#9B6DDE', '#4FC3D9', '#F28AB2', '#7ED6A5', '#FFB86B', '#6FA8FF', '#C29BFF'];
    const html = `<div class="art mac" data-state="">
      <div class="wall"></div>
      ${menubar(lib, 'Finder', ['File', 'Edit', 'View', 'Go', 'Window', 'Help'])}
      <div class="item" style="left:1370px;top:110px"><img src="${lib}/icons/folder.png" alt=""><span>Recipes</span></div>
      <div class="item" style="left:1370px;top:290px"><div class="doc"></div><span>Shopping list</span></div>
      <div class="item shotfile" style="left:1150px;top:110px"><div class="mini"></div><span>Screenshot 2026-12-11 at 9.41.03 AM</span></div>
      <div class="dimmer"><div class="sel" style="left:420px;top:230px;width:640px;height:380px"><span>640 × 380</span></div><div class="cross" style="left:1038px;top:588px"></div></div>
      <div class="phone" style="left:650px;top:150px"><div class="screen"><div class="island"></div><div class="grid">${colours.map((c) => `<i style="background:${c}"></i>`).join('')}</div>
        <div class="tray">${colours.slice(0, 4).map((c) => `<i style="background:${c}"></i>`).join('')}</div></div></div>
      ${dockHtml(lib)}
      <div class="bar" style="left:${tb.x}px;top:${tb.y}px;width:${tb.w}px">
        <div class="x" style="left:14px;width:52px">✕</div><div class="sep" style="left:76px"></div>
        <div style="left:90px;width:72px"><i class="glyph"></i></div><div style="left:166px;width:72px"><i class="glyph win"></i></div><div style="left:242px;width:72px"><i class="glyph dash"></i></div>
        <div class="sep" style="left:326px"></div>
        <div class="recfull" style="left:340px;width:76px"><i class="glyph rec"></i></div><div class="recpart" style="left:420px;width:76px"><i class="glyph dash rec"></i></div>
        <div class="sep" style="left:508px"></div>
        <div style="left:520px;width:150px">Options ⌄</div>
        <div class="go" style="left:694px;width:148px"><span class="cap">Capture</span><span class="rec">Record</span></div>
      </div>
      <div class="optmenu" style="left:${optX - 90}px;top:${tb.y - 396}px"><h6>Save to</h6><p class="tick">Desktop</p><p>Documents</p><p>Clipboard</p><p>Mail</p><p>Other Location…</p><hr><h6>Timer</h6><p class="tick">None</p><p>5 Seconds</p></div>
      <div class="thumb" style="left:1320px;top:${dock.y - 190}px"></div>
      <div class="flash"></div>
    </div>`;
    const spots = {
      apple: [14, 4, 52, 44, 'Apple menu'], bar: [0, 0, W, 52, 'Menu bar'], dock: [dock.x, dock.y, dock.w, 124, 'Dock'],
      desk: [150, 110, 1080, 560, 'Desktop'], finder: [iconX('finder') - 6, dock.y + 10, 104, 104, 'Finder'],
      mirror: [iconX('iphone-mirroring') - 6, dock.y + 10, 104, 104, 'iPhone Mirroring'], photosicon: [iconX('photos') - 6, dock.y + 10, 104, 104, 'Photos'],
      thumb: [1312, dock.y - 198, 266, 172, 'Preview'], shotfile: [1150, 100, 190, 190, 'Saved on the desktop'], sel: [410, 220, 660, 400, 'Drag a box'],
      toolbar: [tb.x - 6, tb.y - 6, tb.w + 12, 104, 'Screenshot toolbar'], recfull: [tb.x + 336, tb.y + 8, 84, 76, 'Record Entire Screen'], recpart: [tb.x + 416, tb.y + 8, 84, 76, 'Record Selected Portion'],
      recboth: [tb.x + 334, tb.y + 6, 168, 80, 'Recording choices'], options: [tb.x + 516, tb.y + 8, 158, 76, 'Options'], record: [tb.x + 690, tb.y + 8, 156, 76, 'Record'],
      saveto: [optX - 96, tb.y - 400, 342, 300, 'Save to'], stop: [1600 - 26 - 330, 3, 60, 46, 'Stop'], phone: [640, 140, 320, 640, 'Your iPhone, on your Mac'],
    };
    return { html, width: W, height: H, spots };
  }

  function photos(lib) {
    const win = { x: 110, y: 96, w: 1380, h: 820 };
    const tiles = [['#F7B267', '#F4845F'], ['#7FC8A9', '#3D9970'], ['#89A7F5', '#4C6FE0'], ['#F2A1C4', '#D65A8E'], ['#FFD66B', '#F59F45'], ['#9AD4E6', '#3F9CC2'], ['#C6A7F2', '#8358D6'], ['#B8E08C', '#62A84A'], ['#F5B5A2', '#E0694C'], ['#A9C1F7', '#5B79DB'], ['#F8D38D', '#E59A3C'], ['#9FE0CF', '#3CA88C']];
    const tw = 250, th = 176, gx = 24, gy = 24, ox = win.x + 286, oy = win.y + 84;
    const at = (i) => [ox + (i % 4) * (tw + gx), oy + Math.floor(i / 4) * (th + gy)];
    const fileX = 26 + 27 + 30 + 100 + 30;  // apple mark, gap, app name, gap
    const html = `<div class="art photos" data-state="">
      <div class="wall"></div>
      ${menubar(lib, 'Photos', ['File', 'Edit', 'Image', 'View', 'Window', 'Help'], 'File')}
      <div class="win" style="left:${win.x}px;top:${win.y}px;width:${win.w}px;height:${win.h}px">
        <div class="lights"><i></i><i></i><i></i></div>
        <div class="side"><h6>Photos</h6><div class="cur">Library</div><div>Favourites</div><div>Recently Saved</div><h6>Albums</h6><div>Family</div><div>Garden</div></div>
        <div class="wtitle">Library</div>
      </div>
      ${tiles.map(([a, b], i) => `<div class="tile${i === 1 ? ' pick' : ''}" style="left:${at(i)[0]}px;top:${at(i)[1]}px;width:${tw}px;height:${th}px;background:linear-gradient(160deg,${a},${b})"></div>`).join('')}
      <div class="menu filemenu" style="left:${fileX - 24}px;top:56px"><p>New Album</p><p>New Smart Album…</p><hr><p>Import…</p><p class="hot">Export <span>›</span></p><hr><p>Close</p></div>
      <div class="menu submenu" style="left:${fileX + 258}px;top:232px"><p class="hot">Export 1 Photo…</p><p>Export Unmodified Original for 1 Photo…</p></div>
      <div class="sheet" style="left:420px;top:230px;width:760px"><h5>Export 1 Photo</h5>
        <div class="row"><label>Photo Kind:</label><div class="pop"><span>JPEG</span><span>⌄</span></div></div>
        <div class="row"><label>Save to:</label><div class="pop"><span><img src="${lib}/icons/folder.png" alt="">Recipes</span><span>⌄</span></div></div>
        <div class="btns"><span>Cancel</span><span class="primary">Export</span></div></div>
    </div>`;
    const spots = {
      photo: [at(1)[0] - 14, at(1)[1] - 14, tw + 28, th + 28, 'Your picture'], file: [fileX - 16, 2, 96, 48, 'File'],
      exportitem: [fileX - 22, 56 + 10 + 3 * 46 + 16, 250, 50, 'Export'], exportone: [fileX + 262, 238, 300, 54, 'Export 1 Photo'],
      exportboth: [185, 212, 850, 86, ''], where: [600, 380, 560, 62, 'Choose where to save'], exportbtn: [1010, 472, 150, 62, 'Export'], window: [win.x, win.y, win.w, win.h, ''],
    };
    return { html, width: W, height: H, spots };
  }

  window.ART = { mac, photos };
})();
