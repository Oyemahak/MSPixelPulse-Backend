// Original teaching illustrations for web lessons (an email inbox, an email settings page, a browser with an AI
// side panel, and a "what to share" card), drawn in HTML on a 1600 × 1000 canvas like art.js. They are drawings made
// for teaching, not screenshots, and scene.js always labels them "Illustration". People, emails and websites are fictional.
// Each returns its markup and the named regions ("spots") a beat can point at; `state` words switch parts on and off.
(() => {
  const W = 1600, H = 1000;
  const sym = (lib, name, cls = '') => `<img class="sym ${cls}" src="${lib}/symbols/${name}.png" alt="">`;

  // ---- Email (in the style of Gmail on a computer) ----
  const mailTop = (lib, search = '<span class="ph">Search mail</span><span class="typed">from:maple dental</span>') => `<div class="m-top">
      <div class="m-burger"><i></i><i></i><i></i></div>${sym(lib, 'email', 'm-logo')}<b class="m-name">Gmail</b>
      <div class="m-search">${sym(lib, 'search')}${search}</div>
      <div class="m-gear">${sym(lib, 'gear')}</div><div class="m-me">S</div></div>`;
  const mails = [
    ['Maple Dental Clinic', 'Appointment confirmation', 'Your visit is on Friday at 10:30 AM', '9:12 AM'],
    ['Riverside Library', 'Your book is ready', 'You can pick it up at the front desk', 'Yesterday'],
    ['Dana Lee', 'Lunch next week?', 'Would Tuesday work for you', 'Mon'],
    ['Green Grocer', 'Your order was delivered', 'Thank you for shopping with us', 'Sun'],
    ['Sunny Travel', 'Ideas for a weekend away', 'Three quiet places close to home', 'Dec 6'],
    ['City Water', 'Your statement is ready', 'View it any time in your account', 'Dec 4'],
  ];
  const list = { x: 300, y: 104, w: 1280, row: 82 };

  function gmail(lib) {
    const html = `<div class="art web mail" data-state="">
      ${mailTop(lib)}
      <div class="m-side"><div class="m-compose">${sym(lib, 'pencil')}Compose</div>
        ${[['email', 'Inbox', 'cur'], ['star', 'Starred'], ['snooze', 'Snoozed'], ['send', 'Sent'], ['calendar-clock', 'Scheduled'], ['archive', 'All Mail']].map(([icon, name, cls]) => `<div class="m-nav ${cls || ''}">${sym(lib, icon)}${name}</div>`).join('')}
        <h6>Labels</h6><div class="m-nav m-labelnav"><i class="dot"></i>Appointments</div></div>
      <div class="m-list" style="left:${list.x}px;top:${list.y}px;width:${list.w}px">
        ${mails.map(([from, subject, snippet, when], i) => `<div class="m-row${i === 0 ? ' first' : ''}${i < 2 ? ' unread' : ''}"><i class="box"></i><i class="star"></i><b>${from}</b>
          <span class="what">${i === 0 ? '<em class="chip">Appointments</em>' : ''}<strong>${subject}</strong> – ${snippet}</span><span class="when">${when}</span>
          ${i === 0 ? `<span class="acts">${sym(lib, 'archive')}${sym(lib, 'email')}${sym(lib, 'snooze')}</span>` : ''}</div>`).join('')}
      </div>
      <div class="m-pop m-snooze" style="left:1240px;top:192px"><h6>Snooze until…</h6><p>Later today <span>6:00 PM</span></p><p>Tomorrow <span>8:00 AM</span></p><p class="hot">Later this week <span>Fri, 8:00 AM</span></p><p>Next week <span>Mon, 8:00 AM</span></p><hr><p>${sym(lib, 'calendar-clock')}Pick date &amp; time</p></div>
      <div class="m-toast">Conversation archived. <b>Undo</b></div>
      <div class="m-quick"><h5>Quick settings <span>✕</span></h5><div class="m-all">See all settings</div><h6>Density</h6><p>Default</p><p>Comfortable</p><p>Compact</p><h6>Theme</h6><p>View all</p></div>
      <div class="m-write"><h5>New Message <span>✕</span></h5><p class="line"><span>To</span> dana@example.com</p><p class="line">Lunch next week</p>
        <p class="body">Hello Dana,<br><br>Tuesday works well for me. Shall we meet at noon?<br><br>See you then,<br>Sam</p>
        <div class="m-send"><b>Send</b><i>▾</i></div><div class="m-sched">${sym(lib, 'calendar-clock')}Schedule send</div></div>
    </div>`;
    const spots = {
      search: [330, 16, 760, 56, 'Search'], row: [list.x, list.y, list.w, list.row, ''], star: [list.x + 56, list.y + 16, 50, 50, 'Star'],
      chip: [list.x + 396, list.y + 18, 196, 46, 'Label'], acts: [list.x + list.w - 212, list.y + 14, 200, 54, ''], archive: [list.x + list.w - 206, list.y + 14, 60, 54, 'Archive'],
      snoozebtn: [list.x + list.w - 78, list.y + 14, 60, 54, 'Snooze'], snooze: [1240, 192, 340, 376, 'Snooze until…'], starred: [14, 248, 256, 50, 'Starred'],
      snoozed: [14, 298, 256, 50, 'Snoozed'], allmail: [14, 448, 256, 50, 'All Mail'], labelnav: [14, 552, 256, 50, 'Your label'], compose: [24, 108, 206, 64, 'Compose'],
      write: [960, 400, 620, 600, ''], send: [984, 916, 174, 60, 'Send'], sendarrow: [1100, 916, 58, 60, 'The arrow beside Send'], sched: [984, 838, 320, 64, 'Schedule send'],
      gear: [1400, 18, 60, 52, 'Settings'], seeall: [1204, 164, 372, 60, 'See all settings'], quick: [1180, 88, 420, 420, ''], inbox: [list.x, list.y, list.w, list.row * 6, ''],
    };
    return { html, width: W, height: H, spots };
  }

  function gmailsettings(lib) {
    const tabs = ['General', 'Labels', 'Inbox', 'Accounts and Import', 'Filters and Blocked Addresses', 'Advanced'];
    const html = `<div class="art web mail mset" data-state="">
      ${mailTop(lib, '<span class="ph" style="opacity:1">Search mail</span>')}
      <div class="s-banner"><b>Vacation responder</b> is on: Thank you for your message <u>End now</u> <u>Vacation Settings</u></div>
      <h3 class="s-title">Settings</h3>
      <div class="s-tabs">${tabs.map((name, i) => `<span class="${i === 0 ? 'gen' : i === 5 ? 'adv' : ''}">${name}</span>`).join('')}</div>
      <div class="s-general">
        <div class="s-label"><b>Vacation responder:</b><small>Sends an automatic reply to incoming messages.</small></div>
        <div class="s-radio off"><i></i>Vacation responder off</div>
        <div class="s-radio on"><i></i>Vacation responder on</div>
        <div class="s-field" style="top:384px"><label>First day:</label><div class="in short"><span>December 21, 2026</span></div><label class="second"><i class="tick"></i>Last day:</label><div class="in short"><span>December 28, 2026</span></div></div>
        <div class="s-field" style="top:456px"><label>Subject:</label><div class="in"><span>Thank you for your message</span></div></div>
        <div class="s-field" style="top:528px"><label>Message:</label><div class="in tall"><span>Hello,<br><br>Thank you for reaching out. I am currently away and will respond as soon as I return.<br><br>Thank you for your patience.</span></div></div>
        <div class="s-only"><i></i>Only send a response to people in my Contacts</div>
        <div class="s-buttons"><span class="save">Save Changes</span><span>Cancel</span></div>
      </div>
      <div class="s-advanced">
        <div class="s-label"><b>Templates:</b><small>Turn frequent messages into templates to save time.</small></div>
        <div class="s-radio en"><i></i>Enable</div><div class="s-radio dis"><i></i>Disable</div>
        <div class="s-card"><h5>A saved message</h5><p>Hello,<br>Thank you for your order. It will be ready on Friday.<br>Kind regards, Sam</p></div>
        <div class="s-buttons"><span class="save">Save Changes</span><span>Cancel</span></div>
      </div>
    </div>`;
    const spots = {
      gear: [1400, 18, 60, 52, 'Settings'], general: [50, 212, 140, 56, 'General'], advanced: [1030, 212, 152, 56, 'Advanced'], section: [50, 280, 1500, 110, ''],
      on: [436, 322, 420, 48, 'Vacation responder on'], days: [436, 378, 1000, 62, 'First day and last day'], subject: [436, 450, 1000, 62, 'Subject'], message: [436, 522, 1000, 256, 'Message'],
      form: [436, 372, 1010, 412, ''], save: [560, 872, 250, 68, 'Save Changes'], banner: [0, 88, 1600, 60, ''], endnow: [936, 92, 124, 52, 'End now'],
      templates: [50, 280, 1100, 110, 'Templates'], enable: [436, 290, 200, 48, 'Enable'], saved: [436, 420, 800, 300, ''],
    };
    return { html, width: W, height: H, spots };
  }

  // ---- A browser window with an AI side panel (in the style of Gemini in Chrome) ----
  const panel = { x: 1056, w: 544 };
  const chats = [
    ['Explain this page in simple English and tell me the important things I need to remember.',
      '<ul><li>Your appointment is on <b>Friday at 10:30 AM</b>. Arrive ten minutes early.</li><li>Bring your health card, insurance card and a list of your medicines.</li><li>To change it, tell the clinic at least 24 hours before.</li></ul>'],
    ['Compare these two pages and explain the main differences in simple English.',
      '<table><tr><th></th><th>Clear Phone</th><th>North Mobile</th></tr><tr><td>Price</td><td>$35 a month</td><td>$42 a month</td></tr><tr><td>Data</td><td>10 GB</td><td>40 GB</td></tr><tr><td>Contract</td><td>None</td><td>Two years</td></tr></table><p class="fine">Please check prices on the original websites.</p>'],
    ['Where can I find the instructions for changing this setting?',
      '<p>Look under <b>“Changing your email reminders”</b>.</p><p>Open My account, then Settings, then Notifications.</p>'],
    ['Write a short and friendly email asking to reschedule an appointment.',
      '<div class="draft"><b>Subject: Request to reschedule</b><p>Hello,</p><p>I have an appointment on Friday at 10:30 AM. Would it be possible to move it to another day next week?</p><p>Thank you for your help.</p><p>Kind regards,<br>Sam</p></div><span class="copy">Copy</span>'],
    ['Explain what this button does, using very simple English.',
      '<p>The <b>Renew</b> button lets you keep a book for three more weeks, so you do not need to return it yet.</p>'],
  ];

  function gemini(lib) {
    const tab = (cls, colour, letter, name) => `<div class="b-tab ${cls}"><i style="background:${colour}">${letter}</i><span>${name}</span><u>✕</u></div>`;
    const html = `<div class="art web browser" data-state="">
      <div class="b-strip"><div class="lights"><i></i><i></i><i></i></div><div class="b-drop">⌄</div>
        ${tab('t1', '#1E8E5A', 'M', 'Maple Dental Clinic')}${tab('t2', '#7A4BD6', 'C', 'Clear Phone – Everyday plan')}${tab('t3', '#D97A1A', 'N', 'North Mobile – Plus plan')}${tab('t4', '#2B8C8C', 'R', 'Riverside Library – Help')}
        <div class="b-plus">+</div><div class="b-ask">${sym(lib, 'sparkles')}Ask Gemini</div></div>
      <div class="b-bar"><span class="nav">←</span><span class="nav dim">→</span><span class="nav">⟳</span>
        <div class="b-url"><span class="u1">mapledental.example</span><span class="u2">clearphone.example</span><span class="u4">riversidelibrary.example</span></div><div class="b-me"></div><span class="b-more">⋮</span></div>
      <div class="b-page p1"><header><i style="background:#1E8E5A">M</i><b>Maple Dental Clinic</b></header><em>Appointment information</em><h1>Your appointment on Friday</h1>
        <p class="lead">Thank you for booking with us. Please read the details below before your visit.</p>
        <div class="cards"><div><b>Date and time</b>Friday, 10:30 AM. Please arrive ten minutes early.</div><div><b>Where</b>12 Maple Street, second floor.</div><div><b>What to bring</b>Your health card, insurance card and a list of medicines.</div></div>
        <h2>Before your visit</h2><p>If you need to change your appointment, please tell us at least 24 hours before. Appointments missed without notice may have a fee. New patients are asked to fill in a short health form at the front desk.</p>
        <h2>After your visit</h2><p>We will send a reminder for your next check-up by email.</p></div>
      <div class="b-page p2"><header><i style="background:#7A4BD6">C</i><b>Clear Phone</b></header><em>Phone plan</em><h1>Everyday plan</h1><p class="lead">A simple plan for calls, messages and a little internet.</p>
        <div class="rows"><p><span>Price</span>$35 each month</p><p><span>Calls and messages</span>Unlimited in Canada</p><p><span>Internet data</span>10 GB each month</p><p><span>Contract</span>No contract. Cancel any time.</p><p><span>Activation fee</span>$20, one time</p></div></div>
      <div class="b-page p4"><header><i style="background:#2B8C8C">R</i><b>Riverside Library</b></header><em>Help</em><h1>Help with your library account</h1>
        <h2>Borrowing</h2><p>You can borrow up to ten books at one time. Most books are due back after three weeks.</p>
        <h2>Renewing a book</h2><p>Open My account, choose Loans, and select <span class="btn" data-spot="renew">Renew</span> beside the book.</p>
        <h2 class="mark">Changing your email reminders</h2><p>Open My account, choose Settings, then Notifications. Turn email reminders on or off, and select Save.</p>
        <h2>Changing your PIN</h2><p>Open My account, choose Settings, then Security.</p></div>
      <div class="b-panel" style="left:${panel.x}px;width:${panel.w}px"><h5>${sym(lib, 'sparkles')}Gemini <span>✕</span></h5>
        <div class="hello">Hello. How can I help with this page?</div>
        ${chats.map(([question, answer], i) => `<div class="q q${i + 1}">${question}</div><div class="a a${i + 1}">${answer}</div>`).join('')}
        <div class="b-shared"><h6>Shared tabs</h6><p><i style="background:#7A4BD6">C</i>Clear Phone – Everyday plan<u>✕</u></p><p><i style="background:#D97A1A">N</i>North Mobile – Plus plan<u>✕</u></p></div>
        <div class="b-add"><h6>Add tabs</h6><p class="yes"><b>✓</b><i style="background:#7A4BD6">C</i>Clear Phone – Everyday plan</p><p class="yes"><b>✓</b><i style="background:#D97A1A">N</i>North Mobile – Plus plan</p><p><b></b><i style="background:#1E8E5A">M</i>Maple Dental Clinic</p></div>
        <div class="b-chip"><b>✓</b><span class="c1">Maple Dental Clinic</span><span class="c2">2 tabs shared</span><span class="c4">Riverside Library – Help</span></div>
        <div class="b-box"><span class="plus">+</span><span class="ph">Ask Gemini</span><span class="go">↑</span></div></div>
    </div>`;
    const px = panel.x, spots = {
      ask: [1340, 12, 244, 52, 'Ask Gemini'], panel: [px, 148, panel.w, 852, ''], box: [px + 20, 906, panel.w - 40, 74, 'Type your question here'], add: [px + 28, 914, 58, 58, 'Add tabs'],
      chip: [px + 20, 848, 330, 48, 'This page is shared'], question: [px + 60, 220, panel.w - 80, 150, ''], answer: [px + 20, 380, panel.w - 40, 440, ''], talk: [px + 14, 212, panel.w - 28, 620, ''],
      addtabs: [px + 20, 590, panel.w - 40, 250, 'Add tabs'], shared: [px + 20, 620, panel.w - 40, 220, 'Shared tabs'], remove: [px + panel.w - 84, 686, 56, 120, 'Remove'],
      tabs: [470, 12, 600, 56, 'Shared tabs'], page: [0, 148, px, 852, ''], copy: [px + 40, 770, 120, 50, 'Copy'], renew: [612, 548, 120, 48, 'This button'],
    };
    return { html, width: W, height: H, spots };
  }

  // ---- What is fine to share with an AI helper, and what to keep private ----
  function share(lib) {
    const column = (cls, icon, title, items) => `<div class="sh ${cls}"><h4>${sym(lib, icon)}${title}</h4>${items.map((item) => `<p>${item}</p>`).join('')}</div>`;
    const html = `<div class="art web sharing" data-state="">
      ${column('ok', 'check', 'Fine to share', ['A public web page', 'A recipe or an article', 'A general question'])}
      ${column('no', 'lock', 'Keep private', ['Passwords', 'Banking details', 'Health or ID numbers', 'Private messages'])}
    </div>`;
    const spots = { ok: [70, 90, 700, 820, ''], no: [830, 90, 700, 820, ''], passwords: [870, 262, 620, 96, ''], banking: [870, 374, 620, 96, ''] };
    return { html, width: W, height: H, spots };
  }

  Object.assign(window.ART = window.ART || {}, { gmail, gmailsettings, gemini, share });
})();
