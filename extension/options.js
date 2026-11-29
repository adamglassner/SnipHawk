/* SnipHawk options page. © Bytehawk Studio */
(function () {
  'use strict';
  const { core, store, ui } = globalThis.SH;
  const { icon, esc, dialog, toast } = ui;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  let data = null;
  let mode = 'local';
  let folderFilter = 'all';    // 'all' | 'none' | folder id
  let selectedId = null;
  let query = '';
  let dirty = false;
  let saveTimer = null;
  let lastOwnSave = 0;

  /* ---------------------------------------------------------------- boot */

  async function boot() {
    $$('[data-icon]').forEach((el) => { el.outerHTML = icon(el.dataset.icon); });
    $('#about-ver').textContent = 'Version ' + chrome.runtime.getManifest().version;
    data = await store.load();
    mode = await store.getMode();
    ui.applyTheme(data.settings.theme);
    bindNav();
    bindSnippets();
    bindSettings();
    bindBlocklist();
    bindBackup();
    renderHelp();
    renderAll();

    const hash = location.hash.replace('#', '');
    if (hash === 'new') {
      const pending = (await chrome.storage.local.get('sh_pending_new')).sh_pending_new;
      await chrome.storage.local.remove('sh_pending_new');
      newSnippet(pending && Date.now() - pending.time < 60000 ? pending.body : '');
      history.replaceState(null, '', location.pathname);
    } else if (['settings', 'blocklist', 'backup', 'help', 'about'].includes(hash)) {
      showView(hash);
    } else if (data.snippets.length) {
      selectedId = data.snippets[0].id;
      renderList();
      renderEditor();
    }

    store.onChange(async () => {
      if (Date.now() - lastOwnSave < 1500 || dirty) return;
      data = await store.load();
      mode = await store.getMode();
      ui.applyTheme(data.settings.theme);
      renderAll();
    });
  }

  function renderAll() {
    renderSide();
    renderFolders();
    renderList();
    renderEditor();
    renderSettings();
    renderBlocklist();
    renderRevisions();
  }

  /* -------------------------------------------------------------- saving */

  function scheduleSave() {
    dirty = true;
    setStatus('saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 600);
  }

  async function flush(revision) {
    clearTimeout(saveTimer);
    try {
      lastOwnSave = Date.now();
      data = await store.save(data, revision ? { revision } : {});
      lastOwnSave = Date.now();
      dirty = false;
      setStatus('saved');
      renderSide();
    } catch (e) {
      dirty = false;
      setStatus('error', e && e.message);
      const msg = /QUOTA/i.test(String(e)) ?
        'Browser sync is full. Switch Storage to "On this computer" in Settings, or remove some snippets.' :
        'Couldn\'t save: ' + (e && e.message || e);
      toast(msg, 'error');
    }
  }

  function setStatus(kind, msg) {
    const el = $('#ed-status');
    if (!el) return;
    el.className = 'status' + (kind === 'error' ? ' err' : '');
    el.innerHTML = kind === 'saving' ? 'Saving…' :
      kind === 'error' ? icon('alert') + esc(msg || 'Not saved') :
      icon('check') + 'Saved';
  }

  /* ----------------------------------------------------------------- nav */

  function bindNav() {
    $$('#nav button').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
    $('#power').addEventListener('change', (e) => {
      data.settings.enabled = e.target.checked;
      flush();
      renderSide();
      toast(e.target.checked ? 'SnipHawk is on' : 'SnipHawk is off everywhere');
    });
  }

  function showView(v) {
    $$('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
    $$('.view').forEach((s) => s.classList.toggle('on', s.id === 'view-' + v));
    if (v === 'backup') renderRevisions();
    if (v === 'settings') renderSettings();
  }

  function renderSide() {
    $('#nav-count').textContent = data.snippets.length;
    $('#power').checked = data.settings.enabled;
    $('.power').classList.toggle('off', !data.settings.enabled);
    $('#power-label').textContent = data.settings.enabled ? 'SnipHawk is on' : 'SnipHawk is off';
    $$('#hk-side, .hk').forEach((k) => { k.textContent = data.settings.hotkey; });
    $('#storage-pill').innerHTML = mode === 'sync' ?
      icon('cloud') + '<span>Synced with your browser</span>' : icon('laptop') + '<span>Stored on this computer</span>';
  }

  /* ------------------------------------------------------------- folders */

  function folderName(id) {
    const f = data.folders.find((x) => x.id === id);
    return f ? f.name : '';
  }

  function renderFolders() {
    const count = (fn) => data.snippets.filter(fn).length;
    const rows = [
      `<div class="folder ${folderFilter === 'all' ? 'on' : ''}" data-f="all">${icon('all')}<span class="name">All snippets</span><span class="n">${data.snippets.length}</span></div>`,
      `<div class="folder ${folderFilter === 'none' ? 'on' : ''}" data-f="none">${icon('snippets')}<span class="name">Not in a folder</span><span class="n">${count((s) => !s.folderId)}</span></div>`,
      `<div class="label">Folders</div>`,
    ];
    for (const f of data.folders) {
      rows.push(`<div class="folder ${folderFilter === f.id ? 'on' : ''}" data-f="${esc(f.id)}">${icon('folder')}
        <span class="name">${esc(f.name)}</span><span class="n">${count((s) => s.folderId === f.id)}</span>
        <span class="acts"><button data-act="rename" title="Rename">${icon('edit')}</button><button data-act="delete" title="Delete folder">${icon('trash')}</button></span></div>`);
    }
    if (!data.folders.length) rows.push('<div class="hint" style="padding:4px 10px">No folders yet.</div>');
    $('#folders').innerHTML = rows.join('');
  }

  async function renameFolder(id) {
    const f = data.folders.find((x) => x.id === id);
    const name = await dialog({
      title: 'Rename folder', icon: 'folder', okText: 'Rename',
      input: { label: 'Folder name', value: f.name, validate: (v) => !v ? 'Give the folder a name.' : null },
    });
    if (!name) return;
    f.name = name;
    await flush();
    renderFolders(); renderList(); renderEditor();
  }

  async function deleteFolder(id) {
    const f = data.folders.find((x) => x.id === id);
    const inside = data.snippets.filter((s) => s.folderId === id);
    const choice = await dialog({
      title: `Delete “${f.name}”?`, danger: true,
      message: inside.length ? `It has ${inside.length} snippet${inside.length > 1 ? 's' : ''}. You can keep them (they move out of the folder) or delete them too.` : 'The folder is empty.',
      buttons: inside.length ? [
        { text: 'Cancel', value: null },
        { text: 'Delete folder and snippets', value: 'all', danger: false },
        { text: 'Delete folder, keep snippets', value: 'keep', primary: true },
      ] : [{ text: 'Cancel', value: null }, { text: 'Delete', value: 'keep', danger: true }],
    });
    if (!choice) return;
    if (choice === 'all') data.snippets = data.snippets.filter((s) => s.folderId !== id);
    else inside.forEach((s) => { s.folderId = null; });
    data.folders = data.folders.filter((x) => x.id !== id);
    if (folderFilter === id) folderFilter = 'all';
    if (!data.snippets.some((s) => s.id === selectedId)) selectedId = null;
    await flush('Before deleting folder ' + f.name);
    renderFolders(); renderList(); renderEditor();
    toast('Folder deleted');
  }

  /* ------------------------------------------------------------ snippets */

  function bindSnippets() {
    $('#new-snippet').addEventListener('click', () => newSnippet(''));
    $('#new-folder').addEventListener('click', async () => {
      const name = await dialog({
        title: 'New folder', icon: 'folderPlus', okText: 'Create',
        input: { label: 'Folder name', placeholder: 'e.g. Work replies', validate: (v) => !v ? 'Give the folder a name.' : null },
      });
      if (!name) return;
      const f = { id: 'f_' + store.uid(), name };
      data.folders.push(f);
      folderFilter = f.id;
      await flush();
      renderFolders(); renderList();
    });
    $('#folders').addEventListener('click', (e) => {
      const row = e.target.closest('.folder');
      if (!row) return;
      const act = e.target.closest('[data-act]');
      if (act) {
        e.stopPropagation();
        if (act.dataset.act === 'rename') renameFolder(row.dataset.f);
        else deleteFolder(row.dataset.f);
        return;
      }
      folderFilter = row.dataset.f;
      renderFolders();
      renderList();
    });
    // Drag snippets onto folders.
    $('#folders').addEventListener('dragover', (e) => {
      const row = e.target.closest('.folder');
      if (!row || row.dataset.f === 'all') return;
      e.preventDefault();
      $$('.folder.drop').forEach((r) => r.classList.remove('drop'));
      row.classList.add('drop');
    });
    $('#folders').addEventListener('dragleave', (e) => {
      const row = e.target.closest('.folder');
      if (row) row.classList.remove('drop');
    });
    $('#folders').addEventListener('drop', async (e) => {
      const row = e.target.closest('.folder');
      $$('.folder.drop').forEach((r) => r.classList.remove('drop'));
      if (!row) return;
      e.preventDefault();
      const s = data.snippets.find((x) => x.id === e.dataTransfer.getData('text/sniphawk-id'));
      if (!s) return;
      s.folderId = row.dataset.f === 'none' ? null : row.dataset.f;
      await flush();
      renderFolders(); renderList(); renderEditor();
      toast(`Moved “${s.name}”`);
    });

    $('#search').addEventListener('input', (e) => { query = e.target.value.trim().toLowerCase(); renderList(); });
    $('#list').addEventListener('click', (e) => {
      const item = e.target.closest('.item');
      if (!item) return;
      selectedId = item.dataset.id;
      renderList();
      renderEditor();
    });
    $('#list').addEventListener('dragstart', (e) => {
      const item = e.target.closest('.item');
      if (item) e.dataTransfer.setData('text/sniphawk-id', item.dataset.id);
    });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); flush(); }
    });
  }

  function visibleSnippets() {
    return data.snippets
      .filter((s) => folderFilter === 'all' || (folderFilter === 'none' ? !s.folderId : s.folderId === folderFilter))
      .filter((s) => !query || s.name.toLowerCase().includes(query) || s.body.toLowerCase().includes(query))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  function renderList() {
    const items = visibleSnippets();
    if (!items.length) {
      $('#list').innerHTML = `<div class="empty">${icon('snippets')}<b>${query ? 'No matches' : 'No snippets here'}</b>${query ? 'Try another word.' : 'Click <i>New snippet</i> to add one.'}</div>`;
      return;
    }
    $('#list').innerHTML = items.map((s) => `
      <div class="item ${s.id === selectedId ? 'on' : ''}" data-id="${esc(s.id)}" draggable="true">
        <div class="abbr">${esc(s.name || '(no abbreviation)')}</div>
        <div class="prev">${esc(s.body.replace(/\s+/g, ' ').slice(0, 90)) || '<i>Empty</i>'}</div>
        ${folderFilter === 'all' && s.folderId ? `<div class="meta">${icon('folder')}${esc(folderName(s.folderId))}</div>` : ''}
      </div>`).join('');
  }

  async function newSnippet(body) {
    let n = 1;
    while (data.snippets.some((s) => s.name === 'new' + (n > 1 ? n : ''))) n++;
    const s = {
      id: store.uid(),
      name: 'new' + (n > 1 ? n : ''),
      body: body || '',
      folderId: ['all', 'none'].includes(folderFilter) ? null : folderFilter,
      updated: Date.now(),
    };
    data.snippets.push(s);
    selectedId = s.id;
    query = '';
    $('#search').value = '';
    showView('snippets');
    await flush();
    renderFolders(); renderList(); renderEditor();
    const name = $('#ed-name');
    name.focus();
    name.select();
  }

  /* -------------------------------------------------------------- editor */

  const TOOLS = [
    { icon: 'braces', label: 'Placeholder', insert: '%name%', select: [1, 5], tip: 'A blank to fill in. Tab jumps to the next one.' },
    { icon: 'cursor', label: 'Cursor', insert: '[[%c]]', tip: 'Where the cursor lands after expanding' },
    { icon: 'clipboard', label: 'Clipboard', insert: '[[%p]]', tip: 'What you last copied' },
    { icon: 'calendar', label: 'Date', insert: '[[%d(MMMM D, YYYY)]]', tip: 'Today\'s date (see Help for formats)' },
    { icon: 'clock', label: 'Time', insert: '[[%d(h:mm A)]]', tip: 'The current time' },
    { icon: 'calendar', label: 'Date + 7 days', insert: '[[%d(MMMM D|+7d)]]', tip: 'A date relative to today' },
    { icon: 'link', label: 'Page URL', insert: '[[%u]]', tip: 'The address of the page you\'re on' },
    { icon: 'snippets', label: 'Embed snippet', insert: null, tip: 'Insert another snippet inside this one' },
    { icon: 'calc', label: 'Math', insert: '[[2*21=]]', tip: 'Calculated when the snippet expands' },
  ];

  function renderEditor() {
    const s = data.snippets.find((x) => x.id === selectedId);
    const ed = $('#editor');
    if (!s) {
      ed.innerHTML = `<div class="empty" style="margin-top:60px">${icon('edit')}<b>Pick a snippet to edit</b>or create a new one.</div>`;
      return;
    }
    ed.innerHTML = `
      <div class="ed-top">
        <label class="field"><span>Abbreviation</span>
          <input class="input ed-name" id="ed-name" value="${esc(s.name)}" spellcheck="false" autocomplete="off">
          <div class="hint" id="ed-name-hint">Type this, then press <kbd>${esc(data.settings.hotkey)}</kbd>.</div>
        </label>
        <label class="field"><span>Folder</span>
          <select class="input" id="ed-folder">
            <option value="">Not in a folder</option>
            ${data.folders.map((f) => `<option value="${esc(f.id)}" ${f.id === s.folderId ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}
          </select>
        </label>
      </div>
      <label class="field"><span>Text</span></label>
      <div class="toolbar">${TOOLS.map((t, i) => `<button class="chip" data-tool="${i}" title="${esc(t.tip)}">${icon(t.icon)}${esc(t.label)}</button>`).join('')}</div>
      <textarea class="input" id="ed-body" spellcheck="true" placeholder="What the abbreviation turns into…">${esc(s.body)}</textarea>
      <label class="field" style="margin-top:16px"><span>Preview</span></label>
      <div class="preview-box" id="ed-preview"></div>
      <div class="ed-foot">
        <div class="status" id="ed-status">${icon('check')}Saved</div>
        <button class="btn sm" id="ed-copy">${icon('copy')}Copy text</button>
        <button class="btn sm" id="ed-dup">${icon('layers')}Duplicate</button>
        <button class="btn sm danger" id="ed-del">${icon('trash')}Delete</button>
      </div>`;

    const nameEl = $('#ed-name');
    const bodyEl = $('#ed-body');
    nameEl.addEventListener('input', () => {
      const v = nameEl.value.replace(/\s+/g, '');
      if (v !== nameEl.value) nameEl.value = v;
      s.name = v;
      s.updated = Date.now();
      validateName(s);
      if (s.name) scheduleSave();
      const item = $(`.item[data-id="${CSS.escape(s.id)}"] .abbr`);
      if (item) item.textContent = s.name || '(no abbreviation)';
    });
    nameEl.addEventListener('blur', () => renderList());
    $('#ed-folder').addEventListener('change', (e) => {
      s.folderId = e.target.value || null;
      flush();
      renderFolders(); renderList();
    });
    bodyEl.addEventListener('input', () => {
      s.body = bodyEl.value;
      s.updated = Date.now();
      scheduleSave();
      renderPreview(s);
      const item = $(`.item[data-id="${CSS.escape(s.id)}"] .prev`);
      if (item) item.textContent = s.body.replace(/\s+/g, ' ').slice(0, 90);
    });
    $$('.toolbar .chip').forEach((b) => b.addEventListener('click', () => useTool(TOOLS[+b.dataset.tool], bodyEl)));
    $('#ed-copy').addEventListener('click', async () => {
      const out = await core.expandBody(s.body, previewCtx(true));
      await navigator.clipboard.writeText(out.text);
      toast('Copied to the clipboard');
    });
    $('#ed-dup').addEventListener('click', async () => {
      let name = s.name + '2';
      while (data.snippets.some((x) => x.name === name)) name += '2';
      const copy = { ...s, id: store.uid(), name, updated: Date.now() };
      data.snippets.push(copy);
      selectedId = copy.id;
      await flush();
      renderFolders(); renderList(); renderEditor();
      toast('Duplicated as ' + name);
    });
    $('#ed-del').addEventListener('click', async () => {
      const ok = await dialog({
        title: `Delete “${s.name}”?`, danger: true, okText: 'Delete',
        message: 'You can get it back later from Backup & restore → Earlier versions.',
      });
      if (!ok) return;
      const list = visibleSnippets();
      const idx = list.findIndex((x) => x.id === s.id);
      data.snippets = data.snippets.filter((x) => x.id !== s.id);
      const next = list[idx + 1] || list[idx - 1];
      selectedId = next ? next.id : null;
      await flush('Before deleting ' + s.name);
      renderFolders(); renderList(); renderEditor();
      toast('Snippet deleted');
    });
    validateName(s);
    renderPreview(s);
  }

  function validateName(s) {
    const hint = $('#ed-name-hint');
    const nameEl = $('#ed-name');
    let msg = null;
    if (!s.name) msg = 'An abbreviation is needed (no spaces).';
    else {
      const cs = data.settings.caseSensitive;
      const clash = data.snippets.find((x) => x.id !== s.id && (cs ? x.name === s.name : x.name.toLowerCase() === s.name.toLowerCase()));
      if (clash) msg = `“${clash.name}” already uses this abbreviation, so only one of them will expand.`;
    }
    nameEl.classList.toggle('invalid', !!msg && !s.name);
    hint.innerHTML = msg ? `<span style="color:var(--danger)">${esc(msg)}</span>` : `Type this, then press <kbd>${esc(data.settings.hotkey)}</kbd>.`;
  }

  async function useTool(tool, ta) {
    let text = tool.insert;
    if (text === null) {
      const others = data.snippets.filter((x) => x.id !== selectedId).map((x) => x.name);
      const name = await dialog({
        title: 'Embed a snippet', icon: 'snippets', okText: 'Insert',
        message: others.length ? 'Its text is put in when this snippet expands. Available: ' + others.slice(0, 12).join(', ') + (others.length > 12 ? '…' : '') : 'You don\'t have other snippets yet.',
        input: {
          label: 'Abbreviation of the snippet to embed', value: others[0] || '',
          validate: (v) => !v ? 'Type an abbreviation.' : (!data.snippets.some((x) => x.name === v) ? 'No snippet has that abbreviation.' : null),
        },
      });
      if (!name) return;
      text = `[[=${name}]]`;
    }
    ta.focus();
    const start = ta.selectionStart;
    ta.setRangeText(text, start, ta.selectionEnd, 'end');
    if (tool.select) ta.setSelectionRange(start + tool.select[0], start + tool.select[1]);
    ta.dispatchEvent(new Event('input'));
  }

  function previewCtx(realClipboard) {
    return {
      getSnippet: core.makeLookup(data.snippets, data.settings.caseSensitive),
      getClipboard: realClipboard ? () => navigator.clipboard.readText().catch(() => '') : async () => '\u0001clipboard\u0001',
      url: 'https://example.com/page?id=42',
      title: 'Example page',
    };
  }

  let previewSeq = 0;
  async function renderPreview(s) {
    const seq = ++previewSeq;
    const out = await core.expandBody(s.body, previewCtx(false));
    if (seq !== previewSeq) return;
    let text = out.text;
    if (out.caret >= 0) text = text.slice(0, out.caret) + '\u0002' + text.slice(out.caret);
    let html = esc(text)
      .replace(/%([A-Za-z][\w-]{0,40})%/g, '<mark>%$1%</mark>')
      .replace(/\u0001clipboard\u0001/g, '<mark>(clipboard)</mark>')
      .replace('\u0002', '<mark title="Cursor">|</mark>');
    $('#ed-preview').innerHTML = html || '<span style="color:var(--text-3)">Nothing yet.</span>';
  }

  /* ------------------------------------------------------------ settings */

  function bindSettings() {
    $('#set-hotkey').addEventListener('change', (e) => { data.settings.hotkey = e.target.value; flush(); renderSide(); });
    $('#set-case').addEventListener('change', (e) => { data.settings.caseSensitive = e.target.checked; flush(); });
    $('#set-math').addEventListener('change', (e) => { data.settings.math = e.target.checked; flush(); });
    $('#set-tab').addEventListener('change', (e) => { data.settings.tabSpaces = e.target.checked; flush(); });
    $('#set-tabsize').addEventListener('change', (e) => {
      data.settings.tabSize = Math.max(1, Math.min(8, parseInt(e.target.value, 10) || 4));
      e.target.value = data.settings.tabSize;
      flush();
    });
    $('#set-pairs').addEventListener('change', (e) => { data.settings.autoPairs = e.target.checked; flush(); });
    $('#pairs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-i]');
      if (!b) return;
      data.settings.pairs.splice(+b.dataset.i, 1);
      flush();
      renderSettings();
    });
    $('#pair-add').addEventListener('click', () => {
      const o = $('#pair-open').value;
      const c = $('#pair-close').value;
      if (!o || !c) { toast('Type both the opening and closing characters', 'error'); return; }
      if (data.settings.pairs.some(([x]) => x === o)) { toast(`“${o}” already has a pair`, 'error'); return; }
      data.settings.pairs.push([o, c]);
      $('#pair-open').value = '';
      $('#pair-close').value = '';
      flush();
      renderSettings();
    });
    $('#pair-reset').addEventListener('click', () => {
      data.settings.pairs = store.DEFAULT_SETTINGS.pairs.map((p) => [...p]);
      flush();
      renderSettings();
    });
    $$('#set-theme button').forEach((b) => b.addEventListener('click', () => {
      data.settings.theme = b.dataset.v;
      ui.applyTheme(b.dataset.v);
      flush();
      renderSettings();
    }));
    $$('#storage-choice button').forEach((b) => b.addEventListener('click', () => switchStorage(b.dataset.mode)));
  }

  async function switchStorage(next) {
    if (next === mode) return;
    const ok = await dialog({
      title: next === 'sync' ? 'Sync snippets with your browser?' : 'Keep snippets on this computer?',
      icon: next === 'sync' ? 'cloud' : 'laptop',
      okText: next === 'sync' ? 'Turn on sync' : 'Switch',
      message: next === 'sync' ?
        'Your snippets will follow your browser sign-in (Chrome, Edge or Firefox) to your other computers. Browser sync has about 100 KB of space, which is plenty for most people.' :
        'Your snippets will be stored only on this computer. A copy stays in browser sync until it\'s overwritten.',
    });
    if (!ok) return;
    try {
      await store.setMode(next);
      mode = next;
      renderSettings();
      renderSide();
      toast(next === 'sync' ? 'Sync is on' : 'Now stored on this computer');
    } catch (e) {
      dialog({
        title: 'Couldn\'t turn on sync', danger: true, buttons: [{ text: 'OK', value: true, primary: true }],
        message: /QUOTA/i.test(String(e)) ? 'Your snippets are bigger than browser sync allows (about 100 KB). They stay on this computer.' : String(e.message || e),
      });
    }
  }

  async function renderSettings() {
    const st = data.settings;
    $('#set-hotkey').value = st.hotkey;
    $('#set-case').checked = st.caseSensitive;
    $('#set-math').checked = st.math;
    $('#set-tab').checked = st.tabSpaces;
    $('#set-tabsize').value = st.tabSize;
    $('#set-pairs').checked = st.autoPairs;
    $('#pairs').innerHTML = st.pairs.map(([o, c], i) =>
      `<span class="pair">${esc(o)} ${esc(c)}<button data-i="${i}" title="Remove">${icon('x')}</button></span>`).join('') ||
      '<span class="hint">No pairs. Add one below.</span>';
    $$('#set-theme button').forEach((b) => b.classList.toggle('on', b.dataset.v === st.theme));
    $$('#storage-choice button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    const meter = $('#sync-meter');
    meter.hidden = mode !== 'sync';
    if (mode === 'sync') {
      const u = await store.syncUsage();
      const pct = Math.min(100, (u.used / u.quota) * 100);
      $('.meter-bar i', meter).style.width = pct + '%';
      $('small', meter).textContent = `${(u.used / 1024).toFixed(1)} KB of ${(u.quota / 1024).toFixed(0)} KB browser sync space used`;
    }
  }

  /* ----------------------------------------------------------- blocklist */

  function bindBlocklist() {
    const add = () => {
      const raw = $('#block-input').value.trim();
      if (!raw) return;
      let v = raw.replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, '');
      if (data.settings.blocklist.includes(v)) { toast('Already blocked', 'error'); return; }
      data.settings.blocklist.push(v);
      $('#block-input').value = '';
      flush();
      renderBlocklist();
    };
    $('#block-add').addEventListener('click', add);
    $('#block-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    $('#block-list').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-i]');
      if (!b) return;
      data.settings.blocklist.splice(+b.dataset.i, 1);
      flush();
      renderBlocklist();
    });
  }

  function renderBlocklist() {
    const list = data.settings.blocklist;
    $('#block-list').innerHTML = list.length ? list.map((b, i) =>
      `<div class="block-item">${icon('block')}<span>${esc(b)}</span><button class="btn sm ghost" data-i="${i}">${icon('x')}Unblock</button></div>`).join('') :
      `<div class="empty" style="padding:24px">${icon('block')}<b>No blocked sites</b>SnipHawk works everywhere.</div>`;
  }

  /* -------------------------------------------------------------- backup */

  function bindBackup() {
    $('#export').addEventListener('click', () => {
      const payload = { app: 'SnipHawk', version: chrome.runtime.getManifest().version, exported: new Date().toISOString(), ...data };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `SnipHawk-backup-${core.formatDate(new Date(), 'YYYY-MM-DD')}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast('Backup downloaded');
    });
    $('#import').addEventListener('click', () => $('#import-file').click());
    $('#import-file').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      let parsed;
      try { parsed = parseBackup(await file.text()); } catch (err) {
        dialog({ title: 'That file can\'t be restored', danger: true, message: err.message, buttons: [{ text: 'OK', value: true, primary: true }] });
        return;
      }
      const choice = await dialog({
        title: `Restore ${parsed.snippets.length} snippet${parsed.snippets.length === 1 ? '' : 's'}?`, icon: 'upload',
        message: `From ${parsed.source}. Add them to your snippets, or replace everything you have now? Either way, an earlier version is kept so you can undo.`,
        buttons: [
          { text: 'Cancel', value: null },
          { text: 'Replace everything', value: 'replace' },
          { text: 'Add to mine', value: 'merge', primary: true },
        ],
      });
      if (!choice) return;
      if (choice === 'replace') {
        data = { settings: parsed.settings ? { ...data.settings, ...parsed.settings } : data.settings, folders: parsed.folders, snippets: parsed.snippets };
      } else {
        const folderIds = new Map();
        for (const f of parsed.folders) {
          const existing = data.folders.find((x) => x.name.toLowerCase() === f.name.toLowerCase());
          if (existing) folderIds.set(f.id, existing.id);
          else { const nf = { id: 'f_' + store.uid(), name: f.name }; data.folders.push(nf); folderIds.set(f.id, nf.id); }
        }
        let added = 0, updated = 0;
        for (const s of parsed.snippets) {
          const folderId = s.folderId ? folderIds.get(s.folderId) || null : null;
          const same = data.snippets.find((x) => x.name === s.name);
          if (same) { if (same.body !== s.body) { same.body = s.body; same.updated = Date.now(); updated++; } }
          else { data.snippets.push({ ...s, id: store.uid(), folderId }); added++; }
        }
        toast(`${added} added, ${updated} updated`);
      }
      await flush('Before restoring ' + file.name);
      selectedId = data.snippets[0] ? data.snippets[0].id : null;
      folderFilter = 'all';
      renderAll();
      if (choice === 'replace') toast('Restored');
    });
    $('#print').addEventListener('click', printSnippets);
  }

  /** Reads a SnipHawk backup, or finds snippets in a ProKeys (or similar) backup. */
  function parseBackup(text) {
    let json;
    try { json = JSON.parse(text); } catch (e) { throw new Error('It isn\'t a valid backup (.json) file.'); }
    if (json && Array.isArray(json.snippets)) {
      const n = store.normalize(json);
      if (json.app === 'SnipHawk' || json.folders) return { ...n, settings: json.settings ? n.settings : null, source: 'a SnipHawk backup' };
    }
    // ProKeys and other formats: folders are arrays like [name, timestamp, ...children], snippets are {name, body}.
    const folders = [];
    const snippets = [];
    const stripHtml = (h) => {
      if (!/<[a-z][\s\S]*>/i.test(h)) return h;
      const d = new DOMParser().parseFromString(h.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n'), 'text/html');
      return d.body.textContent.replace(/\n{3,}/g, '\n\n').trim();
    };
    const walk = (node, folderId, depth) => {
      if (depth > 30 || node == null) return;
      if (Array.isArray(node)) {
        let fid = folderId;
        if (typeof node[0] === 'string' && typeof node[1] === 'number') {
          if (depth > 0 && node[0] !== 'Snippets') {
            const f = { id: 'f_' + store.uid(), name: node[0] };
            folders.push(f);
            fid = f.id;
          }
        }
        node.forEach((c) => walk(c, fid, depth + 1));
        return;
      }
      if (typeof node === 'object') {
        if (typeof node.name === 'string' && typeof node.body === 'string') {
          snippets.push({ id: store.uid(), name: node.name.replace(/\s+/g, ''), body: stripHtml(node.body), folderId, updated: Date.now() });
          return;
        }
        Object.values(node).forEach((c) => walk(c, folderId, depth + 1));
      }
    };
    walk(json, null, 0);
    if (!snippets.length) throw new Error('No snippets were found in it.');
    const used = new Set(snippets.map((s) => s.folderId));
    return { folders: folders.filter((f) => used.has(f.id)), snippets, settings: null, source: 'another text expander (ProKeys format)' };
  }

  function printSnippets() {
    const byFolder = [{ id: null, name: 'Not in a folder' }, ...data.folders];
    const sections = byFolder.map((f) => {
      const list = data.snippets.filter((s) => (s.folderId || null) === f.id).sort((a, b) => a.name.localeCompare(b.name));
      if (!list.length) return '';
      return `<h2>${esc(f.name)}</h2><table>${list.map((s) => `<tr><td class="a">${esc(s.name)}</td><td>${esc(s.body)}</td></tr>`).join('')}</table>`;
    }).join('');
    const w = window.open('', '_blank');
    w.document.write(`<!doctype html><title>SnipHawk snippets</title><style>
      body{font:13px/1.5 "Segoe UI",system-ui,sans-serif;color:#111;margin:32px}
      h1{font-size:22px;margin:0 0 4px}p{color:#666;margin:0 0 20px}h2{font-size:15px;margin:22px 0 6px;border-bottom:2px solid #f59e0b;padding-bottom:4px}
      table{width:100%;border-collapse:collapse}td{padding:6px 8px;border-bottom:1px solid #ddd;vertical-align:top;white-space:pre-wrap}
      td.a{font-family:Consolas,monospace;font-weight:700;width:160px;white-space:nowrap}</style>
      <h1>SnipHawk snippets</h1><p>${data.snippets.length} snippets · printed ${esc(core.formatDate(new Date(), 'MMMM D, YYYY h:mm A'))}</p>${sections}`);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 250);
  }

  async function renderRevisions() {
    const revs = await store.revisions();
    $('#revs').innerHTML = revs.length ? revs.map((r, i) => `
      <div class="rev">${icon('history')}
        <div style="flex:1"><div class="when">${esc(core.formatDate(new Date(r.time), 'ddd, MMM D, YYYY [at] h:mm A'))}</div>
        <div class="what">${esc(r.label)} · ${(r.data.snippets || []).length} snippets</div></div>
        <button class="btn sm" data-i="${i}">${icon('restore')}Restore</button></div>`).join('') :
      `<div class="empty" style="padding:24px">${icon('history')}<b>No earlier versions yet</b>They appear here as you make changes.</div>`;
    $$('#revs button').forEach((b) => b.addEventListener('click', async () => {
      const r = revs[+b.dataset.i];
      const ok = await dialog({
        title: 'Restore this version?', icon: 'restore', okText: 'Restore',
        message: `Your snippets go back to how they were on ${core.formatDate(new Date(r.time), 'MMM D [at] h:mm A')} (${(r.data.snippets || []).length} snippets). What you have now is kept as an earlier version.`,
      });
      if (!ok) return;
      data = await store.restoreRevision(+b.dataset.i);
      selectedId = data.snippets[0] ? data.snippets[0].id : null;
      renderAll();
      toast('Version restored');
    }));
  }

  /* ---------------------------------------------------------------- help */

  function renderHelp() {
    const row = (a, b) => `<tr><td><code>${esc(a)}</code></td><td>${b}</td></tr>`;
    $('#help').innerHTML = `
      <div class="card"><h2>${icon('keyboard')}Using snippets</h2>
        <p>Type an abbreviation (like <code>brb</code>) in any text box, then press <kbd class="hk">${esc(data.settings.hotkey)}</kbd>. You can also right-click a text box and choose <i>SnipHawk: insert a snippet</i>, or click the SnipHawk toolbar button.</p>
        <p>In the address bar, type <kbd>sh</kbd>, a space, then text with abbreviations. Press Enter to expand them and search (or open the address).</p></div>
      <div class="card"><h2>${icon('braces')}Placeholders</h2>
        <p>Write <code>%name%</code> (letters, numbers, - or _) anywhere in a snippet. After it expands, the first placeholder is selected so you can type over it. Press <kbd>Tab</kbd> to jump to the next one.</p></div>
      <div class="card"><h2>${icon('snippets')}Macros</h2><table>
        <tr><th>Write</th><th>Becomes</th></tr>
        ${row('[[%p]]', 'What you last copied (the clipboard)')}
        ${row('[[%c]]', 'Where the cursor ends up after expanding')}
        ${row('[[=brb]] or [[%s(brb)]]', 'The text of another snippet')}
        ${row('[[%d(MMMM D, YYYY)]]', 'Today\'s date in any format (tokens below)')}
        ${row('[[%d(MMM D|+3d)]]', 'A date or time relative to now: +/- with s, m, h, d, w, M (months), y. Combine them: <code>|+1w -2h</code>')}
        ${row('[[%date]]  [[%time]]', 'Today\'s date and the time, in your computer\'s format')}
        ${row('[[%day]]  [[%month]]  [[%year]]', 'Weekday name, month name, year')}
        ${row('[[%version]]', 'Your browser and its version')}
        ${row('[[%url]] or [[%u]]', 'The address of the current page')}
        ${row('[[%u(host)]]', 'Part of the address: host, path, q (query string), hash, protocol, origin, or param:name for one value')}
        ${row('[[%title]]  [[%domain]]', 'The current page\'s title and domain')}
        ${row('[[ 2*21 =]]', 'Math, worked out when the snippet expands')}
      </table></div>
      <div class="card"><h2>${icon('calendar')}Date and time tokens</h2><table>
        <tr><th>Token</th><th>Example</th></tr>
        ${row('YYYY  YY', '2026  26')}
        ${row('MMMM  MMM  MM  M  Mo', 'November  Nov  11  11  11th')}
        ${row('DD  D  Do', '09  9  9th')}
        ${row('dddd  ddd  dd', 'Sunday  Sun  Su')}
        ${row('HH  H  hh  h', '24-hour and 12-hour hours: 15  15  03  3')}
        ${row('mm  m  ss  s', 'Minutes and seconds')}
        ${row('A  a', 'PM  pm')}
        ${row('Z', 'Time zone offset, like -05:00')}
        ${row('[text]', 'Words in brackets are kept as they are: [Week of] MMM D')}
      </table></div>
      <div class="card"><h2>${icon('calc')}Math anywhere</h2>
        <p>Type <code>[[15% of 600]]</code> and press <kbd>=</kbd>, or type <code>[[ 15% of 600 =]]</code>. The brackets turn into the answer (90). Works with <code>+ - * / ^ ( )</code>, <code>%</code> and <code>of</code>.</p></div>
      <div class="card"><h2>${icon('alert')}Where SnipHawk can't type</h2>
        <p>Password, email and number boxes don't allow it, and some editors that draw their own text (like Google Docs pages) ignore it. Code editors on sites like GitHub keep their own bracket handling, so auto-close pairs are skipped there.</p></div>`;
  }

  boot();
})();
