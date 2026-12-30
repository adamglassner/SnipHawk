/* SnipHawk toolbar popup. © Bytehawk Studio */
(async function () {
  'use strict';
  const { core, store, ui, rich } = globalThis.SH;
  const { icon, esc, toast } = ui;
  const $ = (s) => document.querySelector(s);

  document.querySelectorAll('[data-icon]').forEach((el) => { el.outerHTML = icon(el.dataset.icon); });

  // The same page is the toolbar popup and the side panel (?panel): the panel stays open, follows the tab
  // you're on, and you can drag snippets from it into the page.
  const PANEL = new URLSearchParams(location.search).has('panel');
  if (PANEL) document.body.classList.add('panel');
  let data = await store.load();
  ui.applyTheme(data.settings.theme);
  let tab = null;
  let host = '';
  async function loadTab() {
    [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    host = '';
    try {
      const u = new URL(tab.url);
      if (/^https?:$/.test(u.protocol)) host = u.hostname;
    } catch (e) { /* chrome:// pages */ }
  }
  await loadTab();
  if (PANEL) {
    chrome.tabs.onActivated.addListener(() => loadTab().then(renderSite));
    chrome.tabs.onUpdated.addListener((id, info) => { if (tab && id === tab.id && info.url) loadTab().then(renderSite); });
    chrome.storage.onChanged.addListener(async () => { data = await store.load(); render(); });
  }
  const done = () => { if (!PANEL) window.close(); };
  const panelBtn = $('#panel');
  if (PANEL || !(chrome.sidePanel || (globalThis.browser && browser.sidebarAction))) panelBtn.remove();
  else panelBtn.addEventListener('click', async () => {
    try {
      if (chrome.sidePanel) await chrome.sidePanel.open({ windowId: tab.windowId });
      else await browser.sidebarAction.open();
      window.close();
    } catch (e) { toast('Couldn\'t open the side panel here', 'error'); }
  });
  const hidden = (x) => (x.private && data.settings.pinHash) || data.settings.privacyMode;

  let sel = 0;
  let items = [];

  // Snippet of the day: one to remember, changes daily.
  const pool = data.snippets.filter((x) => !x.private && core.isActive(x) && x.body.trim());
  const tip = pool.length ? pool[Math.floor(Date.now() / 864e5) % pool.length] : null;
  if (tip && !data.settings.privacyMode) $('#tod').innerHTML = `<b>Today's tip</b><code>${esc(tip.name)}</code> ${esc(core.humanize(tip.body).slice(0, 60))}`;

  async function renderPause() {
    const until = (await chrome.storage.local.get('sh_paused_until')).sh_paused_until || 0;
    const paused = until > Date.now();
    $('#pause').classList.toggle('on', paused);
    $('#pause').title = paused ? 'Paused until ' + core.formatDate(new Date(until), 'h:mm A') + '. Click to turn back on.' : 'Pause SnipHawk for an hour';
    let note = document.querySelector('.paused-note');
    if (!note) { note = document.createElement('div'); note.className = 'paused-note'; $('.search').after(note); }
    note.hidden = !paused;
    note.textContent = paused ? 'SnipHawk is paused until ' + core.formatDate(new Date(until), 'h:mm A') + '.' : '';
  }
  renderPause();

  // Running call timer and upcoming reminders
  async function renderExtras() {
    const box = $('#extras');
    const area = chrome.storage.session || chrome.storage.local;
    const start = (await area.get('sh_timer')).sh_timer || 0;
    const list = await new Promise((r) => chrome.runtime.sendMessage({ type: 'reminders' }, (res) => { void chrome.runtime.lastError; r((res && res.list) || []); }));
    const rows = [];
    if (start) {
      const mins = Math.max(0, Math.round((Date.now() - start) / 60000));
      rows.push(`<div class="xrow timer"><span class="grow"><b>Call timer</b> · ${mins} min</span><button data-stop title="Stop the timer">■</button></div>`);
    }
    for (const r of list.slice(0, 4)) {
      const when = core.formatDate(new Date(r.at), new Date(r.at).toDateString() === new Date().toDateString() ? 'h:mm A' : 'ddd MMM D, h:mm A');
      rows.push(`<div class="xrow"><span class="grow"><b>${esc(r.number || 'Reminder')}</b> ${esc(r.note || '')}</span><span class="when">${esc(when)}</span><button data-rm="${esc(r.id)}" title="Remove">×</button></div>`);
    }
    box.innerHTML = rows.join('');
    box.hidden = !rows.length;
    box.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'removeReminder', id: b.dataset.rm }, () => { void chrome.runtime.lastError; renderExtras(); })));
    const stop = box.querySelector('[data-stop]');
    if (stop) stop.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'timer', what: 'stop' }, () => { void chrome.runtime.lastError; renderExtras(); }));
  }
  renderExtras();
  $('#pause').addEventListener('click', async () => {
    const until = (await chrome.storage.local.get('sh_paused_until')).sh_paused_until || 0;
    chrome.runtime.sendMessage({ type: 'pause', minutes: until > Date.now() ? 0 : 60 }, () => { void chrome.runtime.lastError; renderPause(); });
  });
  $('#saveform').addEventListener('click', () => {
    if (!host) { toast('Not available on this page', 'error'); return; }
    chrome.tabs.sendMessage(tab.id, { type: 'captureForm' }, (r) => {
      void chrome.runtime.lastError;
      if (r && r.ok) done(); else toast('Nothing filled in on this page\'s form yet', 'error');
    });
  });

  function render() {
    const q = $('#q').value.trim().toLowerCase();
    const hide = hidden;
    items = data.snippets
      .filter((s) => !q || s.name.toLowerCase().includes(q) || (!hide(s) && s.body.toLowerCase().includes(q)) || (s.tags || []).some((t) => t.includes(q)))
      .sort((a, b) => {
        const pa = q && a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const pb = q && b.name.toLowerCase().startsWith(q) ? 0 : 1;
        return pa - pb || (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || a.name.localeCompare(b.name);
      });
    $('#tod').hidden = !!q || !tip;
    sel = Math.min(sel, Math.max(0, items.length - 1));
    $('#list').innerHTML = items.length ? items.map((s, i) => `
      <div class="item ${i === sel ? 'on' : ''}" data-i="${i}" title="${PANEL ? 'Click to insert into the page, or drag it into a box' : 'Click to insert into the page'}"${PANEL ? ' draggable="true"' : ''}>
        <div class="txt"><div class="abbr">${s.color ? `<span class="cdot" style="background:${esc(s.color)}"></span>` : ''}${esc(s.name)}${s.favorite ? '<span class="fav">★</span>' : ''}${core.isActive(s) ? '' : ' <span class="off">off now</span>'}</div><div class="prev">${hide(s) ? '••••••' : esc(core.humanize(s.body, core.makeLookup(data.snippets, data.settings.caseSensitive)).slice(0, 80))}</div></div>
        <div class="acts">
          <button class="btn sm icon" data-act="copy" title="Copy">${icon('copy')}</button>
          <button class="btn sm icon" data-act="edit" title="Edit">${icon('edit')}</button>
        </div>
      </div>`).join('') :
      `<div class="empty"><b>${q ? 'No matches' : 'No snippets yet'}</b>${q ? 'Try another word.' : 'Click + to add one.'}</div>`;
    renderSite();
  }

  function renderSite() {
    const site = $('.site');
    const blocked = host && core.isBlocked(data.settings.blocklist, tab.url);
    if (!data.settings.enabled) {
      $('#site-name').textContent = 'SnipHawk is off';
      $('#site-sub').textContent = 'Turn it on again in SnipHawk\'s settings';
      $('#site-on').checked = false;
      site.classList.add('disabled');
    } else if (!host) {
      $('#site-name').textContent = 'Not available on this page';
      $('#site-sub').textContent = 'Browser pages don\'t allow extensions';
      $('#site-on').checked = false;
      site.classList.add('disabled');
    } else {
      $('#site-name').textContent = host;
      $('#site-sub').textContent = blocked ? 'SnipHawk is off on this site' : `On · press ${data.settings.hotkey} after an abbreviation`;
      $('#site-on').checked = !blocked;
      site.classList.remove('disabled');
    }
  }

  async function expand(s) {
    return core.expandBody(s.body, {
      getSnippet: core.makeLookup(data.snippets, data.settings.caseSensitive),
      getClipboard: () => navigator.clipboard.readText().catch(() => ''),
      url: tab.url,
      title: tab.title,
    });
  }

  async function copy(s) {
    const out = await expand(s);
    out.text = out.text.split(core.TAB_MARK).join('\t');
    if (s.html && window.ClipboardItem) {
      const h = await core.expandBody(s.html, {
        getSnippet: core.makeLookup(data.snippets, data.settings.caseSensitive),
        getClipboard: () => navigator.clipboard.readText().catch(() => ''),
        url: tab.url, title: tab.title, html: true,
      });
      const html = rich.sanitize(h.text).split(core.CARET_MARK).join('');
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([out.text], { type: 'text/plain' }),
      })]);
      toast('Copied “' + s.name + '” with formatting');
      return;
    }
    await navigator.clipboard.writeText(out.text);
    toast('Copied “' + s.name + '”');
  }

  async function insert(s) {
    if (PANEL) await loadTab();
    if (!host) { copy(s); return; }
    chrome.tabs.sendMessage(tab.id, { type: 'insertSnippet', id: s.id }, (res) => {
      if (chrome.runtime.lastError || !res || !res.ok) {
        // No text box focused on the page: copy instead.
        copy(s).then(() => toast('No text box selected on the page, so it was copied'));
        return;
      }
      if (PANEL) toast('Inserted “' + s.name + '”');
      done();
    });
  }

  /** Puts plain text where the cursor is on the page (scratchpad, pinned clips, recent). Copies it when it can't. */
  async function insertText(text) {
    if (PANEL) await loadTab();
    const fallback = () => navigator.clipboard.writeText(text).then(() => toast('No text box selected on the page, so it was copied'));
    if (!host) { fallback(); return; }
    chrome.tabs.sendMessage(tab.id, { type: 'insertText', text }, (res) => {
      if (chrome.runtime.lastError || !res || !res.ok) { fallback(); return; }
      if (PANEL) toast('Inserted'); else done();
    });
  }

  // Dragging a snippet from the side panel: its text, worked out ahead of time (drag events can't wait).
  const dragCache = new Map();
  $('#list').addEventListener('mouseover', (e) => {
    const row = PANEL && e.target.closest('.item');
    if (!row) return;
    const s = items[+row.dataset.i];
    if (!s || dragCache.has(s.id) || hidden(s)) return;
    dragCache.set(s.id, null);
    expand(s).then((out) => dragCache.set(s.id, out.text.split(core.TAB_MARK).join('\t').split(core.CARET_MARK).join('')));
  });
  $('#list').addEventListener('dragstart', (e) => {
    const row = e.target.closest('.item');
    const s = row && items[+row.dataset.i];
    if (!s) return;
    const text = dragCache.get(s.id) || s.body;
    e.dataTransfer.setData('text/plain', text);
    if (s.html) e.dataTransfer.setData('text/html', rich.sanitize(s.html));
    e.dataTransfer.effectAllowed = 'copy';
  });

  /* tabs: Snippets, Pinned clips, Scratchpad, Recent expansions */
  const fmtWhen = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'now' : m < 60 ? m + ' min' : m < 1440 ? Math.round(m / 60) + ' h' : core.formatDate(new Date(t), 'MMM D'); };
  async function showTab(name) {
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
    $('#list').hidden = name !== 'snippets';
    $('.search').hidden = name !== 'snippets';
    ['pins', 'scratch', 'recent', 'tickets'].forEach((n) => { $('#pane-' + n).hidden = n !== name; });
    if (name !== 'snippets') { $('#tod').hidden = true; $('#extras').hidden = true; } else { render(); renderExtras(); }
    if (name === 'pins') renderPins();
    if (name === 'recent') renderRecent();
    if (name === 'tickets') renderTickets();
    if (name === 'scratch') { $('#scratch').value = (await chrome.storage.local.get('sh_scratch')).sh_scratch || ''; $('#scratch').focus(); }
    try { localStorage.setItem('sh_popup_tab', name); } catch (e) { /* fine */ }
  }
  document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

  async function renderPins() {
    const pins = (await chrome.storage.local.get('sh_pins')).sh_pins || [];
    const priv = data.settings.privacyMode;
    $('#pins').innerHTML = pins.length ? pins.map((p, i) => `<div class="clip" data-pin="${i}" title="Click to insert into the page"><span class="t">${priv ? '••••••' : esc(p.text.replace(/\s+/g, ' ').slice(0, 120))}</span>
      <button class="btn sm icon" data-pc="${i}" title="Copy">${icon('copy')}</button><button class="btn sm icon" data-unpin="${i}" title="Unpin">${icon('x')}</button></div>`).join('')
      : '<div class="empty"><b>Nothing pinned yet</b>Copy something you paste a lot, then click “Pin what I copied”. Or right-click selected text → SnipHawk: pin this. Pinned clips are also in the picker under #.</div>';
  }
  $('#pin-clip').addEventListener('click', async () => {
    const text = await new Promise((r) => chrome.runtime.sendMessage({ type: 'clipboard' }, (res) => { void chrome.runtime.lastError; r((res && res.text) || ''); }));
    if (!text.trim()) { toast('Nothing on the clipboard to pin', 'error'); return; }
    chrome.runtime.sendMessage({ type: 'pinClip', text }, () => { void chrome.runtime.lastError; toast('Pinned'); renderPins(); });
  });
  $('#pins').addEventListener('click', async (e) => {
    const pins = (await chrome.storage.local.get('sh_pins')).sh_pins || [];
    const c = e.target.closest('[data-pc]');
    const u = e.target.closest('[data-unpin]');
    const row = e.target.closest('[data-pin]');
    if (u) { pins.splice(+u.dataset.unpin, 1); await chrome.storage.local.set({ sh_pins: pins }); renderPins(); return; }
    if (c) { await navigator.clipboard.writeText(pins[+c.dataset.pc].text); toast('Copied'); return; }
    if (row) insertText(pins[+row.dataset.pin].text);
  });

  let scratchTimer = null;
  $('#scratch').addEventListener('input', () => { clearTimeout(scratchTimer); scratchTimer = setTimeout(() => chrome.storage.local.set({ sh_scratch: $('#scratch').value }), 250); });
  $('#scratch-insert').addEventListener('click', () => { const ta = $('#scratch'); const t = ta.selectionStart !== ta.selectionEnd ? ta.value.slice(ta.selectionStart, ta.selectionEnd) : ta.value; if (t.trim()) insertText(t); });
  $('#scratch-copy').addEventListener('click', async () => { await navigator.clipboard.writeText($('#scratch').value); toast('Copied'); });
  $('#scratch-clear').addEventListener('click', async () => { $('#scratch').value = ''; await chrome.storage.local.set({ sh_scratch: '' }); });

  async function renderRecent() {
    const list = (await chrome.storage.local.get('sh_expansions')).sh_expansions || [];
    const priv = data.settings.privacyMode;
    $('#recent').innerHTML = list.length ? list.map((x, i) => `<div class="clip" data-rx="${i}" title="Click to put it in again"><span class="t"><b>${esc(x.name)}</b>${priv ? '' : esc((x.text || '').replace(/\s+/g, ' ').slice(0, 100))}</span><small>${esc(x.site || '')} · ${fmtWhen(x.time)}</small></div>`).join('')
      : `<div class="empty"><b>No expansions yet</b>${data.settings.expansionLog === false ? 'Turned off in Settings → Typing helpers.' : 'Your last 20 show up here.'}</div>`;
  }
  $('#recent').addEventListener('click', async (e) => {
    const row = e.target.closest('[data-rx]');
    if (!row) return;
    const list = (await chrome.storage.local.get('sh_expansions')).sh_expansions || [];
    const x = list[+row.dataset.rx];
    const sn = data.snippets.find((y) => y.id === x.id);
    // The same text again; a snippet with fill-in boxes asks again instead.
    if (sn && (!x.text || /\[\[\s*%(input|text|choice|check|date|paragraph)/i.test(sn.body))) insert(sn);
    else if (x.text) insertText(x.text);
  });

  // Recent ServiceNow tickets (the ones you opened; ✎ = you typed in it)
  async function renderTickets() {
    const list = (await chrome.storage.local.get('sh_recent_tickets')).sh_recent_tickets || [];
    const notes = (await chrome.storage.local.get('sh_ticket_notes')).sh_ticket_notes || {};
    const priv = data.settings.privacyMode;
    $('#tickets').innerHTML = list.length ? list.slice(0, 40).map((t, i) => `<div class="clip" data-tk="${i}" title="Open the ticket"><span class="t"><b>${esc(t.number)}</b>${priv ? '' : esc([t.short, t.who].filter(Boolean).join(' · '))}</span><small>${notes[t.number] ? '📝 ' : ''}${t.workedAt && new Date(t.workedAt).toDateString() === new Date().toDateString() ? '✎ ' : ''}${esc(t.state || '')} · ${fmtWhen(t.seenAt)}</small></div>`).join('')
      : `<div class="empty"><b>No tickets yet</b>${data.settings.snRecent === false ? 'Turned off in Settings → ServiceNow.' : 'ServiceNow tickets you open show up here.'}</div>`;
    $('#tickets').onclick = (e) => {
      const row = e.target.closest('[data-tk]');
      if (row && list[+row.dataset.tk].url) { chrome.tabs.create({ url: list[+row.dataset.tk].url }); done(); }
    };
  }
  $('#eod').addEventListener('click', async () => {
    const day = new Date().toDateString();
    const list = ((await chrome.storage.local.get('sh_recent_tickets')).sh_recent_tickets || []).filter((t) => t.workedAt && new Date(t.workedAt).toDateString() === day);
    if (!list.length) { toast('No tickets worked on today yet', 'error'); return; }
    await navigator.clipboard.writeText(`Tickets I worked on today (${core.formatDate(new Date(), 'ddd, MMM D')}):\n` + list.map((t) => `• ${t.number}${t.short ? ' · ' + t.short : ''}${t.state ? ' · ' + t.state : ''}`).join('\n'));
    toast(`Copied ${list.length} ticket${list.length === 1 ? '' : 's'}`);
  });

  // Screen-share mode
  function renderPrivacy() {
    $('#privacy').classList.toggle('on', !!data.settings.privacyMode);
    $('#privacy').title = data.settings.privacyMode ? 'Screen-share mode is on: snippet text and My info are hidden. Click to turn it off.' : 'Screen-share mode: hide snippet text and My info';
    let note = document.querySelector('.privacy-note');
    if (!note) { note = document.createElement('div'); note.className = 'privacy-note'; $('#tabs').before(note); }
    note.hidden = !data.settings.privacyMode;
    note.textContent = 'Screen-share mode: snippet text and My info are hidden.';
  }
  renderPrivacy();
  $('#privacy').addEventListener('click', async () => {
    data = await store.load();
    data.settings.privacyMode = !data.settings.privacyMode;
    data = await store.save(data);
    renderPrivacy();
    render();
    toast(data.settings.privacyMode ? 'Screen-share mode on' : 'Screen-share mode off');
  });

  $('#q').addEventListener('input', () => { sel = 0; render(); });
  $('#q').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); render(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); render(); e.preventDefault(); }
    if (e.key === 'Enter' && items[sel]) { e.preventDefault(); e.ctrlKey ? copy(items[sel]) : insert(items[sel]); }
  });
  $('#list').addEventListener('click', (e) => {
    const row = e.target.closest('.item');
    if (!row) return;
    const s = items[+row.dataset.i];
    const act = e.target.closest('[data-act]');
    if (act && act.dataset.act === 'copy') return copy(s);
    if (act && act.dataset.act === 'edit') {
      chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
      return;
    }
    insert(s);
  });
  $('#opts').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('#new').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('options.html#new') }));
  $('#site-on').addEventListener('change', async (e) => {
    data = await store.load();
    const list = data.settings.blocklist;
    if (e.target.checked) {
      data.settings.blocklist = list.filter((b) => !core.isBlocked([b], tab.url));
    } else if (!list.includes(host)) {
      list.push(host);
    }
    data = await store.save(data);
    renderSite();
    toast(e.target.checked ? 'On for ' + host + '. Reload the page if needed.' : 'Off on ' + host);
  });

  render();
  let startTab = 'snippets';
  try { startTab = localStorage.getItem('sh_popup_tab') || 'snippets'; } catch (e) { /* fine */ }
  if (startTab !== 'snippets') showTab(startTab);
})();
