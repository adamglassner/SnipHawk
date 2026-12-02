/* SnipHawk options page. © Bytehawk Studio */
(function () {
  'use strict';
  const { core, store, ui, rich } = globalThis.SH;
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
  let lastSavedAt = null;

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
    } else if (['settings', 'blocklist', 'backup', 'help', 'about', 'insights'].includes(hash)) {
      showView(hash);
    } else if (data.snippets.length) {
      selectedId = data.snippets[0].id;
      renderList();
      renderEditor();
    }

    window.addEventListener('beforeunload', (e) => {
      if (!dirty) return;
      flush();
      e.preventDefault();
      e.returnValue = '';
    });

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
    setStatus('pending');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 600);
  }

  let saving = Promise.resolve();

  /** Saves now. Saves run one after another, so a click on Save never races an autosave. */
  function flush(revision) {
    clearTimeout(saveTimer);
    saving = saving.then(() => doSave(revision), () => doSave(revision));
    return saving;
  }

  async function doSave(revision) {
    setStatus('saving');
    // Keep the same data object: the open editor holds references into it, so replacing it
    // would make every edit after the first save go to a stale copy and get lost.
    dirty = false;
    try {
      lastOwnSave = Date.now();
      await store.save(data, revision ? { revision } : {});
      lastOwnSave = Date.now();
      if (dirty) setStatus('pending'); // typed more while saving: the next autosave picks it up
      else setStatus('saved');
      renderSide();
    } catch (e) {
      dirty = true;
      setStatus('error', 'Not saved');
      const msg = /QUOTA/i.test(String(e)) ?
        'Not saved: browser sync is full. Switch Storage to "On this computer" in Settings, or remove some snippets.' :
        'Not saved: ' + (e && e.message || e);
      toast(msg, 'error');
    }
  }

  function setStatus(kind, msg) {
    const el = $('#ed-status');
    if (!el) return;
    el.className = 'status' + (kind === 'error' ? ' err' : '');
    if (kind === 'saved') lastSavedAt = new Date();
    el.innerHTML = kind === 'saving' ? 'Saving…' :
      kind === 'pending' ? '<span class="dot"></span>Unsaved changes' :
      kind === 'error' ? icon('alert') + esc(msg || 'Not saved') :
      icon('check') + (lastSavedAt ? 'Saved at ' + core.formatDate(lastSavedAt, 'h:mm A') : 'Saved');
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
    if (v === 'insights') renderInsights();
    if (v === 'settings') renderSettings();
  }

  function renderSide() {
    $('#nav-count').textContent = data.snippets.length;
    updateNavSuggestions();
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
        <span class="name">${esc(f.name)}${f.pack ? `<span class="ftag" title="${esc(f.pack.mine ? 'You shared this pack' : 'Pack' + (f.pack.author ? ' from ' + f.pack.author : ''))}">v${f.pack.version || 1}</span>` : ''}</span><span class="n">${count((s) => s.folderId === f.id)}</span>
        <span class="acts"><button data-act="pack" title="Share as a pack">${icon('share')}</button><button data-act="rename" title="Rename">${icon('edit')}</button><button data-act="delete" title="Delete folder">${icon('trash')}</button></span></div>`);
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
        else if (act.dataset.act === 'pack') exportPack(row.dataset.f);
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
        <div class="prev">${esc(readable(s.body).slice(0, 90)) || '<i>Empty</i>'}</div>
        ${(folderFilter === 'all' && s.folderId) || s.html ? `<div class="meta">${s.html ? '<span class="tag">Formatted</span>' : ''}${folderFilter === 'all' && s.folderId ? icon('folder') + esc(folderName(s.folderId)) : ''}</div>` : ''}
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
    { icon: 'braces', label: 'Placeholder', insert: '%name%', select: [1, 5], tip: 'A blank to fill in after it expands. Tab jumps to the next one.' },
    { icon: 'form', label: 'Fill-in field', insert: 'fillin', tip: 'Asks you a question before inserting: a text box, dropdown, checkbox or optional section' },
    { icon: 'calendar', label: 'Date & time', insert: 'date', tip: 'Today\'s date or time, or one relative to it, in the style you pick' },
    { icon: 'search', label: 'Form field', insert: 'field', tip: 'Fills in a value from the form you are on, like Caller or Number in ServiceNow' },
    { icon: 'keyboard', label: 'Next field', insert: '[[%tab]]', tip: 'Jumps to the next text box and keeps typing there (fill several fields at once)' },
    { icon: 'user', label: 'My info', insert: 'me', tip: 'Your name, title, phone and so on, from Settings → My info' },
    { icon: 'shuffle', label: 'Mix it up', insert: '[[%pick]]First way to say it[[%or]]Second way to say it[[%endpick]]', select: [9, 30], tip: 'Picks one of several wordings at random, so replies don\'t all read the same' },
    { icon: 'cursor', label: 'Cursor', insert: '[[%c]]', tip: 'Where the cursor lands after expanding', more: true },
    { icon: 'clipboard', label: 'Clipboard', insert: '[[%p]]', tip: 'What you last copied', more: true },
    { icon: 'sun', label: 'Greeting', insert: '[[%greeting]]', tip: 'Good morning, Good afternoon or Good evening, by the time of day', more: true },
    { icon: 'link', label: 'Page URL', insert: '[[%u]]', tip: 'The address of the page you\'re on', more: true },
    { icon: 'snippets', label: 'Embed snippet', insert: null, tip: 'Puts another snippet inside this one', more: true },
    { icon: 'calc', label: 'Math', insert: '[[2*21=]]', tip: 'Calculated when the snippet expands', more: true },
  ];

  const FONTS = ['Arial', 'Calibri', 'Cambria', 'Candara', 'Century Gothic', 'Comic Sans MS', 'Consolas', 'Courier New',
    'Garamond', 'Georgia', 'Helvetica', 'Lucida Sans', 'Palatino Linotype', 'Segoe UI', 'Tahoma', 'Times New Roman',
    'Trebuchet MS', 'Verdana'];
  const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48];

  let editorCleanup = null;
  let editVariantId = null;  // which site version is open in the editor (null = main text)
  let editorFor = null;
  let editingParent = null;
  let editingTarget = null; // the main text or the site version open in the editor

  function renderEditor() {
    if (editorCleanup) { editorCleanup(); editorCleanup = null; }
    const s = data.snippets.find((x) => x.id === selectedId);
    const ed = $('#editor');
    if (!s) {
      ed.innerHTML = `<div class="empty" style="margin-top:60px">${icon('edit')}<b>Pick a snippet to edit</b>or create a new one.</div>`;
      return;
    }
    if (editorFor !== s.id) { editVariantId = null; editorFor = s.id; }
    editingParent = s;
    const variants = s.variants || [];
    let t = s; // what the text box edits: the main text or a site version
    if (editVariantId) {
      t = variants.find((v) => v.id === editVariantId) || s;
      if (t === s) editVariantId = null;
    }
    editingTarget = t;
    const formatted = !!t.html;
    const primary = TOOLS.map((x, i) => ({ x, i })).filter(({ x }) => !x.more);
    const more = TOOLS.map((x, i) => ({ x, i })).filter(({ x }) => x.more);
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
      ${variants.length ? `<div class="vtabs" id="ed-vtabs">
        <button class="vtab ${!editVariantId ? 'on' : ''}" data-v="">${icon('globe')}Everywhere else</button>
        ${variants.map((v) => `<button class="vtab ${v.id === editVariantId ? 'on' : ''}" data-v="${esc(v.id)}">${esc(v.sites || 'No sites yet')}</button>`).join('')}
        <button class="vtab add" data-v="+" title="Different text on certain sites">${icon('plus')}</button>
      </div>` : ''}
      ${editVariantId ? `<div class="vsites">
        <label class="field"><span>Use this version on</span>
          <input class="input" id="ed-sites" value="${esc(t.sites)}" placeholder="service-now.com, mail.google.com" spellcheck="false">
          <div class="hint">Site addresses, separated by commas. <code>service-now.com</code> covers every ServiceNow instance.</div></label>
        <button class="btn sm danger" id="ed-vdel">${icon('trash')}Remove this version</button>
      </div>` : ''}
      <div class="ed-textbar">
        <span class="ed-label">${editVariantId ? 'Text on these sites' : 'Text'}</span>
        <div class="seg" id="ed-mode" title="Formatted text keeps fonts, colors and layout, for example an email signature">
          <button data-m="plain" class="${formatted ? '' : 'on'}">Plain text</button>
          <button data-m="rich" class="${formatted ? 'on' : ''}">Formatted text</button>
        </div>
      </div>
      <div class="toolbar">${primary.map(({ x, i }) => `<button class="chip" data-tool="${i}" title="${esc(x.tip)}">${icon(x.icon)}${esc(x.label)}</button>`).join('')}
        <span class="more-wrap"><button class="chip" id="ed-more" aria-haspopup="true">${icon('more')}More</button>
          <div class="more-menu" id="ed-more-menu" hidden>${more.map(({ x, i }) => `<button data-tool="${i}" title="${esc(x.tip)}">${icon(x.icon)}<span><b>${esc(x.label)}</b><small>${esc(x.tip)}</small></span></button>`).join('')}</div></span>
      </div>
      <div class="macro-bar" id="ed-macro-bar" hidden></div>
      ${formatted ? richToolbarHtml() : ''}
      ${formatted ?
        `<div class="rich-area paper" id="ed-rich" contenteditable="true" spellcheck="true"></div>
         <textarea class="input code" id="ed-source" spellcheck="false" hidden></textarea>
         <div class="hint">Tip: paste a signature from Outlook, Word or Gmail and it keeps its look. Pictures need a web address or can be pasted in.</div>` :
        `<textarea class="input" id="ed-body" spellcheck="true" placeholder="What the abbreviation turns into…">${esc(t.body)}</textarea>`}
      <label class="field" style="margin-top:16px"><span>Preview</span></label>
      <div class="preview-box ${formatted ? 'paper' : ''}" id="ed-preview"></div>
      <div class="ed-more">
        <div class="ed-more-row">
          <div>${icon('globe')}<span><b>Different text on certain sites</b><small>For example a formal signature in ServiceNow and a casual one in Gmail.</small></span></div>
          <button class="btn sm" id="ed-vadd">${icon('plus')}Add a site version</button>
        </div>
        <div class="ed-more-row">
          <div>${icon('calendar')}<span><b>Only works between dates</b><small id="ed-season-status">${esc(seasonText(s))}</small></span></div>
          <div class="season">
            <input class="input" type="date" id="ed-from" value="${esc(s.activeFrom || '')}" aria-label="From">
            <span>to</span>
            <input class="input" type="date" id="ed-to" value="${esc(s.activeTo || '')}" aria-label="To">
            <label class="mini-chk" title="Repeat these dates every year"><input type="checkbox" id="ed-yearly" ${s.activeYearly ? 'checked' : ''}>Every year</label>
          </div>
        </div>
      </div>
      <div class="ed-foot">
        <div class="status" id="ed-status">${icon('check')}Saved</div>
        <button class="btn sm" id="ed-hist" title="Earlier versions of this snippet">${icon('history')}History</button>
        <button class="btn sm" id="ed-copy">${icon('copy')}Copy</button>
        <button class="btn sm" id="ed-dup">${icon('layers')}Duplicate</button>
        <button class="btn sm danger" id="ed-del">${icon('trash')}Delete</button>
        <button class="btn primary" id="ed-save" title="Save now (Ctrl+S). Changes also save by themselves.">${icon('check')}Save</button>
      </div>`;
    if (dirty) setStatus('pending'); else setStatus('saved');

    const nameEl = $('#ed-name');
    nameEl.addEventListener('input', () => {
      const v = nameEl.value.replace(/\s+/g, '');
      if (v !== nameEl.value) nameEl.value = v;
      s.name = v;
      s.updated = Date.now();
      validateName(s);
      if (s.name) scheduleSave(); else setStatus('pending');
      const item = $(`.item[data-id="${CSS.escape(s.id)}"] .abbr`);
      if (item) item.textContent = s.name || '(no abbreviation)';
    });
    nameEl.addEventListener('blur', () => renderList());
    $('#ed-folder').addEventListener('change', (e) => {
      s.folderId = e.target.value || null;
      flush();
      renderFolders(); renderList();
    });

    $$('#ed-mode button').forEach((b) => b.addEventListener('click', () => switchMode(t, b.dataset.m)));

    let target; // { insert(text, select), currentMacro(), replaceMacro(m, text) }
    if (formatted) target = bindRich(t);
    else target = bindPlain(t);
    currentTarget = target;

    $$('.toolbar .chip[data-tool], .more-menu [data-tool]').forEach((b) => b.addEventListener('click', () => {
      $('#ed-more-menu').hidden = true;
      useTool(TOOLS[+b.dataset.tool], target);
    }));
    $('#ed-more').addEventListener('click', (e) => {
      e.stopPropagation();
      const m = $('#ed-more-menu');
      m.hidden = !m.hidden;
      if (!m.hidden) {
        const close = (ev) => { if (!ev.target.closest('.more-wrap')) { m.hidden = true; document.removeEventListener('mousedown', close); } };
        document.addEventListener('mousedown', close);
      }
    });

    // Site versions
    $$('#ed-vtabs .vtab').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.v === '+') return addVariant(s);
      editVariantId = b.dataset.v || null;
      renderEditor();
    }));
    $('#ed-vadd').addEventListener('click', () => addVariant(s));
    if (editVariantId) {
      $('#ed-sites').addEventListener('input', (e) => {
        t.sites = e.target.value;
        const tab = $(`#ed-vtabs .vtab[data-v="${CSS.escape(t.id)}"]`);
        if (tab) tab.textContent = t.sites || 'No sites yet';
        touch(t);
      });
      $('#ed-vdel').addEventListener('click', async () => {
        const ok = await dialog({ title: 'Remove this site version?', danger: true, okText: 'Remove', message: `On ${t.sites || 'those sites'} the main text will be used again.` });
        if (!ok) return;
        s.variants = variants.filter((v) => v.id !== t.id);
        if (!s.variants.length) delete s.variants;
        editVariantId = null;
        touch(s);
        renderEditor();
      });
    }

    // Seasonal
    const seasonChanged = () => {
      const f = $('#ed-from').value;
      const to = $('#ed-to').value;
      if (f) s.activeFrom = f; else delete s.activeFrom;
      if (to) s.activeTo = to; else delete s.activeTo;
      if ($('#ed-yearly').checked && (f || to)) s.activeYearly = true; else delete s.activeYearly;
      $('#ed-season-status').textContent = seasonText(s);
      touch(s);
      renderList();
    };
    ['#ed-from', '#ed-to', '#ed-yearly'].forEach((id) => $(id).addEventListener('change', seasonChanged));

    $('#ed-hist').addEventListener('click', () => showHistory(s));

    $('#ed-save').addEventListener('click', async () => {
      if (!s.name) { toast('Give the snippet an abbreviation first', 'error'); nameEl.focus(); return; }
      await flush();
      if (!dirty) toast('Saved');
    });
    $('#ed-copy').addEventListener('click', () => copySnippet(s));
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
    renderPreview(t);
  }

  /** Something in the open snippet changed (x: the snippet or one of its site versions). */
  function touch(x) {
    const s = editingParent || x;
    s.updated = Date.now();
    scheduleSave();
    renderPreview(editingTarget || x);
    const item = $(`.item[data-id="${CSS.escape(s.id)}"] .prev`);
    if (item) item.textContent = readable(s.body).slice(0, 90);
  }

  function seasonText(s) {
    if (!s.activeFrom && !s.activeTo) return 'Always on. Pick dates for something seasonal, like a holiday out-of-office note.';
    const fmt = (d) => core.formatDate(new Date(d + 'T12:00:00'), s.activeYearly ? 'MMMM D' : 'MMM D, YYYY');
    const range = s.activeFrom && s.activeTo ? `${fmt(s.activeFrom)} to ${fmt(s.activeTo)}` : s.activeFrom ? `from ${fmt(s.activeFrom)}` : `until ${fmt(s.activeTo)}`;
    return `Works ${range}${s.activeYearly ? ', every year' : ''}. ${core.isActive(s) ? 'On now.' : 'Off right now.'}`;
  }

  async function addVariant(s) {
    const sites = await dialog({
      title: 'Different text on certain sites', icon: 'globe', okText: 'Add version',
      message: 'On these sites the abbreviation gives this version instead. It starts as a copy of the main text.',
      input: { label: 'Sites (separate with commas)', placeholder: 'service-now.com', validate: (v) => !v ? 'Type at least one site, like service-now.com' : null },
    });
    if (!sites) return;
    const v = { id: store.uid(), sites: sites.replace(/https?:\/\//gi, ''), body: s.body };
    if (s.html) v.html = s.html;
    s.variants = [...(s.variants || []), v];
    editVariantId = v.id;
    touch(s);
    renderEditor();
  }

  async function showHistory(s) {
    const list = await store.snippetHistory(s.id);
    const lk = core.makeLookup(data.snippets, data.settings.caseSensitive);
    const pick = await ui.listDialog({
      title: `History of “${s.name}”`, icon: 'history', actionText: 'Restore',
      message: 'Earlier versions of this snippet, newest first. One is kept for each few minutes of editing.',
      empty: 'No earlier versions yet. They appear here after you change the snippet.',
      items: list.map((h, i) => ({
        label: core.formatDate(new Date(h.time), 'ddd, MMM D [at] h:mm A'),
        tag: h.name !== s.name ? 'was ' + h.name : (h.html ? 'Formatted' : ''),
        sub: core.humanize(h.body, lk).slice(0, 120) || '(empty)',
        value: i,
      })),
    });
    if (pick === null) return;
    const h = list[pick];
    await flush('Before restoring a version of ' + s.name);
    s.body = h.body;
    if (h.html) s.html = h.html; else delete s.html;
    if (h.variants && h.variants.length) s.variants = h.variants; else delete s.variants;
    if (h.name && !data.snippets.some((x) => x.id !== s.id && x.name === h.name)) s.name = h.name;
    editVariantId = null;
    await flush();
    renderList();
    renderEditor();
    toast('Version restored');
  }

  /** Snippet text for lists: dates shown as they'd come out today, other macros in plain words. */
  function readable(body) {
    return core.humanize(body, core.makeLookup(data.snippets, data.settings.caseSensitive));
  }

  async function switchMode(s, mode) {
    if (mode === 'rich' && !s.html) {
      s.html = rich.textToHtml(s.body) || '';
      if (!s.html) s.html = '<br>';
    } else if (mode === 'plain' && s.html) {
      if (rich.hasFormatting(s.html)) {
        const ok = await dialog({
          title: 'Switch to plain text?', danger: true, okText: 'Remove formatting',
          message: 'Fonts, colors, bold, links and pictures are removed. The words stay. You can undo this from Backup & restore → Earlier versions.',
        });
        if (!ok) return;
        await flush('Before removing formatting from ' + (editingParent || s).name);
      }
      s.body = rich.htmlToText(s.html);
      delete s.html;
    } else return;
    touch(s);
    renderEditor();
  }

  /* --- plain text editing --- */

  function bindPlain(s) {
    const ta = $('#ed-body');
    ta.addEventListener('input', () => { s.body = ta.value; touch(s); updateMacroBar(); });
    const updateMacroBar = () => showMacroBar(currentMacro());
    ta.addEventListener('click', updateMacroBar);
    ta.addEventListener('keyup', updateMacroBar);
    const currentMacro = () => findMacroAt(ta.value, ta.selectionStart);
    return {
      insert(text, select) {
        ta.focus();
        const start = ta.selectionStart;
        ta.setRangeText(text, start, ta.selectionEnd, 'end');
        if (select) ta.setSelectionRange(start + select[0], start + select[1]);
        ta.dispatchEvent(new Event('input'));
      },
      currentMacro,
      replaceMacro(m, text) {
        ta.focus();
        ta.setRangeText(text, m.start, m.end, 'end');
        ta.dispatchEvent(new Event('input'));
      },
    };
  }

  /** The [[...]] macro around position `pos` in text, or null. */
  function findMacroAt(text, pos) {
    const re = /\[\[(.*?)\]\]/gs;
    let m;
    while ((m = re.exec(text))) {
      if (pos >= m.index && pos <= m.index + m[0].length) return { start: m.index, end: m.index + m[0].length, raw: m[0], inner: m[1].trim() };
      if (m.index > pos) break;
    }
    return null;
  }

  let macroBarTarget = null;
  function showMacroBar(m) {
    const bar = $('#ed-macro-bar');
    if (!bar) return;
    const d = m && parseDateMacro(m.inner);
    if (!d) { bar.hidden = true; macroBarTarget = null; return; }
    macroBarTarget = m;
    bar.hidden = false;
    bar.innerHTML = `${icon('calendar')}<span>Date &amp; time: <b>${esc(describeDate(d))}</b></span>
      <button class="btn sm" id="macro-edit">${icon('edit')}Edit</button>`;
    $('#macro-edit').addEventListener('mousedown', (e) => e.preventDefault());
    $('#macro-edit').addEventListener('click', () => { if (macroBarTarget) editDate(macroBarTarget); });
  }

  /* --- formatted (rich) editing --- */

  function richToolbarHtml() {
    const btn = (cmd, ic, tip, extra = '') => `<button class="rt-btn" data-cmd="${cmd}" title="${esc(tip)}" ${extra}>${ic}</button>`;
    const sv = (p) => `<svg class="i" viewBox="0 0 24 24">${p}</svg>`;
    return `
      <div class="rich-toolbar" id="rt">
        <select class="rt-select" id="rt-font" title="Font">
          <option value="">Font</option>
          ${FONTS.map((f) => `<option value="${esc(f)}" style="font-family:'${esc(f)}'">${esc(f)}</option>`).join('')}
        </select>
        <select class="rt-select narrow" id="rt-size" title="Font size">
          <option value="">Size</option>
          ${SIZES.map((z) => `<option value="${z}">${z}</option>`).join('')}
        </select>
        <span class="rt-sep"></span>
        ${btn('bold', '<b>B</b>', 'Bold (Ctrl+B)')}
        ${btn('italic', '<i>I</i>', 'Italic (Ctrl+I)')}
        ${btn('underline', '<u>U</u>', 'Underline (Ctrl+U)')}
        ${btn('strikeThrough', '<s>S</s>', 'Strikethrough')}
        <span class="rt-sep"></span>
        <label class="rt-btn rt-color" title="Text color"><span class="rt-a">A</span><i id="rt-fore-sw" style="background:#d97706"></i><input type="color" id="rt-fore" value="#d97706"></label>
        <label class="rt-btn rt-color" title="Highlight color">${sv('<path d="M9 11l-6 6v3h9l3-3"/><path d="M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>')}<i id="rt-back-sw" style="background:#fde68a"></i><input type="color" id="rt-back" value="#fde68a"></label>
        <span class="rt-sep"></span>
        ${btn('insertUnorderedList', sv('<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>'), 'Bulleted list')}
        ${btn('insertOrderedList', sv('<path d="M10 6h11M10 12h11M10 18h11"/><path d="M4 6h1v4M4 10h2"/><path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/>'), 'Numbered list')}
        ${btn('justifyLeft', sv('<path d="M3 6h18M3 12h12M3 18h15"/>'), 'Align left')}
        ${btn('justifyCenter', sv('<path d="M3 6h18M6 12h12M4 18h16"/>'), 'Center')}
        ${btn('justifyRight', sv('<path d="M3 6h18M9 12h12M6 18h15"/>'), 'Align right')}
        <span class="rt-sep"></span>
        ${btn('link', icon('link'), 'Add or change a link')}
        ${btn('image', sv('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/>'), 'Picture from a web address')}
        ${btn('insertHorizontalRule', sv('<path d="M3 12h18"/>'), 'Line')}
        ${btn('removeFormat', sv('<path d="M4 7V4h16v3"/><path d="M5 20h6"/><path d="M13 4L8 20"/><path d="M15 15l5 5M20 15l-5 5"/>'), 'Clear formatting from the selection')}
        <span class="rt-spacer"></span>
        <button class="rt-btn rt-text" id="rt-html" title="Edit the HTML source">${icon('braces')}HTML</button>
      </div>`;
  }

  function bindRich(s) {
    const area = $('#ed-rich');
    const source = $('#ed-source');
    area.innerHTML = rich.sanitize(s.html);
    let savedRange = null;
    try { document.execCommand('styleWithCSS', false, true); } catch (e) { /* ignore */ }

    const sync = () => {
      s.html = rich.sanitize(area.innerHTML) || '';
      s.body = rich.htmlToText(s.html);
      touch(s);
    };
    const saveRange = () => {
      const sel = getSelection();
      if (sel.rangeCount && area.contains(sel.getRangeAt(0).commonAncestorContainer)) savedRange = sel.getRangeAt(0).cloneRange();
    };
    const restoreRange = () => {
      area.focus();
      if (savedRange) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(savedRange); }
    };
    const exec = (cmd, val = null) => {
      restoreRange();
      document.execCommand('styleWithCSS', false, true);
      document.execCommand(cmd, false, val);
      saveRange();
      sync();
    };
    const currentMacro = () => {
      const sel = getSelection();
      if (!sel.rangeCount) return null;
      const r = sel.getRangeAt(0);
      if (!area.contains(r.startContainer) || r.startContainer.nodeType !== 3) return null;
      const m = findMacroAt(r.startContainer.data, r.startOffset);
      return m ? { ...m, node: r.startContainer } : null;
    };
    const updateMacroBar = () => showMacroBar(currentMacro());

    area.addEventListener('input', () => { sync(); updateMacroBar(); });
    area.addEventListener('keyup', () => { saveRange(); updateMacroBar(); });
    area.addEventListener('mouseup', () => { saveRange(); updateMacroBar(); });
    area.addEventListener('blur', saveRange);
    area.addEventListener('paste', (e) => {
      const cd = e.clipboardData;
      const files = [...(cd.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) {
        e.preventDefault();
        files.forEach((f) => {
          if (f.size > 400 * 1024) { toast('That picture is large. Use a smaller one or a web address.', 'error'); return; }
          const rd = new FileReader();
          rd.onload = () => exec('insertHTML', `<img src="${rd.result}" alt="">`);
          rd.readAsDataURL(f);
        });
        return;
      }
      const html = cd.getData('text/html');
      if (html) {
        e.preventDefault();
        const body = html.replace(/^[\s\S]*<!--StartFragment-->/i, '').replace(/<!--EndFragment-->[\s\S]*$/i, '');
        exec('insertHTML', rich.sanitize(body));
      }
    });

    const rt = $('#rt');
    rt.addEventListener('mousedown', (e) => {
      if (e.target.closest('button.rt-btn')) e.preventDefault(); // keep the selection in the text
    });
    rt.addEventListener('click', async (e) => {
      const b = e.target.closest('button.rt-btn[data-cmd]');
      if (!b) return;
      const cmd = b.dataset.cmd;
      if (cmd === 'link') {
        const cur = (() => { const sel = getSelection(); const n = sel.anchorNode; const a = n && (n.nodeType === 1 ? n : n.parentElement).closest('a'); return a ? a.getAttribute('href') : ''; })();
        const url = await dialog({
          title: 'Link', icon: 'link', okText: cur ? 'Update link' : 'Add link',
          message: 'Select the words to link first. Leave it empty to remove a link.',
          input: { label: 'Web address or email', value: cur || 'https://', validate: () => null },
        });
        if (url === null) return;
        if (!url || url === 'https://') { exec('unlink'); return; }
        const href = /^(https?:|mailto:|tel:)/i.test(url) ? url : (/@/.test(url) ? 'mailto:' + url : 'https://' + url);
        restoreRange();
        if (getSelection().isCollapsed) exec('insertHTML', `<a href="${esc(href)}">${esc(url)}</a>`);
        else exec('createLink', href);
        return;
      }
      if (cmd === 'image') {
        const url = await dialog({
          title: 'Add a picture', icon: 'external', okText: 'Add',
          message: 'Use a picture that is online (for example your company logo), so it shows for everyone you email.',
          input: { label: 'Picture web address', placeholder: 'https://example.com/logo.png', validate: (v) => /^https?:\/\/\S+$/i.test(v) ? null : 'Use a full web address starting with https://' },
        });
        if (!url) return;
        exec('insertHTML', `<img src="${esc(url)}" alt="" style="max-width: 240px;">`);
        return;
      }
      exec(cmd);
    });

    $('#rt-font').addEventListener('change', (e) => {
      if (e.target.value) exec('fontName', e.target.value);
      e.target.value = '';
    });
    $('#rt-size').addEventListener('change', (e) => {
      const pt = e.target.value;
      e.target.value = '';
      if (!pt) return;
      restoreRange();
      document.execCommand('styleWithCSS', false, true);
      document.execCommand('fontSize', false, '7');
      area.querySelectorAll('font[size="7"]').forEach((f) => {
        const span = document.createElement('span');
        span.style.fontSize = pt + 'pt';
        span.append(...f.childNodes);
        f.replaceWith(span);
      });
      area.querySelectorAll('span[style*="xxx-large"]').forEach((sp) => { sp.style.fontSize = pt + 'pt'; });
      saveRange();
      sync();
    });
    const colorInput = (id, sw, cmd) => {
      const inp = $(id);
      inp.addEventListener('mousedown', saveRange);
      inp.addEventListener('input', () => { $(sw).style.background = inp.value; });
      inp.addEventListener('change', () => { $(sw).style.background = inp.value; exec(cmd, inp.value); });
    };
    colorInput('#rt-fore', '#rt-fore-sw', 'foreColor');
    colorInput('#rt-back', '#rt-back-sw', 'hiliteColor');

    // HTML source view
    $('#rt-html').addEventListener('click', () => {
      const showing = !source.hidden;
      if (showing) {
        area.innerHTML = rich.sanitize(source.value);
        sync();
        source.hidden = true;
        area.hidden = false;
        $('#rt-html').classList.remove('on');
        $$('#rt .rt-btn[data-cmd], #rt select').forEach((x) => { x.disabled = false; });
      } else {
        source.value = s.html.replace(/(<br>|<\/(div|p|li|tr|table|ul|ol|h\d)>)/gi, '$1\n');
        source.hidden = false;
        area.hidden = true;
        $('#rt-html').classList.add('on');
        $$('#rt .rt-btn[data-cmd], #rt select').forEach((x) => { x.disabled = true; });
        source.focus();
      }
    });
    source.addEventListener('input', () => {
      s.html = rich.sanitize(source.value) || '';
      s.body = rich.htmlToText(s.html);
      touch(s);
    });

    return {
      insert(text, select) {
        if (!source.hidden) {
          const st = source.selectionStart;
          source.setRangeText(text, st, source.selectionEnd, 'end');
          source.dispatchEvent(new Event('input'));
          return;
        }
        restoreRange();
        document.execCommand('insertText', false, text);
        if (select) {
          const sel = getSelection();
          for (let i = 0; i < text.length - select[0]; i++) sel.modify('move', 'backward', 'character');
          for (let i = 0; i < select[1] - select[0]; i++) sel.modify('extend', 'forward', 'character');
        }
        saveRange();
        sync();
      },
      currentMacro,
      replaceMacro(m, text) {
        if (!m.node || !area.contains(m.node)) return this.insert(text);
        const r = document.createRange();
        r.setStart(m.node, m.start);
        r.setEnd(m.node, Math.min(m.end, m.node.data.length));
        const sel = getSelection();
        area.focus();
        sel.removeAllRanges();
        sel.addRange(r);
        document.execCommand('insertText', false, text);
        saveRange();
        sync();
      },
    };
  }

  /* --- tools --- */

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

  async function useTool(tool, target) {
    if (tool.insert === 'field') {
      const label = await dialog({
        title: 'Fill in from the form', icon: 'search', okText: 'Next',
        message: 'Type the field\'s name exactly as it shows on screen. In ServiceNow, for example: Caller, Number, Short description, Assignment group, Category.',
        input: { label: 'Field name', placeholder: 'Caller', validate: (v) => !v ? 'Type the field name.' : (/[|()\[\]]/.test(v) ? 'Leave out | ( ) [ and ].' : null) },
      });
      if (!label) return;
      const part = await dialog({
        title: `Which part of “${label}”?`, icon: 'search',
        message: 'For names, the first word is usually the first name.',
        buttons: [
          { text: 'Cancel', value: null },
          { text: 'Last word', value: 'last' },
          { text: 'First word', value: 'first' },
          { text: 'All of it', value: 'all', primary: true },
        ],
      });
      if (!part) return;
      target.insert(`[[%field(${label}${part === 'all' ? '' : '|' + part})]]`);
      return;
    }
    if (tool.insert === 'date') {
      const m = target.currentMacro();
      if (m && parseDateMacro(m.inner)) return editDate(m, target);
      const macro = await dateDialog(null);
      if (macro) target.insert(macro);
      return;
    }
    if (tool.insert === 'fillin') {
      const r = await fillInDialog();
      if (r) target.insert(r.text, r.select);
      return;
    }
    if (tool.insert === 'me') {
      const me = data.settings.me || {};
      const keys = [...ME_FIELDS.map((f) => f.key), ...Object.keys(me).filter((k) => !ME_FIELDS.some((f) => f.key === k))];
      const key = await ui.listDialog({
        title: 'Add from My info', icon: 'user',
        message: 'Your details from Settings → My info. Change them there once and every snippet updates.',
        items: keys.map((k) => ({ label: (ME_FIELDS.find((f) => f.key === k) || { label: k }).label, sub: me[k] || 'Not filled in yet', value: k })),
        footer: { text: 'Edit My info', value: '\u0000edit' },
      });
      if (key === '\u0000edit') { showView('settings'); $('#me-card').scrollIntoView({ behavior: 'smooth' }); return; }
      if (key) target.insert(`[[%me(${key})]]`);
      return;
    }
    let text = tool.insert;
    if (text === null) {
      const lk = core.makeLookup(data.snippets, data.settings.caseSensitive);
      const name = await ui.listDialog({
        title: 'Embed a snippet', icon: 'snippets',
        message: 'Its text is put in when this snippet expands.',
        empty: 'You don\'t have other snippets yet.',
        items: data.snippets.filter((x) => x.id !== selectedId).sort((x, y) => x.name.localeCompare(y.name))
          .map((x) => ({ label: x.name, mono: true, sub: core.humanize(x.body, lk).slice(0, 90), value: x.name })),
      });
      if (!name) return;
      text = `[[=${name}]]`;
    }
    target.insert(text, tool.select);
  }

  const ME_FIELDS = [
    { key: 'name', label: 'Full name', ph: 'Adam Glassner' },
    { key: 'first', label: 'First name', ph: 'Adam' },
    { key: 'last', label: 'Last name', ph: 'Glassner' },
    { key: 'title', label: 'Job title', ph: 'Service Desk Analyst' },
    { key: 'email', label: 'Email', ph: 'adam@example.com' },
    { key: 'phone', label: 'Phone', ph: '(555) 010-0100' },
    { key: 'team', label: 'Team', ph: 'Service Desk' },
    { key: 'company', label: 'Company', ph: 'Bytehawk Studio' },
  ];

  /** Builds a fill-in question. Resolves with { text, select } to insert, or null. */
  function fillInDialog() {
    return new Promise((resolve) => {
      const KINDS = [
        { v: 'input', label: 'Text box', tip: 'A short answer, like a ticket number or a name' },
        { v: 'paragraph', label: 'Paragraph', tip: 'A longer answer over several lines' },
        { v: 'choice', label: 'Dropdown', tip: 'Pick one from a list, like Low / Medium / High' },
        { v: 'check', label: 'Checkbox', tip: 'Tick to add some words, like (urgent)' },
        { v: 'section', label: 'Optional section', tip: 'A part of the snippet that only appears when a box is ticked' },
      ];
      const back = document.createElement('div');
      back.className = 'dlg-backdrop';
      back.innerHTML = `
        <div class="dlg fill-dlg" role="dialog" aria-modal="true">
          <div class="dlg-body">
            <div class="dlg-icon">${icon('form')}</div>
            <div style="flex:1;min-width:0">
              <h3>Add a fill-in field</h3>
              <p>When the snippet expands, SnipHawk asks you this first and puts your answer in.</p>
              <div class="fk" id="fk">${KINDS.map((k, i) => `<button class="${i === 0 ? 'on' : ''}" data-k="${k.v}" title="${esc(k.tip)}">${esc(k.label)}</button>`).join('')}</div>
              <p class="hint" id="fk-tip">${esc(KINDS[0].tip)}</p>
              <label class="field"><span id="fl-label">Question</span><input class="input" id="f-label" placeholder="e.g. Ticket number"></label>
              <label class="field" id="w-def"><span>Answer already filled in (optional)</span><input class="input" id="f-def"></label>
              <label class="field" id="w-opts" hidden><span>Choices, one per line (the first is picked to start)</span><textarea class="input" id="f-opts" rows="4" placeholder="Low&#10;Medium&#10;High"></textarea></label>
              <label class="field" id="w-text" hidden><span>Words added when ticked</span><input class="input" id="f-text" placeholder=" (urgent)"></label>
              <div class="dd-result"><span>This goes in your snippet</span><code id="f-code"></code></div>
            </div>
          </div>
          <div class="dlg-actions"><button class="btn" data-a="no">Cancel</button><button class="btn primary" data-a="ok">Add</button></div>
        </div>`;
      document.body.appendChild(back);
      const q = (x) => back.querySelector(x);
      let kind = 'input';
      const clean = (v) => v.replace(/[|()\[\]]/g, '').trim();
      const build = () => {
        const label = clean(q('#f-label').value) || 'Question';
        if (kind === 'input' || kind === 'paragraph') {
          const d = clean(q('#f-def').value);
          return { text: `[[%${kind}(${label}${d ? '|' + d : ''})]]` };
        }
        if (kind === 'choice') {
          const opts = q('#f-opts').value.split(/\n|,/).map(clean).filter(Boolean);
          return { text: `[[%choice(${label}|${(opts.length ? opts : ['Option 1', 'Option 2']).join('|')})]]` };
        }
        if (kind === 'check') {
          const t = q('#f-text').value.replace(/[|()\[\]]/g, '');
          return { text: `[[%check(${label}|${t || ' (' + label.toLowerCase() + ')'})]]` };
        }
        const open = `[[%if(${label})]]`;
        const inner = 'Text shown when “' + label + '” is ticked';
        return { text: open + inner + '[[%endif]]', select: [open.length, open.length + inner.length] };
      };
      const update = () => {
        q('#w-def').hidden = !(kind === 'input' || kind === 'paragraph');
        q('#w-opts').hidden = kind !== 'choice';
        q('#w-text').hidden = kind !== 'check';
        q('#fl-label').textContent = kind === 'section' ? 'Checkbox it depends on' : kind === 'check' ? 'Checkbox label' : 'Question';
        q('#fk-tip').textContent = KINDS.find((k) => k.v === kind).tip;
        q('#f-code').textContent = build().text;
      };
      q('#fk').addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        kind = b.dataset.k;
        back.querySelectorAll('#fk button').forEach((x) => x.classList.toggle('on', x === b));
        update();
      });
      back.addEventListener('input', update);
      const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
      const ok = () => {
        if (!clean(q('#f-label').value)) { q('#f-label').classList.add('invalid'); q('#f-label').focus(); return; }
        close(build());
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); close(null); }
        if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); ok(); }
      };
      document.addEventListener('keydown', onKey, true);
      back.addEventListener('mousedown', (e) => { if (e.target === back) close(null); });
      q('[data-a=no]').addEventListener('click', () => close(null));
      q('[data-a=ok]').addEventListener('click', ok);
      update();
      setTimeout(() => q('#f-label').focus(), 0);
    });
  }

  let currentTarget = null;
  async function editDate(m, target) {
    target = target || currentTarget;
    const d = parseDateMacro(m.inner);
    const macro = await dateDialog(d);
    if (macro && target) target.replaceMacro(m, macro);
  }

  async function copySnippet(s) {
    const ctx = previewCtx(true);
    const text = (await core.expandBody(s.body, ctx)).text.split(core.TAB_MARK).join('\t');
    try {
      if (s.html && window.ClipboardItem) {
        const html = rich.sanitize((await core.expandBody(s.html, { ...ctx, html: true })).text).split(core.CARET_MARK).join('');
        await navigator.clipboard.write([new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        })]);
      } else {
        await navigator.clipboard.writeText(text);
      }
      toast(s.html ? 'Copied with formatting' : 'Copied to the clipboard');
    } catch (e) {
      toast('Couldn\'t copy: ' + e.message, 'error');
    }
  }

  function previewCtx(realClipboard) {
    return {
      getSnippet: core.makeLookup(data.snippets, data.settings.caseSensitive),
      getClipboard: realClipboard ? () => navigator.clipboard.readText().catch(() => '') : async () => '\u0001clipboard\u0001',
      fieldPreview: (label, mods) => '\u0001field:' + label + (mods.length ? ', ' + mods.join(', ') + ' word' : '') + '\u0001',
      me: data.settings.me || {},
      ...(realClipboard ? {} : {
        mePreview: (key) => '\u0001me:' + key + '\u0001',
        formPreview: (label, type, args) => '\u0001form:' + (type === 'check' ? (args[0] || '').trim() + ' (if ' + label + ' is ticked)' : label + (type === 'choice' ? ': ' + args.filter(Boolean).join(' / ') : '')) + '\u0001',
        previewAll: true,
      }),
      url: 'https://example.com/page?id=42',
      title: 'Example page',
    };
  }

  let previewSeq = 0;
  async function renderPreview(s) {
    const seq = ++previewSeq;
    let html;
    if (s.html) {
      const out = await core.expandBody(s.html, { ...previewCtx(false), html: true });
      if (seq !== previewSeq) return;
      html = rich.sanitize(out.text)
        .replace(/(^|>)([^<]+)/g, (m0, a, txt) => a + txt
          .replace(/%([A-Za-z][\w-]{0,40})%/g, '<mark>%$1%</mark>')
          .replace(/\u0001clipboard\u0001/g, '<mark>(clipboard)</mark>')
        .replace(/\u0001field:([^\u0001]*)\u0001/g, '<mark title="Filled in from the form">($1)</mark>')
        .replace(/\u0001me:([^\u0001]*)\u0001/g, '<mark title="Fill this in at Settings → My info">(my $1)</mark>')
        .replace(/\u0001form:([^\u0001]*)\u0001/g, '<mark class="ask" title="Asked when the snippet expands">[$1]</mark>')
        .split(core.TAB_MARK).join('<mark title="Continues in the next text box">→ next field</mark>')
          .split(core.CARET_MARK).join('<mark title="Cursor">|</mark>'));
    } else {
      const out = await core.expandBody(s.body, previewCtx(false));
      if (seq !== previewSeq) return;
      let text = out.text;
      if (out.caret >= 0) text = text.slice(0, out.caret) + '\u0002' + text.slice(out.caret);
      html = esc(text)
        .replace(/%([A-Za-z][\w-]{0,40})%/g, '<mark>%$1%</mark>')
        .replace(/\u0001clipboard\u0001/g, '<mark>(clipboard)</mark>')
        .replace(/\u0001field:([^\u0001]*)\u0001/g, '<mark title="Filled in from the form">($1)</mark>')
        .replace(/\u0001me:([^\u0001]*)\u0001/g, '<mark title="Fill this in at Settings → My info">(my $1)</mark>')
        .replace(/\u0001form:([^\u0001]*)\u0001/g, '<mark class="ask" title="Asked when the snippet expands">[$1]</mark>')
        .split(core.TAB_MARK).join('<mark title="Continues in the next text box">→ next field</mark>')
        .replace('\u0002', '<mark title="Cursor">|</mark>');
    }
    $('#ed-preview').innerHTML = html || '<span style="color:var(--text-3)">Nothing yet.</span>';
  }

  /* ---------------------------------------------------- date & time picker */

  const DATE_PRESETS = [
    { group: 'Date', fmt: 'dddd, MMMM D, YYYY' },
    { group: 'Date', fmt: 'dddd, MMMM Do, YYYY' },
    { group: 'Date', fmt: 'MMMM D, YYYY' },
    { group: 'Date', fmt: 'MMM D, YYYY' },
    { group: 'Date', fmt: 'ddd, MMM D' },
    { group: 'Date', fmt: 'MMMM Do' },
    { group: 'Date', fmt: 'M/D/YYYY' },
    { group: 'Date', fmt: 'MM/DD/YYYY' },
    { group: 'Date', fmt: 'M/D/YY' },
    { group: 'Date', fmt: 'D/M/YYYY' },
    { group: 'Date', fmt: 'YYYY-MM-DD' },
    { group: 'Date', fmt: 'dddd' },
    { group: 'Date', fmt: 'MMMM YYYY' },
    { group: 'Time', fmt: 'h:mm A' },
    { group: 'Time', fmt: 'h:mm:ss A' },
    { group: 'Time', fmt: 'HH:mm' },
    { group: 'Date and time', fmt: 'dddd, MMMM D, YYYY [at] h:mm A' },
    { group: 'Date and time', fmt: 'M/D/YYYY h:mm A' },
    { group: 'Date and time', fmt: 'YYYY-MM-DD HH:mm' },
  ];

  const PIECES = [
    { label: 'Weekday', tok: 'dddd' }, { label: 'Short weekday', tok: 'ddd' },
    { label: 'Month', tok: 'MMMM' }, { label: 'Short month', tok: 'MMM' }, { label: 'Month number', tok: 'M' }, { label: 'Month 2-digit', tok: 'MM' },
    { label: 'Day', tok: 'D' }, { label: 'Day with th', tok: 'Do' }, { label: 'Day 2-digit', tok: 'DD' },
    { label: 'Year', tok: 'YYYY' }, { label: 'Short year', tok: 'YY' },
    { label: 'Hour (12h)', tok: 'h' }, { label: 'Hour (24h)', tok: 'HH' }, { label: 'Minutes', tok: 'mm' }, { label: 'Seconds', tok: 'ss' },
    { label: 'AM/PM', tok: 'A' }, { label: 'am/pm', tok: 'a' },
  ];

  const WHEN = [
    { v: '', label: 'Now (the moment it expands)' },
    { v: 'tomorrow', label: 'Tomorrow' },
    { v: 'yesterday', label: 'Yesterday' },
    { v: 'in', label: 'Later: in a number of…' },
    { v: 'ago', label: 'Earlier: a number of … ago' },
    { v: 'next', label: 'The next weekday…' },
    { v: 'last', label: 'The last weekday…' },
    { v: 'custom', label: 'Something else (type it)' },
  ];
  const UNITS = [['minutes', 'minutes'], ['hours', 'hours'], ['days', 'days'], ['weeks', 'weeks'], ['months', 'months'], ['years', 'years']];
  const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

  /** {fmt, when} from a date macro's inner text, or null. */
  function parseDateMacro(inner) {
    const m = String(inner).match(/^%d\((.*)\)$/s);
    if (m) {
      const i = m[1].indexOf('|');
      return i < 0 ? { fmt: m[1].trim(), when: '' } : { fmt: m[1].slice(0, i).trim(), when: m[1].slice(i + 1).trim() };
    }
    if (/^%date$/i.test(inner)) return { fmt: 'M/D/YYYY', when: '' };
    if (/^%time$/i.test(inner)) return { fmt: 'h:mm A', when: '' };
    return null;
  }

  function describeDate(d) {
    const sample = core.formatDate(core.shiftDate(new Date(), d.when), d.fmt || 'MMMM D, YYYY');
    return d.when ? `${sample} (${d.when})` : sample;
  }

  /** Splits a "when" text into the picker's fields. */
  function whenFields(when) {
    const w = (when || '').trim().toLowerCase();
    if (!w) return { kind: '' };
    if (w === 'tomorrow' || w === '+1d' || w === '+1 day') return { kind: 'tomorrow' };
    if (w === 'yesterday' || w === '-1d' || w === '-1 day') return { kind: 'yesterday' };
    let m = w.match(/^(?:in\s+|\+\s*)?(\d+)\s*([a-z]+)$/i) || when.trim().match(/^\+\s*(\d+)\s*([A-Za-z]+)$/);
    const unitName = (u) => ({ m: 'minutes', h: 'hours', d: 'days', w: 'weeks', M: 'months', y: 'years' }[u] ||
      (UNITS.find(([k]) => k.startsWith(u.toLowerCase().replace(/s$/, ''))) || [])[0]);
    if (m && !/ago/.test(w)) { const u = unitName(when.trim().match(/[A-Za-z]+$/)[0]); if (u) return { kind: 'in', n: +m[1], unit: u }; }
    m = w.match(/^(?:-\s*)?(\d+)\s*([a-z]+)(?:\s+ago)?$/i);
    if (m && (/ago$/.test(w) || /^-/.test(w))) { const u = unitName(when.trim().match(/([A-Za-z]+)(?:\s+ago)?$/)[1]); if (u) return { kind: 'ago', n: +m[1], unit: u }; }
    m = w.match(/^(next|last)\s+(\w+)$/);
    if (m) { const day = WEEKDAYS.find((x) => x.toLowerCase().startsWith(m[2].slice(0, 3))); if (day) return { kind: m[1], day }; }
    return { kind: 'custom', text: when };
  }

  function whenText(f) {
    switch (f.kind) {
      case 'tomorrow': return 'tomorrow';
      case 'yesterday': return 'yesterday';
      case 'in': return `+${f.n} ${f.unit}`;
      case 'ago': return `${f.n} ${f.unit} ago`;
      case 'next': return `next ${f.day.toLowerCase()}`;
      case 'last': return `last ${f.day.toLowerCase()}`;
      case 'custom': return (f.text || '').trim();
    }
    return '';
  }

  /** The date & time picker. Resolves with a [[%d(...)]] macro, or null. */
  function dateDialog(existing) {
    return new Promise((resolve) => {
      const init = existing || { fmt: 'dddd, MMMM D, YYYY', when: '' };
      const presetIndex = DATE_PRESETS.findIndex((p) => p.fmt === init.fmt);
      const f = whenFields(init.when);
      const state = {
        kind: f.kind || '', n: f.n || 1, unit: f.unit || 'days', day: f.day || 'Monday', text: f.text || '',
        fmt: init.fmt, custom: presetIndex < 0,
      };
      const back = document.createElement('div');
      back.className = 'dlg-backdrop';
      back.innerHTML = `
        <div class="dlg date-dlg" role="dialog" aria-modal="true">
          <div class="dlg-body">
            <div class="dlg-icon">${icon('calendar')}</div>
            <div style="flex:1;min-width:0">
              <h3>${existing ? 'Change date & time' : 'Add date & time'}</h3>
              <p>Filled in with the real date or time each time the snippet expands.</p>

              <div class="dd-section">Which day or time</div>
              <div class="dd-when">
                <select class="input" id="dd-kind">${WHEN.map((w) => `<option value="${w.v}">${esc(w.label)}</option>`).join('')}</select>
                <input class="input tiny" type="number" min="1" max="999" id="dd-n">
                <select class="input" id="dd-unit">${UNITS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
                <select class="input" id="dd-day">${WEEKDAYS.map((d) => `<option>${d}</option>`).join('')}</select>
                <input class="input" id="dd-text" placeholder="e.g. +2 weeks, next friday, 3 days ago">
              </div>

              <div class="dd-section">How it looks</div>
              <div class="dd-presets" id="dd-presets"></div>
              <label class="dd-custom-toggle"><input type="radio" name="dd-style" id="dd-custom-on"> Build my own</label>
              <div class="dd-builder" id="dd-builder">
                <input class="input code" id="dd-fmt" spellcheck="false">
                <div class="dd-pieces" id="dd-pieces"></div>
                <div class="hint">Click pieces to add them. Type any other words, spaces or punctuation you want around them.</div>
              </div>

              <div class="dd-result"><span>It will show</span><b id="dd-preview"></b></div>
            </div>
          </div>
          <div class="dlg-actions">
            <button class="btn" data-a="cancel">Cancel</button>
            <button class="btn primary" data-a="ok">${existing ? 'Update' : 'Add'}</button>
          </div>
        </div>`;
      document.body.appendChild(back);
      const q = (sel) => back.querySelector(sel);

      const whenNow = () => whenText(state);
      const baseDate = () => core.shiftDate(new Date(), whenNow());

      const renderPresets = () => {
        const d = baseDate();
        let lastGroup = '';
        q('#dd-presets').innerHTML = DATE_PRESETS.map((p, i) => {
          const head = p.group !== lastGroup ? `<div class="dd-group">${esc(p.group)}</div>` : '';
          lastGroup = p.group;
          return `${head}<label class="dd-preset ${!state.custom && state.fmt === p.fmt ? 'on' : ''}">
            <input type="radio" name="dd-style" value="${i}" ${!state.custom && state.fmt === p.fmt ? 'checked' : ''}>
            <span>${esc(core.formatDate(d, p.fmt))}</span></label>`;
        }).join('');
        q('#dd-pieces').innerHTML = PIECES.map((p, i) => `<button class="chip" data-p="${i}" title="${esc(p.label)}">${esc(p.label)}: ${esc(core.formatDate(d, p.tok))}</button>`).join('');
      };
      const update = () => {
        const k = state.kind;
        q('#dd-n').hidden = !(k === 'in' || k === 'ago');
        q('#dd-unit').hidden = !(k === 'in' || k === 'ago');
        q('#dd-day').hidden = !(k === 'next' || k === 'last');
        q('#dd-text').hidden = k !== 'custom';
        q('#dd-builder').hidden = !state.custom;
        q('#dd-custom-on').checked = state.custom;
        renderPresets();
        const shown = state.fmt.trim() ? core.formatDate(baseDate(), state.fmt) : '';
        q('#dd-preview').textContent = shown || 'Pick a style';
      };

      q('#dd-kind').value = state.kind;
      q('#dd-n').value = state.n;
      q('#dd-unit').value = state.unit;
      q('#dd-day').value = state.day;
      q('#dd-text').value = state.text;
      q('#dd-fmt').value = state.fmt;

      q('#dd-kind').addEventListener('change', (e) => { state.kind = e.target.value; update(); });
      q('#dd-n').addEventListener('input', (e) => { state.n = Math.max(1, parseInt(e.target.value, 10) || 1); update(); });
      q('#dd-unit').addEventListener('change', (e) => { state.unit = e.target.value; update(); });
      q('#dd-day').addEventListener('change', (e) => { state.day = e.target.value; update(); });
      q('#dd-text').addEventListener('input', (e) => { state.text = e.target.value; update(); });
      q('#dd-presets').addEventListener('change', (e) => {
        const i = +e.target.value;
        state.fmt = DATE_PRESETS[i].fmt;
        state.custom = false;
        q('#dd-fmt').value = state.fmt;
        update();
      });
      q('#dd-custom-on').addEventListener('change', () => { state.custom = true; update(); q('#dd-fmt').focus(); });
      q('#dd-fmt').addEventListener('input', (e) => { state.fmt = e.target.value; update(); });
      q('#dd-pieces').addEventListener('click', (e) => {
        const b = e.target.closest('[data-p]');
        if (!b) return;
        const inp = q('#dd-fmt');
        const tok = PIECES[+b.dataset.p].tok;
        const st = inp.selectionStart ?? inp.value.length;
        const before = inp.value.slice(0, st);
        const add = (before && !/[\s,/\-.:(]$/.test(before) ? ' ' : '') + tok;
        inp.setRangeText(add, st, inp.selectionEnd ?? st, 'end');
        inp.focus();
        state.fmt = inp.value;
        update();
      });

      const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
      const ok = () => {
        if (!state.fmt.trim()) { toast('Pick how the date should look', 'error'); return; }
        const when = whenNow();
        // Words in the custom style that aren't date pieces stay as typed; protect "|" and ")".
        const fmt = state.fmt.replace(/[|)]/g, '');
        close(`[[%d(${fmt}${when ? '|' + when : ''})]]`);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); close(null); }
        if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); ok(); }
      };
      document.addEventListener('keydown', onKey, true);
      back.addEventListener('mousedown', (e) => { if (e.target === back) close(null); });
      q('[data-a="cancel"]').addEventListener('click', () => close(null));
      q('[data-a="ok"]').addEventListener('click', ok);
      update();
      setTimeout(() => q('[data-a="ok"]').focus(), 0);
    });
  }

  /* ------------------------------------------------------------ settings */

  function bindSettings() {
    $('#set-hotkey').addEventListener('change', (e) => { data.settings.hotkey = e.target.value; flush(); renderSide(); });
    // My info
    $('#me-grid').innerHTML = ME_FIELDS.map((f) => `<label class="field"><span>${esc(f.label)}</span><input class="input" data-me="${f.key}" placeholder="${esc(f.ph)}"></label>`).join('');
    $('#me-grid').addEventListener('input', (e) => {
      const k = e.target.dataset.me;
      if (!k) return;
      data.settings.me = { ...(data.settings.me || {}), [k]: e.target.value };
      if (!e.target.value) delete data.settings.me[k];
      // First/last name follow the full name until you change them yourself.
      if (k === 'name') {
        const parts = e.target.value.trim().split(/\s+/);
        ['first', 'last'].forEach((kk, i) => {
          const inp = $(`#me-grid [data-me="${kk}"]`);
          if (inp.dataset.auto !== 'no') {
            const v = i === 0 ? parts[0] || '' : (parts.length > 1 ? parts[parts.length - 1] : '');
            inp.value = v;
            if (v) data.settings.me[kk] = v; else delete data.settings.me[kk];
          }
        });
      } else if (k === 'first' || k === 'last') e.target.dataset.auto = 'no';
      scheduleSave();
    });
    $('#me-custom').addEventListener('input', (e) => {
      const row = e.target.closest('.me-row');
      if (!row) return;
      const oldKey = row.dataset.key;
      const key = core.meKey($('.me-k', row).value);
      const val = $('.me-v', row).value;
      const me = { ...(data.settings.me || {}) };
      if (oldKey) delete me[oldKey];
      if (key) { me[key] = val; row.dataset.key = key; }
      data.settings.me = me;
      scheduleSave();
    });
    $('#me-custom').addEventListener('click', (e) => {
      const b = e.target.closest('[data-del]');
      if (!b) return;
      const row = b.closest('.me-row');
      if (row.dataset.key) delete data.settings.me[row.dataset.key];
      row.remove();
      scheduleSave();
    });
    $('#me-add').addEventListener('click', () => {
      $('#me-custom').insertAdjacentHTML('beforeend', meRow('', ''));
      $('#me-custom .me-row:last-child .me-k').focus();
    });

    // Typing helpers
    $('#set-undo').addEventListener('change', (e) => { data.settings.undoExpand = e.target.checked; flush(); });
    $('#set-hints').addEventListener('change', (e) => { data.settings.inlineHints = e.target.checked; flush(); });
    $('#set-typos').addEventListener('change', (e) => { data.settings.autocorrect = e.target.checked; flush(); renderSettings(); });
    $('#set-builtin').addEventListener('change', (e) => { data.settings.builtInTypos = e.target.checked; flush(); });
    $('#set-sugg').addEventListener('change', (e) => { data.settings.suggestions = e.target.checked; flush(); });
    $('#typo-add').addEventListener('click', () => {
      const w = $('#typo-wrong').value.trim();
      const r = $('#typo-right').value.trim();
      if (!w || !r || /\s/.test(w)) { toast('Type a one-word typo and its fix', 'error'); return; }
      data.settings.typos = [...(data.settings.typos || []).filter(([x]) => x.toLowerCase() !== w.toLowerCase()), [w, r]];
      $('#typo-wrong').value = '';
      $('#typo-right').value = '';
      flush();
      renderSettings();
    });
    $('#typos').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-i]');
      if (!b) return;
      data.settings.typos.splice(+b.dataset.i, 1);
      flush();
      renderSettings();
    });
    $('#forget-noticed').addEventListener('click', async () => {
      const ok = await dialog({ title: 'Forget what SnipHawk noticed?', icon: 'spark', okText: 'Forget', message: 'Clears the sentences it counted and its current suggestions. Your snippets and usage counts stay.' });
      if (!ok) return;
      await store.clearNoticed();
      chrome.runtime.sendMessage({ type: 'suggestionsSeen' });
      toast('Cleared');
      renderInsights();
    });

    $('#set-picker').addEventListener('change', (e) => {
      if (e.target.value && e.target.value === data.settings.hotkey) toast('That is also your expansion hotkey: the picker opens when there is no abbreviation before the cursor.');
      data.settings.pickerHotkey = e.target.value;
      flush();
    });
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
    const me = st.me || {};
    $$('#me-grid [data-me]').forEach((inp) => { if (document.activeElement !== inp) inp.value = me[inp.dataset.me] || ''; });
    if (!$('#me-custom').contains(document.activeElement)) {
      $('#me-custom').innerHTML = Object.keys(me).filter((k) => !ME_FIELDS.some((f) => f.key === k)).map((k) => meRow(k, me[k])).join('');
    }
    $('#set-undo').checked = st.undoExpand !== false;
    $('#set-hints').checked = st.inlineHints !== false;
    $('#set-typos').checked = st.autocorrect !== false;
    $('#set-builtin').checked = st.builtInTypos !== false;
    $('#set-sugg').checked = st.suggestions !== false;
    $('#typo-sub').hidden = st.autocorrect === false;
    $('#typo-own').hidden = st.autocorrect === false;
    $('#typo-count').textContent = Object.keys(core.TYPOS).length + ' common typos and missing apostrophes (dont → don\'t).';
    $('#typos').innerHTML = (st.typos || []).map(([w, r], i) =>
      `<span class="pair">${esc(w)} → ${esc(r)}<button data-i="${i}" title="Remove">${icon('x')}</button></span>`).join('') ||
      '<span class="hint">None yet.</span>';
    $('#set-picker').value = st.pickerHotkey || '';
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
    $('#import-pack').addEventListener('click', () => $('#import-file').click());
    $('#stats-reset').addEventListener('click', async () => {
      const ok = await dialog({ title: 'Reset the counts?', danger: true, okText: 'Reset', message: 'Usage counts and time saved start again from zero. Your snippets aren\'t touched.' });
      if (!ok) return;
      await store.resetStats();
      renderInsights();
      toast('Counts reset');
    });
    $('#import-file').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const raw = await file.text();
      try {
        const j = JSON.parse(raw);
        if (j && j.type === 'sniphawk-pack') { await importPack(j); return; }
      } catch (err) {
        if (!/^Unexpected|JSON/.test(err.message)) {
          dialog({ title: 'That pack can\'t be added', danger: true, message: err.message, buttons: [{ text: 'OK', value: true, primary: true }] });
          return;
        }
      }
      let parsed;
      try { parsed = parseBackup(raw); } catch (err) {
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
          const isHtml = /<[a-z][\s\S]*>/i.test(node.body);
          const clean = isHtml ? rich.sanitize(node.body) : '';
          const snip = { id: store.uid(), name: node.name.replace(/\s+/g, ''), body: isHtml ? rich.htmlToText(clean) : node.body, folderId, updated: Date.now() };
          if (isHtml && rich.hasFormatting(clean)) snip.html = clean;
          snippets.push(snip);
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
      return `<h2>${esc(f.name)}</h2><table>${list.map((s) => `<tr><td class="a">${esc(s.name)}</td><td>${s.html ? rich.sanitize(s.html) : esc(s.body)}</td></tr>`).join('')}</table>`;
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

  function meRow(k, v) {
    return `<div class="me-row" data-key="${esc(k)}"><input class="input me-k" placeholder="Name, e.g. extension" value="${esc(k)}">
      <input class="input me-v" placeholder="Value" value="${esc(v)}"><button class="btn sm icon ghost" data-del title="Remove">${icon('x')}</button></div>`;
  }

  /* ------------------------------------------------------------ insights */

  const CHARS_PER_MIN = 200; // about 40 words a minute
  function timeText(chars) {
    const min = chars / CHARS_PER_MIN;
    if (min < 1) return Math.round(min * 60) + ' sec';
    if (min < 90) return Math.round(min) + ' min';
    const h = min / 60;
    return (h < 10 ? h.toFixed(1) : Math.round(h)) + ' hr';
  }
  function agoText(t) {
    if (!t) return 'never';
    const d = Math.floor((Date.now() - t) / 86400000);
    return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d + ' days ago';
  }

  async function renderInsights() {
    const st = await store.stats();
    const sugg = await store.suggestions();
    const byId = new Map(data.snippets.map((x) => [x.id, x]));
    const rows = Object.entries(st.snippets || {}).filter(([id]) => byId.has(id)).map(([id, v]) => ({ s: byId.get(id), ...v }));
    const totalSaved = rows.reduce((a, r) => a + r.saved, 0);
    const totalUses = rows.reduce((a, r) => a + r.uses, 0);
    const days = st.days || {};
    const dayKey = (d) => core.formatDate(d, 'YYYY-MM-DD');
    const last30 = [];
    for (let i = 29; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); const k = dayKey(d); last30.push({ d, ...(days[k] || { uses: 0, saved: 0 }) }); }
    const week = last30.slice(-7).reduce((a, x) => ({ uses: a.uses + x.uses, saved: a.saved + x.saved }), { uses: 0, saved: 0 });
    const max = Math.max(1, ...last30.map((x) => x.saved));
    const W = 620; const H = 120; const bw = W / 30;
    const bars = last30.map((x, i) => {
      const h = Math.max(x.saved ? 3 : 0, (x.saved / max) * (H - 20));
      return `<rect x="${(i * bw + 2).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${(bw - 4).toFixed(1)}" height="${h.toFixed(1)}" rx="3"><title>${esc(core.formatDate(x.d, 'ddd, MMM D'))}: ${x.uses} snippets, ${timeText(x.saved)} saved</title></rect>`;
    }).join('');
    const top = rows.sort((a, b) => b.uses - a.uses).slice(0, 10);
    const now = Date.now();
    const quiet = data.snippets.filter((x) => { const r = (st.snippets || {})[x.id]; return !r || now - r.last > 60 * 86400000; }).slice(0, 12);
    const lk = core.makeLookup(data.snippets, data.settings.caseSensitive);
    const since = st.since ? core.formatDate(new Date(st.since), 'MMMM D, YYYY') : '';

    $('#insights').innerHTML = `
      <div class="stat-tiles">
        <div class="stat"><span>Time saved</span><b>${timeText(totalSaved)}</b><small>${since ? 'since ' + esc(since) : 'so far'}</small></div>
        <div class="stat"><span>This week</span><b>${timeText(week.saved)}</b><small>${week.uses} snippet${week.uses === 1 ? '' : 's'} used</small></div>
        <div class="stat"><span>Snippets used</span><b>${totalUses.toLocaleString()}</b><small>${totalSaved.toLocaleString()} keystrokes saved</small></div>
        <div class="stat"><span>Typos fixed</span><b>${(st.typos || 0).toLocaleString()}</b><small>${data.settings.autocorrect === false ? 'Typo fixer is off' : 'as you typed'}</small></div>
      </div>
      <div class="card"><h2>${icon('chart')}Time saved, last 30 days</h2>
        <svg class="bars" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Time saved per day">${bars}</svg>
        <div class="bars-axis"><span>${esc(core.formatDate(last30[0].d, 'MMM D'))}</span><span>Today</span></div>
      </div>
      ${sugg.length ? `<div class="card"><h2>${icon('spark')}Suggested snippets</h2>
        <p class="hint" style="margin-top:-4px">Sentences you've typed several times. Make one a snippet and type it in a keystroke next time.</p>
        <div class="sugg">${sugg.map((x) => `<div class="sugg-item" data-h="${esc(x.hash)}">
          <div class="sugg-text">“${esc(x.text)}”<small>Typed ${x.count} times · last ${agoText(x.last)}</small></div>
          <button class="btn sm primary" data-act="make">${icon('plus')}Make a snippet</button>
          <button class="btn sm ghost" data-act="dismiss">Not useful</button></div>`).join('')}</div></div>` :
        `<div class="card"><h2>${icon('spark')}Suggested snippets</h2><p class="hint">${data.settings.suggestions === false ? 'Smart suggestions are off (Settings → Typing helpers).' : 'Nothing yet. When you type the same sentence a few times, it shows up here.'}</p></div>`}
      <div class="ins-grid">
        <div class="card"><h2>${icon('snippets')}Most used</h2>
          ${top.length ? `<table class="tbl"><tr><th>Snippet</th><th>Used</th><th>Saved</th><th>Last</th></tr>${top.map((r) => `<tr data-open="${esc(r.s.id)}"><td><code>${esc(r.s.name)}</code></td><td>${r.uses}</td><td>${timeText(r.saved)}</td><td>${agoText(r.last)}</td></tr>`).join('')}</table>` : '<p class="hint">Use a snippet and it shows up here.</p>'}
        </div>
        <div class="card"><h2>${icon('history')}Not used lately</h2>
          <p class="hint" style="margin-top:-4px">Not used in 60 days, or never. Worth a tidy-up?</p>
          ${quiet.length ? `<div class="quiet">${quiet.map((x) => `<button class="quiet-item" data-open="${esc(x.id)}"><code>${esc(x.name)}</code><span>${esc(core.humanize(x.body, lk).slice(0, 60))}</span><small>${agoText(((st.snippets || {})[x.id] || {}).last)}</small></button>`).join('')}</div>` : '<p class="hint">Every snippet has been used recently.</p>'}
        </div>
      </div>`;

    $$('#insights [data-open]').forEach((el) => el.addEventListener('click', () => {
      selectedId = el.dataset.open;
      folderFilter = 'all';
      showView('snippets');
      renderFolders(); renderList(); renderEditor();
    }));
    $$('#insights .sugg-item').forEach((row) => {
      const h = row.dataset.h;
      const item = sugg.find((x) => x.hash === h);
      row.querySelector('[data-act=make]').addEventListener('click', async () => {
        await store.dismissSuggestion(h);
        await newSnippet(item.text);
        toast('Now give it a short abbreviation');
      });
      row.querySelector('[data-act=dismiss]').addEventListener('click', async () => {
        await store.dismissSuggestion(h);
        renderInsights();
      });
    });
    chrome.runtime.sendMessage({ type: 'suggestionsSeen' }, () => void chrome.runtime.lastError);
    $('#nav-sugg').hidden = true;
  }

  async function updateNavSuggestions() {
    const sugg = await store.suggestions();
    const n = sugg.filter((x) => !x.seen).length;
    $('#nav-sugg').hidden = !n;
    $('#nav-sugg').textContent = n;
  }

  /* --------------------------------------------------------------- packs */

  const packSig = (x) => core.hash(JSON.stringify([x.name, x.body, x.html || '', x.variants || []]));

  async function exportPack(folderId) {
    const f = data.folders.find((x) => x.id === folderId);
    const list = data.snippets.filter((x) => x.folderId === folderId);
    if (!list.length) { toast('That folder is empty', 'error'); return; }
    const mine = f.pack && f.pack.mine;
    const name = await dialog({
      title: `Share “${f.name}” as a pack`, icon: 'package', okText: 'Download pack',
      message: `${list.length} snippet${list.length === 1 ? '' : 's'}. Send the file to teammates; they add it in Backup & restore → Add a snippet pack. Share it again after changes and their copies update, keeping anything they changed themselves.${mine ? ` This will be version ${(f.pack.version || 1) + 1}.` : ''}`,
      input: { label: 'Pack name', value: f.pack ? f.pack.name : f.name, validate: (v) => !v ? 'Give the pack a name.' : null },
    });
    if (!name) return;
    const pack = {
      id: f.pack && f.pack.id ? f.pack.id : 'pk_' + store.uid(),
      name,
      version: mine ? (f.pack.version || 1) + 1 : (f.pack && f.pack.version ? f.pack.version + 1 : 1),
      author: (data.settings.me || {}).name || '',
      updated: new Date().toISOString(),
    };
    f.pack = { ...pack, mine: true };
    await flush();
    const file = {
      app: 'SnipHawk', type: 'sniphawk-pack', pack,
      snippets: list.map((x) => {
        const o = { key: x.pack && x.pack.key ? x.pack.key : x.id, name: x.name, body: x.body };
        if (x.html) o.html = x.html;
        if (x.variants) o.variants = x.variants;
        if (x.activeFrom) o.activeFrom = x.activeFrom;
        if (x.activeTo) o.activeTo = x.activeTo;
        if (x.activeYearly) o.activeYearly = true;
        return o;
      }),
    };
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${name.replace(/[\\/:*?"<>|]+/g, '-')} (SnipHawk pack v${pack.version}).json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    renderFolders();
    toast(`Pack v${pack.version} downloaded`);
  }

  async function importPack(file) {
    const p = file.pack || {};
    if (!p.id || !Array.isArray(file.snippets)) throw new Error('This pack file is incomplete.');
    let folder = data.folders.find((x) => x.pack && x.pack.id === p.id);
    const isUpdate = !!folder;
    if (folder && folder.pack.version >= p.version && !folder.pack.mine) {
      const again = await dialog({ title: 'You already have this version', icon: 'package', okText: 'Add again anyway', message: `“${p.name}” version ${folder.pack.version} is already added.` });
      if (!again) return;
    }
    if (!folder) {
      folder = { id: 'f_' + store.uid(), name: p.name || 'Snippet pack' };
      data.folders.push(folder);
    }
    folder.pack = { id: p.id, name: p.name, version: p.version || 1, author: p.author || '', updated: p.updated || '', mine: !!(folder.pack && folder.pack.mine) };
    let added = 0, updated = 0, kept = 0;
    const clashes = [];
    for (const ps of file.snippets) {
      if (!ps || typeof ps.name !== 'string') continue;
      const incoming = store.normalize({ snippets: [ps] }).snippets[0];
      delete incoming.id;
      const sig = packSig(incoming);
      const existing = data.snippets.find((x) => x.pack && x.pack.id === p.id && x.pack.key === ps.key);
      if (!existing) {
        if (data.snippets.some((x) => x.name.toLowerCase() === incoming.name.toLowerCase())) clashes.push(incoming.name);
        data.snippets.push({ ...incoming, id: store.uid(), folderId: folder.id, updated: Date.now(), pack: { id: p.id, key: ps.key, base: sig } });
        added++;
      } else if (packSig(existing) === existing.pack.base) {
        if (existing.pack.base !== sig) {
          Object.assign(existing, { name: incoming.name, body: incoming.body, updated: Date.now() });
          ['html', 'variants', 'activeFrom', 'activeTo', 'activeYearly'].forEach((k) => { if (incoming[k] !== undefined) existing[k] = incoming[k]; else delete existing[k]; });
          existing.pack = { ...existing.pack, base: sig };
          updated++;
        }
      } else {
        kept++;
      }
    }
    await flush(`Before adding pack ${p.name}`);
    folderFilter = folder.id;
    renderAll();
    showView('snippets');
    const parts = [];
    if (added) parts.push(`${added} added`);
    if (updated) parts.push(`${updated} updated`);
    if (kept) parts.push(`${kept} kept as you changed them`);
    dialog({
      title: `${isUpdate ? 'Updated' : 'Added'} “${p.name}” v${p.version || 1}`, icon: 'package',
      message: (parts.join(', ') || 'Nothing changed') + '.' + (clashes.length ? ` Heads up: you already had snippets named ${clashes.slice(0, 5).join(', ')}, so only one of each will expand.` : ''),
      buttons: [{ text: 'OK', value: true, primary: true }],
    });
  }

  /** A folder of ready-made ServiceNow snippets to start from. */
  async function addServiceNowStarter() {
    let folder = data.folders.find((f) => f.name === 'ServiceNow');
    if (!folder) { folder = { id: 'f_' + store.uid(), name: 'ServiceNow' }; data.folders.push(folder); }
    const starter = [
      ['snack', 'Hi [[%field(Caller|first)]],\n\nThank you for contacting the Service Desk. I\'ve received [[%field(Number)]] and I\'m looking into it now. I\'ll update you by [[%d(h:mm A|+4 hours)]].\n\nThanks,\n%your-name%'],
      ['snres', 'Hi [[%field(Caller|first)]],\n\nI\'m resolving [[%field(Number)]]: %what-was-done%.\n\nIf the problem comes back, just reply to this message and the ticket will reopen.\n\nThanks,\n%your-name%'],
      ['snfu', 'Hi [[%field(Caller|first)]], following up on [[%field(Number)]] ([[%field(Short description)]]). %question%'],
      ['sncall', '[[%d(M/D/YYYY h:mm A)]] – Spoke with [[%field(Caller)]]: %summary%'],
      ['snvm', '[[%d(M/D/YYYY h:mm A)]] – Called [[%field(Caller)]] and left a voicemail asking them to call back about [[%field(Number)]].'],
      ['snpw', 'Password reset[[%tab]][[%field(Caller)]] asked for a password reset. Identity checked by %how%. Password reset and the user was told how to sign in.'],
      ['sn3', 'Hi [[%field(Caller|first)]],\n\nWe haven\'t heard back about [[%field(Number)]], so we\'ll close it in 3 days, on [[%d(dddd, MMMM D|+3 days)]]. Reply any time before then if you still need help.\n\nThanks,\n%your-name%'],
    ];
    let added = 0;
    for (const [name, body] of starter) {
      if (data.snippets.some((x) => x.name.toLowerCase() === name)) continue;
      data.snippets.push({ id: store.uid(), name, body, folderId: folder.id, updated: Date.now() });
      added++;
    }
    await flush('Before adding ServiceNow starter snippets');
    folderFilter = folder.id;
    selectedId = (data.snippets.find((x) => x.folderId === folder.id) || {}).id || null;
    renderAll();
    showView('snippets');
    toast(added ? `Added ${added} ServiceNow snippets` : 'You already have them');
  }

  function renderHelp() {
    const row = (a, b) => `<tr><td><code>${esc(a)}</code></td><td>${b}</td></tr>`;
    $('#help').innerHTML = `
      <div class="card"><h2>${icon('keyboard')}Using snippets</h2>
        <p>Type an abbreviation (like <code>brb</code>) in any text box, then press <kbd class="hk">${esc(data.settings.hotkey)}</kbd>. You can also right-click a text box and choose <i>SnipHawk: insert a snippet</i>, or click the SnipHawk toolbar button.</p>
        <p>In the address bar, type <kbd>sh</kbd>, a space, then text with abbreviations. Press Enter to expand them and search (or open the address).</p></div>
      <div class="card"><h2>${icon('layers')}ServiceNow and other work tools</h2>
        <p>SnipHawk works right in the page, the same as your typing, so it needs no app, connection or permission from your company's ServiceNow. It works in classic forms, Service Operations Workspace and other workspaces, work notes and comments, and the email and knowledge editors.</p>
        <table>
          ${row('[[%field(Caller)]]', 'Fills in a field from the record on screen, by its name as you see it: Caller, Number, Short description, Assignment group, Category… Use the <b>Form field</b> button.')}
          ${row('[[%field(Caller|first)]]', 'Just part of it: <code>first</code> or <code>last</code> word (first or last name), <code>upper</code>, <code>lower</code> or <code>title</code> case')}
          ${row('[[%tab]]', 'Jumps to the next text box and keeps typing there, to fill several fields at once (for example Short description, then Description). Use the <b>Next field</b> button.')}
          ${row(data.settings.pickerHotkey || 'Ctrl+Shift+Space', 'Opens a searchable list of your snippets at the cursor, for when you can\'t remember an abbreviation')}
        </table>
        <p style="margin-top:12px">Work notes and comments are plain text, so formatted snippets go in as words there. Email and knowledge articles keep the formatting.</p>
        <button class="btn" id="sn-starter">${icon('plus')}Add ServiceNow starter snippets</button></div>
      <div class="card"><h2>${icon('form')}Fill-in forms</h2>
        <p>A snippet can ask questions before it goes in. Use <b>Fill-in field</b> in the editor, or write them yourself:</p>
        <table>
          ${row('[[%input(Ticket number)]]', 'A text box. Add a starting answer: <code>[[%input(Name|there)]]</code>')}
          ${row('[[%paragraph(Details)]]', 'A bigger box for several lines')}
          ${row('[[%choice(Priority|Low|Medium|High)]]', 'A dropdown; the first choice is picked to start')}
          ${row('[[%check(Urgent| (urgent))]]', 'A checkbox that adds the words after | when ticked')}
          ${row('[[%if(Urgent)]]…[[%endif]]', 'A section that only appears when the Urgent box is ticked. Also <code>[[%if(Priority=High)]]</code>, and <code>[[%else]]</code> for the other case')}
        </table>
        <p style="margin-top:10px">Using the same question twice fills in the same answer in both places. Ctrl+Enter inserts, Esc cancels and leaves your abbreviation.</p></div>
      <div class="card"><h2>${icon('wand')}Typing helpers</h2>
        <p><b>Undo:</b> press Backspace right after a snippet expands to get your abbreviation back. <b>Suggestions:</b> start typing an abbreviation and matching snippets show under the cursor; Tab takes the first. <b>Typo fixer:</b> common typos are fixed when you finish a word, plus your own list. <b>Tips:</b> if you type out a snippet's text by hand, SnipHawk reminds you of its abbreviation. All of these can be switched off in Settings.</p></div>
      <div class="card"><h2>${icon('globe')}Site versions and seasonal snippets</h2>
        <p>Under the editor, <b>Add a site version</b> gives an abbreviation different text on certain sites. <b>Only works between dates</b> turns a snippet on just for a while, optionally every year, like a holiday out-of-office note. <b>History</b> shows earlier versions of a snippet so you can bring one back.</p></div>
      <div class="card"><h2>${icon('package')}Sharing snippet packs</h2>
        <p>Hover a folder and click ${icon('share')} to download it as a pack file. Teammates add it in <b>Backup &amp; restore → Add a snippet pack</b>. When you share an updated pack, their copies update too, except snippets they've changed themselves. Snippets that use <code>[[%me(…)]]</code> fill in each person's own details.</p></div>
      <div class="card"><h2>${icon('edit')}Formatted text</h2>
        <p>Switch a snippet to <b>Formatted text</b> to give it fonts, sizes, colors, bold, links, pictures, lists and alignment, like an email signature. Pasting from Outlook, Word or Gmail keeps the look, and <b>HTML</b> lets you edit the code directly.</p>
        <p>In Gmail, Outlook on the web and other places that allow formatting, it goes in exactly as designed. In plain text boxes you get the words only.</p></div>
      <div class="card"><h2>${icon('calendar')}Dates and times</h2>
        <p>Click <b>Date &amp; time</b> in the editor and pick the day (today, tomorrow, in 3 days, next Friday…) and how it looks from examples. To change one later, click inside it in your text and choose <b>Edit</b>.</p></div>
      <div class="card"><h2>${icon('braces')}Placeholders</h2>
        <p>Write <code>%name%</code> (letters, numbers, - or _) anywhere in a snippet. After it expands, the first placeholder is selected so you can type over it. Press <kbd>Tab</kbd> to jump to the next one.</p></div>
      <div class="card"><h2>${icon('snippets')}Macros</h2><table>
        <tr><th>Write</th><th>Becomes</th></tr>
        ${row('[[%p]]', 'What you last copied (the clipboard)')}
        ${row('[[%c]]', 'Where the cursor ends up after expanding')}
        ${row('[[=brb]] or [[%s(brb)]]', 'The text of another snippet')}
        ${row('[[%d(MMMM D, YYYY)]]', 'Today\'s date in any format (tokens below)')}
        ${row('[[%d(MMM D|in 3 days)]]', 'A date or time relative to now. After the <code>|</code> write words like <code>tomorrow</code>, <code>yesterday</code>, <code>in 3 days</code>, <code>2 weeks ago</code>, <code>+1 month</code>, <code>next week</code>, <code>next friday</code> or <code>last monday</code>. Short forms work too: <code>+3d -2h</code>')}
        ${row('[[%date]]  [[%time]]', 'Today\'s date and the time, in your computer\'s format')}
        ${row('[[%day]]  [[%month]]  [[%year]]', 'Weekday name, month name, year')}
        ${row('[[%version]]', 'Your browser and its version')}
        ${row('[[%url]] or [[%u]]', 'The address of the current page')}
        ${row('[[%u(host)]]', 'Part of the address: host, path, q (query string), hash, protocol, origin, or param:name for one value')}
        ${row('[[%title]]  [[%domain]]', 'The current page\'s title and domain')}
        ${row('[[ 2*21 =]]', 'Math, worked out when the snippet expands')}
        ${row('[[%greeting]]', 'Good morning, Good afternoon or Good evening, by the time of day')}
        ${row('[[%me(phone)]]', 'Your details from Settings → My info: name, first, last, title, email, phone, team, company, or your own. Add <code>|first</code> etc. for part of it')}
        ${row('[[%pick]]A[[%or]]B[[%endpick]]', 'Picks one wording at random (Mix it up)')}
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
        ${row('[text]', 'Words are kept as typed (\u201cDue D\u201d gives \u201cDue 30\u201d). To keep a word that is made only of these letters, like \u201cA\u201d, put it in brackets: [A] MMM D')}
      </table></div>
      <div class="card"><h2>${icon('calc')}Math anywhere</h2>
        <p>Type <code>[[15% of 600]]</code> and press <kbd>=</kbd>, or type <code>[[ 15% of 600 =]]</code>. The brackets turn into the answer (90). Works with <code>+ - * / ^ ( )</code>, <code>%</code> and <code>of</code>.</p></div>
      <div class="card"><h2>${icon('alert')}Where SnipHawk can't type</h2>
        <p>Password, email and number boxes don't allow it, and some editors that draw their own text (like Google Docs pages) ignore it. Code editors on sites like GitHub keep their own bracket handling, so auto-close pairs are skipped there.</p></div>`;
    $('#sn-starter').addEventListener('click', addServiceNowStarter);
  }

  boot();
})();
