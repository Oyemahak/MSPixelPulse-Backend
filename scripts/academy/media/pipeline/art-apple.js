// More original teaching illustrations (1600 × 1000), added to the set in art.js: everyday uses of iPhone Mirroring
// and four small Mac tips. Everything shown is made up: the names, the message, the reminders and the files.
(() => {
  const W = 1600, H = 1000;
  const dockIcons = ['finder', 'safari', 'mail', 'photos', 'calendar', 'notes', 'passwords', 'iphone-mirroring', 'settings'];
  const dock = { size: 92, gap: 20, pad: 22 };
  dock.w = dockIcons.length * dock.size + (dockIcons.length - 1) * dock.gap + dock.pad * 2;
  dock.x = (W - dock.w) / 2; dock.y = H - 124 - 22;
  const menubar = (lib, app, menus) => `<div class="menubar"><img class="apple" src="${lib}/symbols/apple-mark.png" alt=""><b>${app}</b>${menus.map((name) => `<span>${name}</span>`).join('')}
    <div class="right"><img src="${lib}/symbols/wifi.png" alt=""><i class="batt"></i><span>Fri 9:41 AM</span></div></div>`;
  const dockHtml = (lib) => `<div class="dock" style="left:${dock.x}px;top:${dock.y}px;width:${dock.w}px">${dockIcons.map((name, i) => `<img src="${lib}/icons/${name}.png" style="left:${dock.pad + i * (dock.size + dock.gap)}px" alt="">`).join('')}</div>`;
  const tones = [['#F7B267', '#F4845F'], ['#7FC8A9', '#3D9970'], ['#89A7F5', '#4C6FE0'], ['#F2A1C4', '#D65A8E'], ['#FFD66B', '#F59F45'], ['#9AD4E6', '#3F9CC2'], ['#C6A7F2', '#8358D6'], ['#B8E08C', '#62A84A'], ['#F5B5A2', '#E0694C']];
  const snap = (i, extra = '') => `<i class="snap ${extra}" style="background:linear-gradient(160deg,${tones[i % tones.length][0]},${tones[i % tones.length][1]})"></i>`;
  const lines = ['Milk', 'Eggs', 'Bread', 'Apples'];

  // A phone drawn with one of several screens showing. `screens` is markup for the inside of the phone.
  const phone = (x, y, screens, cls = '') => `<div class="ap-phone ${cls}" style="left:${x}px;top:${y}px"><div class="ap-screen"><div class="ap-island"></div>${screens}</div></div>`;

  function mirroring(lib) {
    const px = 610, py = 84;
    const apps = ['messages', 'reminders', 'photos', 'calendar', 'notes', 'maps', 'mail', 'safari'];
    const screens = `
      <div class="ap-view ap-home"><div class="ap-apps">${apps.map((name) => `<img src="${lib}/icons/${name}.png" alt="">`).join('')}</div></div>
      <div class="ap-view ap-msg"><div class="ap-bar"><i class="ap-face">M</i><b>Maya</b></div>
        <p class="them">Are we still meeting on Friday?</p><p class="me">Yes. See you at two.</p><p class="them">Lovely, see you then.</p></div>
      <div class="ap-view ap-rem"><h6>Reminders</h6><p><i></i><span>Dentist<small>Friday, 2:00 PM</small></span></p><p><i></i><span>Buy stamps</span></p><p><i></i><span>Water the plants</span></p></div>
      <div class="ap-view ap-pho"><h6>Photos</h6><div class="ap-grid">${[...Array(9).keys()].map((i) => snap(i, i === 4 ? 'lift' : '')).join('')}</div></div>`;
    const html = `<div class="art ap" data-state="">
      <div class="wall"></div>
      ${menubar(lib, 'iPhone Mirroring', ['File', 'Edit', 'View', 'Window', 'Help'])}
      <div class="item" style="left:120px;top:110px"><img src="${lib}/icons/folder.png" alt=""><span>Recipes</span></div>
      <div class="ap-drop" style="left:1190px;top:430px">${snap(4)}<span>Garden photo</span></div>
      <div class="ap-path" style="left:${px + 250}px;top:496px;width:${1190 - px - 250 - 16}px"></div>
      ${phone(px, py, screens)}
      <div class="ap-note" style="left:1090px;top:72px"><div class="ap-noteicon"><img src="${lib}/icons/messages.png" alt=""><img class="badge" src="${lib}/symbols/iphone.png" alt=""></div><div><b>Maya</b><span>Lovely, see you then.</span></div></div>
      <div class="ap-settings" style="left:400px;top:150px">
        <div class="lights"><i></i><i></i><i></i></div>
        <div class="main"><h5><small>System Settings</small>Notifications</h5>
          <div class="row top"><span>Allow notifications from iPhone</span><i class="sw on"></i></div>
          <div class="row"><img src="${lib}/icons/messages.png" alt=""><span>Messages</span><i class="sw on"></i></div>
          <div class="row"><img src="${lib}/icons/reminders.png" alt=""><span>Reminders</span><i class="sw on"></i></div>
          <div class="row"><img src="${lib}/icons/mail.png" alt=""><span>Mail</span><i class="sw"></i></div>
        </div></div>
      ${dockHtml(lib)}
    </div>`;
    const spots = {
      phone: [px - 10, py - 10, 380, 780, 'Your iPhone, on your Mac'], drop: [1170, 410, 250, 240, 'Dropped on the Mac'],
      drag: [px + 110, 380, 1420 - px - 110, 290, ''], note: [1078, 60, 496, 144, 'From your iPhone'],
      allow: [420, 240, 760, 88, 'Allow notifications from iPhone'], apps: [420, 380, 760, 236, 'Choose the apps'], settings: [390, 140, 820, 540, ''],
    };
    return { html, width: W, height: H, spots };
  }

  function tips(lib) {
    const fx = 150, fy = 110, fw = 1300, fh = 720;        // the drawn Finder window used for Quick Look
    const files = [['doc', 'Shopping list'], ['pic', 'Garden photo'], ['doc', 'Letter to Sam'], ['folder', 'Recipes']];
    const html = `<div class="art ap tips" data-state="">
      <div class="wall"></div>
      ${menubar(lib, 'Finder', ['File', 'Edit', 'View', 'Go', 'Window', 'Help'])}
      ${dockHtml(lib)}

      <div class="ap-spot" style="left:360px;top:250px"><div class="field"><i class="glass"></i><span class="hint">Spotlight Search</span><span class="typed app">notes</span><span class="typed calc">15% of 85</span><span class="typed calc answer">= 12.75</span></div>
        <div class="results app"><div class="hit"><img src="${lib}/icons/notes.png" alt=""><span>Notes<small>Application</small></span></div><div><i class="docicon"></i><span>Notes for Friday<small>Document</small></span></div></div></div>

      <div class="ap-clip">
        ${phone(170, 90, `<div class="ap-view ap-list"><h6>Shopping list</h6><div class="picked">${lines.map((line) => `<p>${line}</p>`).join('')}</div><b class="bubble">Copy</b></div>`, 'show')}
        <div class="ap-path" style="left:560px;top:470px;width:250px"></div>
        <div class="ap-win" style="left:800px;top:190px;width:680px;height:520px"><div class="lights"><i></i><i></i><i></i></div><div class="wtitle"><img src="${lib}/icons/notes.png" alt="">Notes</div>
          <div class="page"><h6>Shopping list</h6><div class="pasted">${lines.map((line) => `<p>${line}</p>`).join('')}</div><i class="caret"></i></div></div>
      </div>

      <div class="ap-look">
        <div class="ap-win" style="left:${fx}px;top:${fy}px;width:${fw}px;height:${fh}px"><div class="lights"><i></i><i></i><i></i></div><div class="wtitle"><img src="${lib}/icons/documents-folder.png" alt="">Documents</div>
          <div class="side"><div>Recents</div><div>Desktop</div><div class="cur">Documents</div><div>Downloads</div></div>
          <div class="files">${files.map(([kind, name], i) => `<div class="file${i === 1 ? ' pick' : ''}">${kind === 'folder' ? `<img src="${lib}/icons/folder.png" alt="">` : kind === 'pic' ? snap(1, 'pthumb') : '<i class="docicon big"></i>'}<span>${name}</span></div>`).join('')}</div></div>
        <div class="ap-preview" style="left:470px;top:150px"><div class="qbar"><b>Garden photo</b><span>Open with Preview</span></div><div class="pic">${snap(1)}</div></div>
      </div>

      <div class="ap-air">
        <div class="ap-win" style="left:110px;top:110px;width:860px;height:700px"><div class="lights"><i></i><i></i><i></i></div><div class="wtitle"><img src="${lib}/icons/photos.png" alt="">Photos</div><i class="sharebtn"></i>
          <div class="pic">${snap(1)}</div></div>
        <div class="ap-menu" style="left:650px;top:176px"><p class="hot"><i class="rings"></i>AirDrop</p><p><img src="${lib}/icons/mail.png" alt="">Mail</p><p><img src="${lib}/icons/messages.png" alt="">Messages</p><p><img src="${lib}/icons/notes.png" alt="">Notes</p></div>
        <div class="ap-people" style="left:650px;top:176px"><h6><i class="rings"></i>AirDrop</h6><div class="who"><i class="ap-face">S</i><span>Sam’s iPhone</span></div></div>
        <div class="ap-path" style="left:980px;top:470px;width:170px"></div>
        ${phone(1130, 90, `<div class="ap-view ap-got"><div class="got">${snap(1)}<b>Garden photo</b><span>Received with AirDrop</span></div></div>`, 'show')}
      </div>
    </div>`;
    const spots = {
      spotlight: [340, 230, 920, 124, 'Spotlight'], result: [340, 230, 920, 330, ''], answer: [340, 230, 920, 124, 'The answer'],
      copy: [160, 80, 380, 780, 'Copy on your iPhone'], paste: [790, 180, 700, 540, 'Paste on your Mac'],
      file: [fx + 284 + 250, fy + 96, 230, 250, 'Click once'], preview: [460, 140, 900, 640, 'Quick Look'],
      share: [886, 118, 76, 64, 'Share'], airdrop: [640, 170, 420, 96, 'AirDrop'], person: [640, 170, 420, 330, 'Choose the device'], got: [1120, 80, 380, 780, 'It arrives'],
    };
    return { html, width: W, height: H, spots };
  }

  Object.assign(window.ART, { mirroring, tips });
})();
