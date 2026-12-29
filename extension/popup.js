/* SnipHawk toolbar popup. © Bytehawk Studio */
(async function () {
  'use strict';
  const { core, store, ui, rich } = globalThis.SH;
  const { icon, esc, toast } = ui;
  const $ = (s) => document.querySelector(s);

  document.querySelectorAll('[data-icon]').forEach((el) => { el.outerHTML = icon(el.dataset.icon); });

  let data = await store.load();
  ui.applyTheme(data.settings.theme);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let host = '';
  try {
    const u = new URL(tab.url);
    if (/^https?:$/.test(u.protocol)) host = u.hostname;
  } catch (e) { /* chrome:// pages */ }

  let sel = 0;
  let items = [];

  // Snippet of the day: one to remember, changes daily.
  const pool = data.snippets.filter((x) => !x.private && core.isActive(x) && x.body.trim());
  const tip = pool.length ? pool[Math.floor(Date.now() / 864e5) % pool.length] : null;
  if (tip) $('#tod').innerHTML = `<b>Today's tip</b><code>${esc(tip.name)}</code> ${esc(core.humanize(tip.body).slice(0, 60))}`;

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
      if (r && r.ok) window.close(); else toast('Nothing filled in on this page\'s form yet', 'error');
    });
  });

  function render() {
    const q = $('#q').value.trim().toLowerCase();
    const hide = (x) => x.private && data.settings.pinHash;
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
      <div class="item ${i === sel ? 'on' : ''}" data-i="${i}" title="Click to insert into the page">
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
    if (!host) { copy(s); return; }
    chrome.tabs.sendMessage(tab.id, { type: 'insertSnippet', id: s.id }, (res) => {
      if (chrome.runtime.lastError || !res || !res.ok) {
        // No text box focused on the page: copy instead.
        copy(s).then(() => toast('No text box selected on the page, so it was copied'));
        return;
      }
      window.close();
    });
  }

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
})();
