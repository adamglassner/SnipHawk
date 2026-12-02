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

  function render() {
    const q = $('#q').value.trim().toLowerCase();
    items = data.snippets
      .filter((s) => !q || s.name.toLowerCase().includes(q) || s.body.toLowerCase().includes(q))
      .sort((a, b) => {
        const pa = q && a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const pb = q && b.name.toLowerCase().startsWith(q) ? 0 : 1;
        return pa - pb || a.name.localeCompare(b.name);
      });
    sel = Math.min(sel, Math.max(0, items.length - 1));
    $('#list').innerHTML = items.length ? items.map((s, i) => `
      <div class="item ${i === sel ? 'on' : ''}" data-i="${i}" title="Click to insert into the page">
        <div class="txt"><div class="abbr">${esc(s.name)}${core.isActive(s) ? '' : ' <span class="off">off now</span>'}</div><div class="prev">${esc(core.humanize(s.body, core.makeLookup(data.snippets, data.settings.caseSensitive)).slice(0, 80))}</div></div>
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
