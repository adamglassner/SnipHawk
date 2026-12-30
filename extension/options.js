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
  let pinUnlocked = false; // private snippets are shown after entering the PIN (until this page closes)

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
      const fresh = pending && Date.now() - pending.time < 60000;
      await newSnippet(fresh ? pending.body : '', fresh ? pending.name : undefined, fresh ? pending.tags : undefined, fresh ? pending.html : '');
      if (fresh && pending.from === 'Claude') toast('Saved from Claude. Give it an abbreviation' + (pending.template ? ', and pick what to swap for fill-ins.' : '.'));
      if (fresh && pending.template) showTemplateBar(false);
      history.replaceState(null, '', location.pathname);
    } else if (['settings', 'blocklist', 'backup', 'help', 'about', 'insights', 'cheat'].includes(hash)) {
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
    if (v === 'backup') { renderRevisions(); renderBackupInfo(); }
    if (v === 'insights') renderInsights();
    if (v === 'settings') renderSettings();
    if (v === 'cheat') renderCheat();
    if (v === 'tools') renderTools();
  }

  function renderSide() {
    document.body.classList.toggle('privacy', !!data.settings.privacyMode);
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

  /** A folder and every folder inside it. */
  function folderAndChildren(id) {
    const ids = new Set([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of data.folders) if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) { ids.add(f.id); grew = true; }
    }
    return ids;
  }

  /** Folders in tree order with their depth: [{ f, depth }]. */
  function folderTree() {
    const out = [];
    const kids = (pid) => data.folders.filter((f) => (f.parentId || null) === pid).sort((a, b) => a.name.localeCompare(b.name));
    const walk = (pid, depth) => {
      for (const f of kids(pid)) {
        out.push({ f, depth, hasKids: data.folders.some((x) => x.parentId === f.id) });
        if (!f.collapsed) walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }

  /** Private snippets show dots instead of text until you enter your PIN. */
  const hidden = (s) => !!(s && s.private && data.settings.pinHash && !pinUnlocked);

  function allTags() {
    const m = new Map();
    data.snippets.forEach((s) => (s.tags || []).forEach((t) => m.set(t, (m.get(t) || 0) + 1)));
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }

  function renderFolders() {
    const count = (fn) => data.snippets.filter(fn).length;
    const favs = count((s) => s.favorite);
    const rows = [
      `<div class="folder ${folderFilter === 'all' ? 'on' : ''}" data-f="all">${icon('all')}<span class="name">All snippets</span><span class="n">${data.snippets.length}</span></div>`,
      favs ? `<div class="folder ${folderFilter === 'fav' ? 'on' : ''}" data-f="fav">${icon('star')}<span class="name">Favorites</span><span class="n">${favs}</span></div>` : '',
      `<div class="folder ${folderFilter === 'none' ? 'on' : ''}" data-f="none">${icon('snippets')}<span class="name">Not in a folder</span><span class="n">${count((s) => !s.folderId)}</span></div>`,
      `<div class="label">Folders</div>`,
    ];
    for (const { f, depth, hasKids } of folderTree()) {
      rows.push(`<div class="folder ${folderFilter === f.id ? 'on' : ''}" data-f="${esc(f.id)}" style="padding-left:${10 + depth * 14}px">
        ${hasKids ? `<button class="twisty" data-act="toggle" title="${f.collapsed ? 'Show' : 'Hide'} folders inside">${f.collapsed ? '▸' : '▾'}</button>` : ''}${icon('folder')}
        <span class="name">${esc(f.name)}${f.pack ? `<span class="ftag" title="${esc(f.pack.url ? 'Updates from a link' : f.pack.mine ? 'You shared this pack' : 'Pack' + (f.pack.author ? ' from ' + f.pack.author : ''))}">${f.pack.url ? '↻ ' : ''}v${f.pack.version || 1}</span>` : ''}</span><span class="n">${count((s) => s.folderId === f.id)}</span>
        <span class="acts"><button data-act="menu" title="Folder options">${icon('more')}</button></span></div>`);
    }
    if (!data.folders.length) rows.push('<div class="hint" style="padding:4px 10px">No folders yet.</div>');
    const tags = allTags();
    if (tags.length) {
      rows.push('<div class="label">Tags</div>');
      tags.forEach(([t, n]) => rows.push(`<div class="folder ${folderFilter === 'tag:' + t ? 'on' : ''}" data-f="tag:${esc(t)}"><span class="hash">#</span><span class="name">${esc(t)}</span><span class="n">${n}</span></div>`));
    }
    $('#folders').innerHTML = rows.join('');
  }

  async function folderMenu(id) {
    const f = data.folders.find((x) => x.id === id);
    const act = await ui.listDialog({
      title: f.name, icon: 'folder',
      items: [
        { label: 'Rename', value: 'rename' },
        { label: 'New folder inside', value: 'child' },
        { label: 'Move into another folder…', value: 'move' },
        { label: 'Show first on certain sites…', sub: f.sites ? 'Now: ' + f.sites : 'Its snippets come first in the picker on those sites', value: 'sites' },
        { label: 'Share as a pack', sub: 'Download a file teammates can add (includes folders inside)', value: 'pack' },
        f.pack && f.pack.url ? { label: 'Check for pack updates now', sub: f.pack.url, value: 'check' } : null,
        { label: 'Delete folder', value: 'delete' },
      ].filter(Boolean),
    });
    if (act === 'rename') return renameFolder(id);
    if (act === 'delete') return deleteFolder(id);
    if (act === 'pack') return exportPack(id);
    if (act === 'check') return checkPackNow(id);
    if (act === 'child') return createFolder(id);
    if (act === 'sites') {
      const v = await dialog({
        title: `Show “${f.name}” first on…`, icon: 'globe', okText: 'Save',
        message: 'On these sites, this folder\'s snippets come first in the picker and in suggestions. Leave empty for none.',
        input: { label: 'Sites (separate with commas)', value: f.sites || '', placeholder: 'service-now.com', validate: () => null },
      });
      if (v === null) return;
      if (v) f.sites = v.replace(/https?:\/\//gi, ''); else delete f.sites;
      await flush();
      renderFolders();
      return;
    }
    if (act === 'move') {
      const banned = folderAndChildren(id);
      const target = await ui.listDialog({
        title: `Move “${f.name}” into…`, icon: 'folder',
        items: [{ label: 'Top level (not inside a folder)', value: '\u0000top' },
          ...folderTree().filter(({ f: x }) => !banned.has(x.id)).map(({ f: x, depth }) => ({ label: ' '.repeat(depth) + x.name, value: x.id }))],
      });
      if (!target) return;
      if (target === '\u0000top') delete f.parentId; else f.parentId = target;
      if (f.parentId) { const p = data.folders.find((x) => x.id === f.parentId); if (p) delete p.collapsed; }
      await flush();
      renderFolders();
    }
  }

  async function createFolder(parentId) {
    const name = await dialog({
      title: parentId ? `New folder inside “${folderName(parentId)}”` : 'New folder', icon: 'folderPlus', okText: 'Create',
      input: { label: 'Folder name', placeholder: 'e.g. Work replies', validate: (v) => !v ? 'Give the folder a name.' : null },
    });
    if (!name) return;
    const f = { id: 'f_' + store.uid(), name };
    if (parentId) { f.parentId = parentId; const p = data.folders.find((x) => x.id === parentId); if (p) delete p.collapsed; }
    data.folders.push(f);
    folderFilter = f.id;
    await flush();
    renderFolders(); renderList();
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
    const kids = data.folders.filter((x) => x.parentId === id);
    const where = f.parentId ? `“${folderName(f.parentId)}”` : 'the top level';
    const choice = await dialog({
      title: `Delete “${f.name}”?`, danger: true,
      message: (inside.length ? `It has ${inside.length} snippet${inside.length > 1 ? 's' : ''}. You can keep them (they move to ${where}) or delete them too.` : 'The folder has no snippets.') +
        (kids.length ? ` Folders inside it move to ${where}.` : ''),
      buttons: inside.length ? [
        { text: 'Cancel', value: null },
        { text: 'Delete folder and snippets', value: 'all', danger: false },
        { text: 'Delete folder, keep snippets', value: 'keep', primary: true },
      ] : [{ text: 'Cancel', value: null }, { text: 'Delete', value: 'keep', danger: true }],
    });
    if (!choice) return;
    if (choice === 'all') data.snippets = data.snippets.filter((s) => s.folderId !== id);
    else inside.forEach((s) => { s.folderId = f.parentId || null; });
    kids.forEach((k) => { if (f.parentId) k.parentId = f.parentId; else delete k.parentId; });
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
    $('#new-folder').addEventListener('click', () => createFolder(null));
    $('#folders').addEventListener('click', async (e) => {
      const row = e.target.closest('.folder');
      if (!row) return;
      const act = e.target.closest('[data-act]');
      if (act) {
        e.stopPropagation();
        if (act.dataset.act === 'toggle') {
          const f = data.folders.find((x) => x.id === row.dataset.f);
          if (f.collapsed) delete f.collapsed; else f.collapsed = true;
          await flush();
          renderFolders();
          return;
        }
        folderMenu(row.dataset.f);
        return;
      }
      folderFilter = row.dataset.f;
      renderFolders();
      renderList();
    });
    // Drag snippets onto folders.
    $('#folders').addEventListener('dragover', (e) => {
      const row = e.target.closest('.folder');
      if (!row || ['all', 'fav'].includes(row.dataset.f) || row.dataset.f.startsWith('tag:')) return;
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
    $('#list').addEventListener('click', async (e) => {
      const star = e.target.closest('.star');
      const item = e.target.closest('.item');
      if (!item) return;
      if (star) {
        e.stopPropagation();
        const s = data.snippets.find((x) => x.id === item.dataset.id);
        if (s.favorite) delete s.favorite; else s.favorite = true;
        await flush();
        renderFolders(); renderList(); if (s.id === selectedId) renderEditor();
        return;
      }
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
    let inFolder;
    if (folderFilter === 'all') inFolder = () => true;
    else if (folderFilter === 'none') inFolder = (s) => !s.folderId;
    else if (folderFilter === 'fav') inFolder = (s) => s.favorite;
    else if (folderFilter.startsWith('tag:')) { const t = folderFilter.slice(4); inFolder = (s) => (s.tags || []).includes(t); }
    else { const ids = folderAndChildren(folderFilter); inFolder = (s) => ids.has(s.folderId); }
    return data.snippets
      .filter(inFolder)
      .filter((s) => !query || s.name.toLowerCase().includes(query) || (!hidden(s) && s.body.toLowerCase().includes(query)) ||
        (s.tags || []).some((t) => t.toLowerCase().includes(query)) || (s.note || '').toLowerCase().includes(query))
      .sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  function renderList() {
    const items = visibleSnippets();
    if (!items.length) {
      $('#list').innerHTML = `<div class="empty">${icon('snippets')}<b>${query ? 'No matches' : 'No snippets here'}</b>${query ? 'Try another word.' : 'Click <i>New snippet</i> to add one.'}</div>`;
      return;
    }
    const showFolder = folderFilter === 'all' || folderFilter === 'fav' || folderFilter.startsWith('tag:');
    $('#list').innerHTML = items.map((s) => {
      const metaBits = [
        s.html ? '<span class="tag">Formatted</span>' : s.markdown ? '<span class="tag">Markdown</span>' : '',
        !core.isActive(s) ? '<span class="tag off">Off now</span>' : '',
        s.locked ? `<span title="Locked">${icon('lock')}</span>` : '',
        s.private ? `<span title="Private">${icon('eyeoff')}</span>` : '',
        s.autoExpand ? '<span class="tag">Auto</span>' : '',
        ...(s.tags || []).map((t) => `<span class="ttag">#${esc(t)}</span>`),
        showFolder && s.folderId ? icon('folder') + esc(folderName(s.folderId)) : '',
      ].filter(Boolean).join('');
      return `
      <div class="item ${s.id === selectedId ? 'on' : ''}" data-id="${esc(s.id)}" draggable="true">
        <div class="item-top">${s.color ? `<span class="cdot" style="background:${esc(s.color)}"></span>` : ''}<span class="abbr">${esc(s.name || '(no abbreviation)')}</span>
          <button class="star ${s.favorite ? 'on' : ''}" title="${s.favorite ? 'Remove from favorites' : 'Add to favorites'}">${s.favorite ? '★' : '☆'}</button></div>
        <div class="prev">${hidden(s) ? '••••••••' : esc(readable(s.body).slice(0, 90)) || '<i>Empty</i>'}</div>
        ${metaBits ? `<div class="meta">${metaBits}</div>` : ''}
      </div>`;
    }).join('');
  }

  async function newSnippet(body, name, tags, html) {
    let n = 1;
    while (data.snippets.some((s) => s.name === 'new' + (n > 1 ? n : ''))) n++;
    const s = {
      id: store.uid(),
      name: name && !data.snippets.some((x) => x.name === name) ? name : 'new' + (n > 1 ? n : ''),
      body: body || '',
      ...(html ? { html } : {}),
      folderId: ['all', 'none', 'fav'].includes(folderFilter) || folderFilter.startsWith('tag:') ? null : folderFilter,
      updated: Date.now(),
      ...(Array.isArray(tags) && tags.length ? { tags: tags.map(String).slice(0, 10) } : {}),
    };
    data.snippets.push(s);
    selectedId = s.id;
    query = '';
    $('#search').value = '';
    showView('snippets');
    await flush();
    renderFolders(); renderList(); renderEditor();
    const nameEl = $('#ed-name');
    nameEl.focus();
    nameEl.select();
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
    { icon: 'calc', label: 'Math', insert: '[[2*21=]]', tip: 'Calculated when it expands; also conversions like [[5 GB in MB =]]', more: true },
    { icon: 'package', label: 'Tracking link', insert: 'track', tip: 'A UPS, FedEx, USPS or DHL number as a tracking link', more: true },
    { icon: 'key', label: 'Password or ID', insert: 'password', tip: 'A new strong password, a unique ID or a random number each time', more: true },
    { icon: 'history', label: 'Counter', insert: 'counter', tip: 'A number that goes up by one each time, like asset tags', more: true },
    { icon: 'form', label: 'Fill a named field', insert: 'set', tip: 'Puts text in a field by its label (Category, Short description…), to fill whole forms', more: true },
    { icon: 'cursor', label: 'Click a button', insert: 'click', tip: 'Clicks a button by its label, like Save, after filling fields', more: true },
    { icon: 'clock', label: 'Wait', insert: '[[%wait(1)]]', tip: 'Waits a second between steps, for pages that need a moment', more: true },
    { icon: 'link', label: 'Ticket link', insert: 'ticket', tip: 'A link to a ServiceNow record, like INC0012345', more: true },
    { icon: 'speech', label: 'Last reply', insert: 'lastcomment', tip: 'The latest customer reply in the ticket\'s activity (ServiceNow)', more: true },
    { icon: 'globe', label: 'Portal link', insert: 'portal', tip: 'A link the customer can open in the service portal (ServiceNow)', more: true },
    { icon: 'help', label: 'Article link', insert: 'kb', tip: 'A link to a knowledge article, like KB0012345 (ServiceNow)', more: true },
    { icon: 'alarm', label: 'Reminder', insert: 'remind', tip: 'Reminds you to follow up later, with a notification that opens the ticket', more: true },
    { icon: 'clock', label: 'Call timer', insert: 'timer', tip: 'Starts a timer, or puts in how long the call has been', more: true },
    { icon: 'check', label: 'TaskHawk', insert: 'taskhawk', tip: 'Add a task, list this ticket\'s tasks or what\'s done today, tick them off, or make a checklist', more: true },
    { icon: 'wand', label: 'Make it a template', insert: 'template', tip: 'Swap names, ticket numbers, dates, emails and phone numbers for fill-ins, so it works on any ticket', more: true },
    { icon: 'clipboard', label: 'An earlier copy', insert: 'clipn', tip: 'Something you copied before the last thing ([[%p2]] is the one before)', more: true },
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
    if (hidden(s)) {
      ed.innerHTML = `<div class="empty" style="margin-top:60px">${icon('eyeoff')}<b>“${esc(s.name)}” is private</b>Enter your PIN to see and edit it.<br><br>
        <button class="btn primary" id="ed-unlock-pin">${icon('lock')}Enter PIN</button></div>`;
      $('#ed-unlock-pin').addEventListener('click', async () => { if (await askPin()) { renderList(); renderEditor(); } });
      return;
    }
    const formatted = !!t.html;
    const primary = TOOLS.map((x, i) => ({ x, i })).filter(({ x }) => !x.more);
    const more = TOOLS.map((x, i) => ({ x, i })).filter(({ x }) => x.more);
    ed.innerHTML = `
      <div class="ed-top">
        <label class="field"><span>Abbreviation</span>
          <input class="input ed-name" id="ed-name" value="${esc(s.name)}" spellcheck="false" autocomplete="off">
          <div class="hint" id="ed-name-hint">Type this, then press <kbd>${esc(data.settings.hotkey)}</kbd>.</div>
          <div class="name-ideas" id="ed-ideas"></div>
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
      <div class="count-row"><span id="ed-count"></span></div>
      <div class="tune" id="ed-tune"></div>
      <label class="field" style="margin-top:10px"><span>Preview</span></label>
      <div class="preview-box ${formatted ? 'paper' : ''}" id="ed-preview"></div>
      <details class="ed-opts" ${optsOpen ? 'open' : ''}>
        <summary>${icon('settings')}<b>Snippet options</b><span class="opt-sum">${esc(optionSummary(s))}</span></summary>
        <div class="opt-grid">
          <div class="opt"><span>Color</span><div class="swatches" id="ed-colors">${COLORS.map((c) => `<button class="sw ${s.color === c ? 'on' : ''}" data-c="${c}" style="background:${c}" title="${c}"></button>`).join('')}<button class="sw none ${!s.color ? 'on' : ''}" data-c="" title="No color">×</button></div></div>
          <label class="opt"><span>Tags</span><input class="input" id="ed-tags" value="${esc((s.tags || []).join(', '))}" placeholder="windows, onboarding"></label>
          <label class="opt wide"><span>Note to yourself</span><input class="input" id="ed-note" value="${esc(s.note || '')}" placeholder="When to use this one"></label>
          <label class="opt"><span>Keyboard shortcut</span><input class="input" id="ed-shortcut" value="${esc(s.shortcut || '')}" placeholder="Click, then press keys" readonly></label>
          <label class="opt"><span>Longest allowed (characters)</span><input class="input" type="number" min="0" id="ed-limit" value="${esc(s.limit || '')}" placeholder="No limit"></label>
        </div>
        <div class="opt-toggles">
          ${optToggle('ed-fav', 'Favorite', 'Shown first in the picker and lists', s.favorite)}
          ${optToggle('ed-auto', 'Expand without the hotkey', 'Goes in as soon as you type it and a space. Best with names like ;sig', s.autoExpand)}
          ${optToggle('ed-md', 'Markdown', '**bold**, *italic*, - lists and [links](…) become formatting in emails', s.markdown)}
          ${optToggle('ed-lock', 'Locked', 'Can\'t be changed by accident', s.locked)}
          ${optToggle('ed-private', 'Private', 'Text hidden in lists until you enter your PIN', s.private)}
        </div>
      </details>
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
    if (s.locked) lockEditor(s);
    renderIdeas(s);

    const nameEl = $('#ed-name');
    nameEl.addEventListener('input', () => {
      const v = nameEl.value.replace(/\s+/g, '');
      if (v !== nameEl.value) nameEl.value = v;
      s.name = v;
      s.updated = Date.now();
      validateName(s);
      renderIdeas(s);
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
    bindOptions(s);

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

  let optsOpen = false;
  const COLORS = ['#ef4444', '#f59e0b', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899'];

  function optToggle(id, title, sub, on) {
    return `<label class="opt-t"><span><b>${esc(title)}</b><small>${esc(sub)}</small></span><span class="switch"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}><span class="track"></span></span></label>`;
  }

  function optionSummary(s) {
    const bits = [];
    if (s.favorite) bits.push('Favorite');
    if (s.autoExpand) bits.push('No hotkey');
    if (s.shortcut) bits.push(s.shortcut);
    if (s.markdown) bits.push('Markdown');
    if (s.locked) bits.push('Locked');
    if (s.private) bits.push('Private');
    if (s.tags && s.tags.length) bits.push(s.tags.map((x) => '#' + x).join(' '));
    if (s.limit) bits.push('Max ' + s.limit);
    return bits.join(' · ');
  }

  function renderIdeas(s) {
    const box = $('#ed-ideas');
    if (!box) return;
    if (s.name && !/^new\d*$/.test(s.name)) { box.innerHTML = ''; return; }
    const taken = new Set(data.snippets.filter((x) => x.id !== s.id).map((x) => x.name.toLowerCase()));
    const ideas = core.suggestNames(s.html ? rich.htmlToText(s.html) : s.body, taken);
    box.innerHTML = ideas.length ? 'Ideas: ' + ideas.map((x) => `<button class="idea" data-n="${esc(x)}">${esc(x)}</button>`).join('') : '';
    box.querySelectorAll('.idea').forEach((b) => b.addEventListener('click', () => {
      const inp = $('#ed-name');
      inp.value = b.dataset.n;
      inp.dispatchEvent(new Event('input'));
      renderList();
    }));
  }

  function lockEditor(s) {
    const ed = $('#editor');
    ed.classList.add('is-locked');
    ed.insertAdjacentHTML('afterbegin', `<div class="lock-bar">${icon('lock')}<span><b>Locked</b> so it isn't changed by accident.</span><button class="btn sm" id="ed-unlock">Unlock</button></div>`);
    $$('#editor input, #editor textarea, #editor select').forEach((x) => { if (!x.closest('.lock-bar')) x.disabled = true; });
    $$('#editor .toolbar .chip, #editor .rt-btn, #editor .rt-select, #ed-mode button, #ed-vadd').forEach((x) => { x.disabled = true; });
    const rich = $('#ed-rich');
    if (rich) rich.contentEditable = 'false';
    $('#ed-unlock').addEventListener('click', async () => {
      delete s.locked;
      await flush();
      renderList();
      renderEditor();
    });
  }

  function bindOptions(s) {
    $('.ed-opts').addEventListener('toggle', (e) => { optsOpen = e.target.open; });
    const changed = () => {
      $('.opt-sum').textContent = optionSummary(s);
      touch(editingTarget || s);
      renderList();
    };
    $('#ed-colors').addEventListener('click', (e) => {
      const b = e.target.closest('.sw');
      if (!b) return;
      if (b.dataset.c) s.color = b.dataset.c; else delete s.color;
      $$('#ed-colors .sw').forEach((x) => x.classList.toggle('on', x === b));
      changed();
    });
    $('#ed-tags').addEventListener('change', (e) => {
      const tags = [...new Set(e.target.value.split(/[,#]/).map((x) => x.trim().toLowerCase().replace(/\s+/g, '-')).filter(Boolean))];
      if (tags.length) s.tags = tags; else delete s.tags;
      e.target.value = tags.join(', ');
      changed();
      renderFolders();
    });
    $('#ed-note').addEventListener('input', (e) => { if (e.target.value) s.note = e.target.value; else delete s.note; changed(); });
    $('#ed-limit').addEventListener('change', (e) => { const n = parseInt(e.target.value, 10); if (n > 0) s.limit = n; else delete s.limit; changed(); renderPreview(editingTarget || s); });
    const sc = $('#ed-shortcut');
    sc.addEventListener('keydown', (e) => {
      e.preventDefault();
      if (e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Escape') { delete s.shortcut; sc.value = ''; changed(); return; }
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
      if (!e.ctrlKey && !e.altKey && !e.metaKey) { toast('Use Ctrl or Alt with a key, like Ctrl+Alt+1', 'error'); return; }
      const key = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
      const hk = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta', key].filter(Boolean).join('+');
      if ([data.settings.hotkey, data.settings.pickerHotkey].includes(hk)) { toast('That one is already used by SnipHawk', 'error'); return; }
      const other = data.snippets.find((x) => x.id !== s.id && x.shortcut === hk);
      if (other) { toast(`“${other.name}” already uses ${hk}`, 'error'); return; }
      s.shortcut = hk;
      sc.value = hk;
      changed();
    });
    const tog = (id, key, after) => $(id).addEventListener('change', async (e) => {
      if (e.target.checked) s[key] = true; else delete s[key];
      if (after) await after(e);
      changed();
    });
    tog('#ed-fav', 'favorite', () => renderFolders());
    tog('#ed-auto', 'autoExpand', () => validateName(s));
    tog('#ed-md', 'markdown', () => renderPreview(editingTarget || s));
    tog('#ed-lock', 'locked', async () => { await flush(); renderEditor(); });
    tog('#ed-private', 'private', async (e) => {
      if (e.target.checked && !data.settings.pinHash) {
        const ok = await setPinDialog();
        if (!ok) { delete s.private; e.target.checked = false; return; }
      }
      pinUnlocked = true;
    });
  }

  /* ------------------------------------------------------------- the PIN */

  async function pinHash(pin, salt) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + pin));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function setPinDialog() {
    const pin = await dialog({
      title: 'Choose a PIN for private snippets', icon: 'lock', okText: 'Set PIN',
      message: 'Private snippets still expand as usual; their text is just hidden in lists until you enter this PIN. It keeps prying eyes off your screen, but it isn\'t encryption.',
      input: { label: 'PIN (4 or more characters)', validate: (v) => (v.length < 4 ? 'Use at least 4 characters.' : null) },
    });
    if (!pin) return false;
    const again = await dialog({ title: 'Type the PIN again', icon: 'lock', okText: 'Confirm', input: { label: 'PIN', validate: (v) => (v !== pin ? 'That doesn\'t match.' : null) } });
    if (!again) return false;
    const salt = store.uid();
    data.settings.pinSalt = salt;
    data.settings.pinHash = await pinHash(pin, salt);
    pinUnlocked = true;
    await flush();
    toast('PIN set');
    return true;
  }

  async function askPin() {
    if (!data.settings.pinHash) return true;
    const pin = await dialog({ title: 'Enter your PIN', icon: 'lock', okText: 'Unlock', input: { label: 'PIN', validate: () => null } });
    if (pin === null) return false;
    if (await pinHash(pin, data.settings.pinSalt) !== data.settings.pinHash) { toast('That PIN isn\'t right', 'error'); return false; }
    pinUnlocked = true;
    return true;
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
      else if (SH.extras.COMMON_WORDS.has(s.name.toLowerCase())) {
        msg = `“${s.name}” is an everyday word, so it may expand when you don't mean it to${s.autoExpand ? ' (especially without the hotkey)' : ''}. Try something like ;${s.name} or ${s.name}x.`;
      }
    }
    nameEl.classList.toggle('invalid', !!msg && !s.name);
    hint.innerHTML = msg ? `<span style="color:var(--danger)">${esc(msg)}</span>` : `Type this, then press <kbd>${esc(data.settings.hotkey)}</kbd>.`;
  }

  async function useTool(tool, target) {
    if (tool.insert === 'template') { showTemplateBar(true); return; }
    if (tool.insert === 'field') {
      const label = await dialog({
        title: 'Fill in from the form', icon: 'search', okText: 'Next',
        message: 'Type the field\'s name exactly as it shows on screen. In ServiceNow, for example: Caller, Requested for, Number, Short description, Assignment group. To try more than one, put / between them: Caller/Requested for works on incidents, RITMs and SCTASKs. In an email, To with "First word" gives the first name of the person it\'s going to.',
        input: { label: 'Field name', placeholder: 'Caller/Requested for', value: 'Caller/Requested for', validate: (v) => !v ? 'Type the field name.' : (/[|()\[\]]/.test(v) ? 'Leave out | ( ) [ and ].' : null) },
      });
      if (!label) return;
      const part = await dialog({
        title: `Which part of “${label.split('/').map((x) => x.trim()).join(' or ')}”?`, icon: 'search',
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
    if (tool.insert === 'track') {
      const how = await ui.listDialog({ title: 'Tracking link', icon: 'package', items: [
        { label: 'Ask for the number when it expands', sub: 'Adds a fill-in question for the tracking number', value: 'ask' },
        { label: 'Use the same number every time', value: 'fixed' },
      ] });
      if (how === 'ask') target.insert('[[%track(Tracking number)]]');
      else if (how === 'fixed') {
        const n = await dialog({ title: 'Tracking number', icon: 'package', okText: 'Insert', input: { label: 'UPS, FedEx, USPS or DHL number', validate: (v) => (core.trackingLink(v) ? null : 'That doesn\'t look like a UPS, FedEx, USPS or DHL number.') } });
        if (n) target.insert(`[[%track(${n.replace(/\s+/g, '')})]]`);
      }
      return;
    }
    if (tool.insert === 'password') {
      const v = await ui.listDialog({ title: 'Password or ID', icon: 'key', message: 'Made fresh every time the snippet expands. Never saved anywhere.', items: [
        { label: 'Strong password (16 characters)', sub: core.makePassword(16), value: '[[%password(16)]]' },
        { label: 'Letters and numbers only (12)', sub: core.makePassword(12, ['simple']), value: '[[%password(12|simple)]]' },
        { label: 'Easy-to-read words', sub: core.makePassword(16, ['words']), value: '[[%password(16|words)]]' },
        { label: 'A unique ID', sub: core.uuid(), value: '[[%guid]]' },
        { label: 'A random number from 1 to 100', value: '[[%random(1-100)]]' },
        { label: 'One of several words at random', sub: 'Edit the choices after it\'s inserted', value: '[[%random(red|green|blue)]]' },
      ] });
      if (v) target.insert(v);
      return;
    }
    if (tool.insert === 'counter') {
      const name = await dialog({ title: 'Counter', icon: 'history', okText: 'Next', message: 'Each time the snippet expands, the number goes up by one. Snippets using the same counter name share it.', input: { label: 'Counter name', placeholder: 'asset', validate: (v) => (!v || /[|()\[\]]/.test(v) ? 'Use a simple name, like asset.' : null) } });
      if (!name) return;
      const style = await ui.listDialog({ title: 'How should it look?', icon: 'history', items: [
        { label: '1, 2, 3…', value: '' }, { label: '001, 002, 003…', value: '3' }, { label: '0001, 0002…', value: '4' }, { label: '00001, 00002…', value: '5' },
      ] });
      if (style === null) return;
      target.insert(`[[%counter(${name}${style ? '|' + style : ''})]]`);
      return;
    }
    if (tool.insert === 'set') {
      const label = await dialog({ title: 'Fill a named field', icon: 'form', okText: 'Insert',
        message: 'The text after this goes into the field with this label, so one snippet can fill a whole form. Dropdowns pick the matching choice; checkboxes tick for “yes”.',
        input: { label: 'Field label as it shows on screen', placeholder: 'Short description', validate: (v) => (!v ? 'Type the field label.' : null) } });
      if (label) target.insert(`[[%set(${label.replace(/[|()\[\]]/g, '')})]]What goes in it`, [label.length + 10, label.length + 25]);
      return;
    }
    if (tool.insert === 'click') {
      const label = await dialog({ title: 'Click a button', icon: 'cursor', okText: 'Insert', message: 'Presses the button with this label after the steps before it, like Save or Update.',
        input: { label: 'Button label', placeholder: 'Save', validate: (v) => (!v ? 'Type the button label.' : null) } });
      if (label) target.insert(`[[%click(${label.replace(/[|()\[\]]/g, '')})]]`);
      return;
    }
    if (tool.insert === 'ticket') {
      if (!data.settings.snBase) toast('Add your ServiceNow address in Settings for ticket links to work', 'error');
      const what = await dialog({ title: 'Ticket link', icon: 'link', okText: 'Insert', message: 'Use the ticket number field\'s name (filled in from the record on screen), a fill-in question, or a fixed number.',
        input: { label: 'Field name or number', value: 'Number', validate: (v) => (!v ? 'Type a field name or number.' : null) } });
      if (what) target.insert(`[[%ticketlink(${what})]]`);
      return;
    }
    if (tool.insert === 'lastcomment') {
      const kind = await ui.listDialog({ title: 'Last reply', icon: 'speech', message: 'Puts in the newest entry from the ticket\'s activity, as it is when the snippet expands.',
        items: [
          { label: 'The customer\'s last reply', sub: 'The newest comment not written by you (set your name in My info)', value: '' },
          { label: 'The customer\'s last reply, quoted', sub: 'Each line starts with "> "', value: '|quote' },
          { label: 'The newest entry of any kind', value: '(any)' },
          { label: 'The newest work note', value: '(work notes)' },
        ] });
      if (kind != null) target.insert(`[[%lastcomment${kind}]]`);
      return;
    }
    if (tool.insert === 'portal') {
      target.insert('[[%portallink]]');
      toast('Links to this ticket in your service portal (Settings → ServiceNow → Service portal)');
      return;
    }
    if (tool.insert === 'kb') {
      const what = await dialog({ title: 'Article link', icon: 'help', okText: 'Insert', message: 'Type an article number, or a question (like Article number) to be asked each time.',
        input: { label: 'Article number or question', value: 'Article number', validate: (v) => (!v ? 'Type a number or a question.' : null) } });
      if (!what) return;
      const where = await dialog({ title: 'Link to…', icon: 'help', message: 'Where should the link open?', buttons: [
        { text: 'Cancel', value: null }, { text: 'Back office', value: 'office' }, { text: 'Service portal', value: 'portal', primary: true }] });
      if (!where) return;
      target.insert(`[[%kb(${what}${where === 'portal' ? '|portal' : ''})]]`);
      return;
    }
    if (tool.insert === 'remind') {
      const when = await dialog({ title: 'Reminder', icon: 'alarm', okText: 'Next', message: 'When should SnipHawk remind you? Like 4 hours, 2 days, 3 business days, tomorrow 9am.',
        input: { label: 'When', value: '3 business days', validate: (v) => (!v ? 'Type when.' : null) } });
      if (!when) return;
      const note = await dialog({ title: 'Reminder note', icon: 'alarm', okText: 'Insert', message: 'What should the reminder say? The ticket number is added for you.',
        input: { label: 'Note', value: 'Check back with [[%field(Caller/Requested for|first)]]', validate: () => null } });
      if (note == null) return;
      target.insert(`[[%remind(${when}${note ? '|' + note : ''})]]`);
      return;
    }
    if (tool.insert === 'taskhawk') {
      const what = await ui.listDialog({ title: 'TaskHawk', icon: 'check', message: 'Link SnipHawk with TaskHawk first in Settings → TaskHawk.',
        items: [
          { label: 'Add a task', sub: 'Like "Call Dan back", due when you say. Puts nothing in the text', value: 'task' },
          { label: 'This ticket\'s tasks', sub: '✓ done and ☐ open, one per line', value: '[[%tasks]]' },
          { label: 'This ticket\'s finished tasks', value: '[[%tasks(done)]]' },
          { label: 'What I finished today', sub: 'From all your TaskHawk lists', value: '[[%donetoday]]' },
          { label: 'Tick off this ticket\'s tasks', value: '[[%taskdone]]' },
          { label: 'Time spent on this ticket', sub: 'From TaskHawk\'s timer', value: '[[%timespent]]' },
          { label: 'This week\'s report', sub: 'Tickets closed, still open, time worked', value: '[[%weekreport]]' },
          { label: 'Tick off this strike', sub: 'Three-strike follow-ups from TaskHawk for ServiceNow', value: '[[%strikedone]]' },
          { label: 'Make the onboarding checklist', sub: 'The steps in Settings → TaskHawk', value: '[[%checklist(Onboarding)]]' },
        ] });
      if (!what) return;
      if (what !== 'task') { target.insert(what); return; }
      const title = await dialog({ title: 'Add a task', icon: 'check', okText: 'Next', message: 'What should the task say? Snippet codes work here, like [[%field(Number)]].',
        input: { label: 'Task', value: 'Follow up with [[%field(Caller/Requested for|first)]]', validate: (v) => (!v ? 'Type the task.' : null) } });
      if (!title) return;
      const when = await dialog({ title: 'Due when?', icon: 'check', okText: 'Insert', message: 'Like tomorrow, 2 days, 3 business days, next friday. Leave it empty for no due date.',
        input: { label: 'When', value: 'tomorrow', validate: () => null } });
      if (when == null) return;
      target.insert(`[[%task(${title}${when ? '|' + when : ''})]]`);
      return;
    }
    if (tool.insert === 'timer') {
      const what = await ui.listDialog({ title: 'Call timer', icon: 'clock', message: 'Start the timer when the call starts (in one snippet), and put the length in when it ends (in another).',
        items: [
          { label: 'Start the timer', sub: 'Puts nothing in the text', value: '[[%timerstart]]' },
          { label: 'How long so far', sub: 'Like 6 minutes', value: '[[%timer]]' },
          { label: 'How long, and stop', sub: 'Like 6 minutes, then the timer resets', value: '[[%timerstop]]' },
          { label: 'How long as 06:12', value: '[[%timer(mm:ss)]]' },
        ] });
      if (what) target.insert(what);
      return;
    }
    if (tool.insert === 'clipn') {
      const n = await ui.listDialog({ title: 'An earlier copy', icon: 'clipboard', message: 'SnipHawk remembers your last 10 copies from web pages while the browser is open.',
        items: [2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => ({ label: i === 2 ? 'The copy before the last one' : `Copy #${i}`, value: String(i) })) });
      if (n) target.insert(`[[%p${n}]]`);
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
    { key: 'name', label: 'Full name' },
    { key: 'first', label: 'First name' },
    { key: 'last', label: 'Last name' },
    { key: 'title', label: 'Job title' },
    { key: 'email', label: 'Email' },
    { key: 'phone', label: 'Phone' },
    { key: 'team', label: 'Team' },
    { key: 'company', label: 'Company' },
  ];

  /** Builds a fill-in question. Resolves with { text, select } to insert, or null. */
  function fillInDialog() {
    return new Promise((resolve) => {
      const KINDS = [
        { v: 'input', label: 'Text box', tip: 'A short answer, like a ticket number or a name' },
        { v: 'paragraph', label: 'Paragraph', tip: 'A longer answer over several lines' },
        { v: 'choice', label: 'Dropdown', tip: 'Pick one from a list, like Low / Medium / High' },
        { v: 'check', label: 'Checkbox', tip: 'Tick to add some words, like (urgent)' },
        { v: 'date', label: 'Date', tip: 'A calendar to pick a date, like a start date. Other dates can count from it.' },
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
        if (kind === 'date') return { text: `[[%datefield(${label})]]` };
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
        if (kind === 'date') q('#w-def').hidden = true;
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
    const parent = editingParent || s;
    const asMarkdown = parent.markdown && !s.html;
    if (s.html || asMarkdown) {
      const src = s.html || core.markdownToHtml(s.body);
      const out = await core.expandBody(src, { ...previewCtx(false), html: true });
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
    $('#ed-preview').classList.toggle('paper', !!(s.html || asMarkdown));
    const count = $('#ed-count');
    if (count) {
      const n = ($('#ed-preview').innerText || '').replace(/\n$/, '').length;
      const lim = parent.limit;
      count.textContent = `${n.toLocaleString()} character${n === 1 ? '' : 's'}${lim ? ` of ${lim}` : ''}`;
      count.classList.toggle('over', !!(lim && n > lim));
      if (lim && n > lim) count.textContent += ' · too long';
    }
    renderTuneUp(s, ($('#ed-preview').innerText || '').trim());
  }

  /* -------------------------------------------- snippet tune-up (under the editor) */

  const syllables = (w) => {
    const x = w.toLowerCase().replace(/[^a-z]/g, '');
    if (!x) return 0;
    if (x.length <= 3) return 1;
    const m = x.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '').match(/[aeiouy]{1,2}/g);
    return Math.max(1, m ? m.length : 1);
  };

  /** Words, reading time, how easy it reads, old years and links, for the snippet being edited. */
  function tuneUp(text, source) {
    const words = (text.match(/[A-Za-z0-9'’-]+/g) || []);
    const sentences = Math.max(1, (text.match(/[.!?]+(\s|$)/g) || []).length);
    const syl = words.reduce((a, w) => a + syllables(w), 0);
    const ease = words.length >= 12 ? 206.835 - 1.015 * (words.length / sentences) - 84.6 * (syl / Math.max(1, words.length)) : null;
    const readSec = Math.max(1, Math.round(words.length / 4));
    const year = new Date().getFullYear();
    const plain = String(source || '').replace(/\[\[[\s\S]*?\]\]/g, ' ');
    const oldYears = [...new Set((plain.match(/\b20\d\d\b/g) || []).filter((y) => +y < year))];
    const links = [...new Set(String(source || '').match(/https?:\/\/[^\s"'<>)\]]+/g) || [])].filter((u) => !u.includes('[['));
    const badLinks = links.filter((u) => { try { const x = new URL(u); return !/\./.test(x.hostname) && x.hostname !== 'localhost'; } catch (e) { return true; } });
    const shouty = (text.match(/\b[A-Z]{4,}\b/g) || []).filter((w) => !/^(INC|RITM|REQ|SCTASK|CHG|PRB|TASK|HTTP|HTTPS|ASAP|FYI|PTO|VPN|URL|USB|HDMI|IT|MFA|SSO|PDF|CSV|XLSX)/.test(w));
    return { words: words.length, readSec, ease, oldYears, links, badLinks, shouty: [...new Set(shouty)] };
  }

  function renderTuneUp(s, text) {
    const box = $('#ed-tune');
    if (!box) return;
    if (!text || (s.private && data.settings.pinHash)) { box.innerHTML = ''; return; }
    const t = tuneUp(text, (s.html || '') + '\n' + (s.body || ''));
    const easy = t.ease == null ? '' : t.ease >= 60 ? 'easy to read' : t.ease >= 40 ? 'fairly easy to read' : 'hard to read: try shorter sentences and words';
    const notes = [];
    if (t.oldYears.length) notes.push(`Mentions ${t.oldYears.join(', ')}: still right?`);
    if (t.badLinks.length) notes.push(`This link looks wrong: ${t.badLinks[0]}`);
    if (t.shouty.length) notes.push(`ALL CAPS reads as shouting: ${t.shouty.slice(0, 3).join(', ')}`);
    box.innerHTML = `<span>${t.words} word${t.words === 1 ? '' : 's'} · about ${t.readSec < 60 ? t.readSec + ' sec' : Math.round(t.readSec / 60) + ' min'} to read${easy ? ' · ' + esc(easy) : ''}</span>`
      + notes.map((n) => `<span class="warn">${icon('alert')}${esc(n)}</span>`).join('')
      + (t.links.length && !t.badLinks.length ? `<button class="chip" id="ed-checklinks">${icon('link')}Check ${t.links.length} link${t.links.length === 1 ? '' : 's'}</button><span id="ed-linkres"></span>` : '');
    const b = $('#ed-checklinks');
    if (b) b.addEventListener('click', async () => {
      b.disabled = true;
      $('#ed-linkres').textContent = 'Checking…';
      const bad = [];
      for (const u of t.links.slice(0, 10)) {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 7000);
        try { await fetch(u, { mode: 'no-cors', signal: ctl.signal, cache: 'no-store' }); } catch (e) { bad.push(u); }
        clearTimeout(timer);
      }
      $('#ed-linkres').innerHTML = bad.length ? `<span class="warn">${icon('alert')}Couldn't reach ${esc(bad.join(', '))}</span>` : `<span class="ok">${icon('check')}All links answered</span>`;
      b.disabled = false;
    });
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
    { group: 'Time', fmt: 'h:mm A z' },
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
    { label: 'AM/PM', tok: 'A' }, { label: 'am/pm', tok: 'a' }, { label: 'Time zone', tok: 'z' },
  ];

  const WHEN = [
    { v: '', label: 'Now (the moment it expands)' },
    { v: 'tomorrow', label: 'Tomorrow' },
    { v: 'yesterday', label: 'Yesterday' },
    { v: 'in', label: 'Later: in a number of…' },
    { v: 'ago', label: 'Earlier: a number of … ago' },
    { v: 'next', label: 'The next weekday…' },
    { v: 'last', label: 'The last weekday…' },
    { v: 'from', label: 'From a date asked in a fill-in field…' },
    { v: 'custom', label: 'Something else (type it)' },
  ];
  const UNITS = [['minutes', 'minutes'], ['hours', 'hours'], ['days', 'days'], ['business days', 'business days'], ['weeks', 'weeks'], ['months', 'months'], ['years', 'years']];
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
    const r = core.resolveDate(new Date(), d.when, { holidays: data.settings.holidays });
    const sample = core.formatDate(r.date, d.fmt || 'MMMM D, YYYY', r.opts);
    return d.when ? `${sample} (${d.when})` : sample;
  }

  /** Splits a "when" text into the picker's fields. */
  function whenFields(whenRaw) {
    let zone = '';
    const when = String(whenRaw || '').replace(/@\s*([A-Za-z_\/+-]+)/, (m, z) => { zone = z; return ''; }).trim();
    const r = whenFieldsNoZone(when);
    r.zone = zone;
    return r;
  }

  function whenFieldsNoZone(when) {
    const w = (when || '').trim().toLowerCase();
    if (!w) return { kind: '' };
    const fm = when.match(/^from\s+(.+?)(?:\s+([+-])\s*(\d+)\s*(business days?|[a-z]+))?$/i);
    if (fm) {
      const unit = fm[4] ? (/business/i.test(fm[4]) ? 'business days' : (UNITS.find(([k]) => k.startsWith(fm[4].toLowerCase().replace(/s$/, ''))) || ['days'])[0]) : 'days';
      return { kind: 'from', label: fm[1].trim(), n: fm[3] ? +fm[3] : 0, unit, dir: fm[2] === '-' ? 'before' : 'after' };
    }
    let bm = w.match(/^(?:in\s+|\+\s*)?(\d+)\s*business\s*days?$/);
    if (bm) return { kind: 'in', n: +bm[1], unit: 'business days' };
    bm = w.match(/^(?:-\s*)?(\d+)\s*business\s*days?(?:\s+ago)?$/);
    if (bm) return { kind: 'ago', n: +bm[1], unit: 'business days' };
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
      case 'from': return `from ${(f.label || 'Date').replace(/[|)@]/g, '')}${f.n ? ` ${f.dir === 'before' ? '-' : '+'}${f.n} ${f.unit}` : ''}`;
    }
    return '';
  }
  const withZone = (when, zone) => (zone ? (when ? when + ' ' : '') + '@' + zone : when);

  /** The date & time picker. Resolves with a [[%d(...)]] macro, or null. */
  function dateDialog(existing) {
    return new Promise((resolve) => {
      const init = existing || { fmt: 'dddd, MMMM D, YYYY', when: '' };
      const presetIndex = DATE_PRESETS.findIndex((p) => p.fmt === init.fmt);
      const f = whenFields(init.when);
      const state = {
        kind: f.kind || '', n: f.n != null ? f.n : 1, unit: f.unit || 'days', day: f.day || 'Monday', text: f.text || '',
        fmt: init.fmt, custom: presetIndex < 0, label: f.label || 'Start date', dir: f.dir || 'after', zone: f.zone || '',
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
                <input class="input" id="dd-label" placeholder="Fill-in question, e.g. Start date">
                <select class="input" id="dd-dir"><option value="after">after it</option><option value="before">before it</option></select>
              </div>
              <div class="dd-zone"><span>Time zone</span>
                <select class="input" id="dd-zone"><option value="">My time zone</option>${SH.extras.ZONES.map(([a, , n]) => `<option value="${a}">${esc(n)} (${a})</option>`).join('')}</select>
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

      const whenNow = () => withZone(whenText(state), state.zone);
      const sampleForm = () => (state.kind === 'from' ? { [String(state.label).toLowerCase()]: core.formatDate(core.shiftDate(new Date(), '+7d'), 'YYYY-MM-DD') } : {});
      let zoneOpts = {};
      const baseDate = () => { const r = core.resolveDate(new Date(), whenNow(), { form: sampleForm(), holidays: data.settings.holidays }); zoneOpts = r.opts; return r.date; };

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
        q('#dd-n').hidden = !(k === 'in' || k === 'ago' || k === 'from');
        q('#dd-unit').hidden = !(k === 'in' || k === 'ago' || k === 'from');
        q('#dd-label').hidden = k !== 'from';
        q('#dd-dir').hidden = k !== 'from';
        q('#dd-n').min = k === 'from' ? 0 : 1;
        q('#dd-day').hidden = !(k === 'next' || k === 'last');
        q('#dd-text').hidden = k !== 'custom';
        q('#dd-builder').hidden = !state.custom;
        q('#dd-custom-on').checked = state.custom;
        renderPresets();
        const shown = state.fmt.trim() ? core.formatDate(baseDate(), state.fmt, zoneOpts) : '';
        q('#dd-preview').textContent = (shown || 'Pick a style') + (state.kind === 'from' && shown ? '  (if ' + state.label + ' is a week from now)' : '');
      };

      q('#dd-kind').value = state.kind;
      q('#dd-n').value = state.n;
      q('#dd-unit').value = state.unit;
      q('#dd-day').value = state.day;
      q('#dd-text').value = state.text;
      q('#dd-fmt').value = state.fmt;
      q('#dd-label').value = state.label;
      q('#dd-dir').value = state.dir;
      q('#dd-zone').value = state.zone;
      q('#dd-label').addEventListener('input', (e) => { state.label = e.target.value; update(); });
      q('#dd-dir').addEventListener('change', (e) => { state.dir = e.target.value; update(); });
      q('#dd-zone').addEventListener('change', (e) => { state.zone = e.target.value; if (state.zone && !/z/.test(state.fmt) && /h|H/.test(state.fmt)) { state.fmt = state.fmt + ' z'; q('#dd-fmt').value = state.fmt; } update(); });

      q('#dd-kind').addEventListener('change', (e) => { state.kind = e.target.value; update(); });
      q('#dd-n').addEventListener('input', (e) => { state.n = Math.max(state.kind === 'from' ? 0 : 1, parseInt(e.target.value, 10) || 0); update(); });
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
    $('#me-grid').innerHTML = ME_FIELDS.map((f) => `<label class="field"><span>${esc(f.label)}</span><input class="input" data-me="${f.key}"></label>`).join('');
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
    const flag = (id, key) => $(id).addEventListener('change', (e) => { data.settings[key] = e.target.checked; flush(); });
    flag('#set-symbols', 'symbols');
    flag('#set-emoji', 'emoji');
    flag('#set-blanks', 'blankWarning');
    flag('#set-clips', 'clipHistory');
    flag('#set-sitefirst', 'siteFirst');
    flag('#set-ticketlinks', 'ticketLinks');
    $('#set-desktop').addEventListener('change', async (e) => {
      data.settings.desktopSync = e.target.checked;
      await flush();
      if (e.target.checked) saveDesktopNow(false);
    });
    $('#desktop-now').addEventListener('click', () => saveDesktopNow(true));
    $('#th-link').addEventListener('click', async () => {
      $('#th-status').textContent = 'Choose Allow in TaskHawk…';
      const r = await new Promise((res) => chrome.runtime.sendMessage({ type: 'thLink' }, (x) => { void chrome.runtime.lastError; res(x); }));
      renderTaskHawk(r);
      if (r && r.state === 'linked') toast('Linked with TaskHawk');
      else if (r && r.message) toast(r.message, 'error');
    });
    $('#th-unlink').addEventListener('click', async () => {
      await new Promise((res) => chrome.runtime.sendMessage({ type: 'thUnlink' }, () => { void chrome.runtime.lastError; res(); }));
      renderTaskHawk();
      toast('Unlinked. You can also remove SnipHawk in TaskHawk › Settings › Linked apps.');
    });
    $('#th-list').addEventListener('change', (e) => { data.settings.thList = e.target.value.trim() || 'SnipHawk'; e.target.value = data.settings.thList; flush(); });
    flag('#th-reminders', 'thReminders');
    flag('#th-calls', 'thCalls');
    flag('#th-autodone', 'thAutoDone');
    flag('#th-picker', 'thPicker');
    flag('#th-notes', 'thNotes');
    flag('#th-track', 'thTrack');
    flag('#set-snsaveres', 'snSaveResolution');
    $('#set-snnobuttons').addEventListener('change', (e) => { data.settings.snNoButtons = e.target.checked; flush(); });
    $('#th-trackdays').addEventListener('change', (e) => { data.settings.thTrackDays = +e.target.value || 3; flush(); });
    $('#th-checklist').addEventListener('change', (e) => { data.settings.thChecklist = e.target.value.replace(/\r/g, '').trim(); flush(); });
    $('#set-snportal').addEventListener('change', (e) => {
      data.settings.snPortal = e.target.value.trim().replace(/^\/+|\/+$/g, '') || 'sp';
      e.target.value = data.settings.snPortal;
      flush();
    });
    flag('#set-snbar', 'snBar');
    flag('#set-claude', 'claudeButtons');
    flag('#set-rememberans', 'rememberAnswers');
    flag('#set-suggestsnip', 'suggestSnippet');
    flag('#set-explog', 'expansionLog');
    flag('#set-snguard', 'snBoxGuard');
    flag('#set-sntone', 'snToneCheck');
    flag('#set-snresolve', 'snResolveCheck');
    flag('#set-snsla', 'snSla');
    flag('#set-snlist', 'snListCopy');
    flag('#set-sntime', 'snTimeWorked');
    flag('#set-snrecent', 'snRecent');
    $('#set-privacy').addEventListener('change', (e) => { data.settings.privacyMode = e.target.checked; flush(); renderSide(); });
    $('#bar-reset').addEventListener('click', async () => { await chrome.storage.local.remove('sh_bar_pos'); toast('The SnipHawk bar goes back to the bottom-right corner (refresh the page)'); });
    flag('#set-snsubject', 'snSubject');
    $('#set-snsubjectfmt').addEventListener('change', (e) => { data.settings.snSubjectFormat = e.target.value.trim() || store.DEFAULT_SETTINGS.snSubjectFormat; e.target.value = data.settings.snSubjectFormat; flush(); });
    $('#set-snsummary').addEventListener('change', (e) => { data.settings.snSummary = e.target.value.trim() || store.DEFAULT_SETTINGS.snSummary; e.target.value = data.settings.snSummary; flush(); });
    $('#set-snbase').addEventListener('change', (e) => {
      data.settings.snBase = e.target.value.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
      e.target.value = data.settings.snBase;
      flush();
    });
    $('#pause-btn').addEventListener('click', async () => {
      const until = (await chrome.storage.local.get('sh_paused_until')).sh_paused_until || 0;
      const paused = until > Date.now();
      chrome.runtime.sendMessage({ type: 'pause', minutes: paused ? 0 : 60 }, () => { void chrome.runtime.lastError; renderSettings(); });
      toast(paused ? 'SnipHawk is back on' : 'Paused for an hour');
    });
    // Holidays
    $('#holiday-add').addEventListener('click', () => {
      const v = $('#holiday-date').value;
      if (!v) return;
      data.settings.holidays = [...new Set([...(data.settings.holidays || []), v])].sort();
      flush();
      renderSettings();
    });
    $('#holiday-us').addEventListener('click', () => {
      const y = new Date().getFullYear();
      data.settings.holidays = [...new Set([...(data.settings.holidays || []), ...usHolidays(y), ...usHolidays(y + 1)])].sort();
      flush();
      renderSettings();
      toast('Added US federal holidays for ' + y + ' and ' + (y + 1));
    });
    $('#holiday-clear').addEventListener('click', () => {
      const today = core.formatDate(new Date(), 'YYYY-MM-DD');
      data.settings.holidays = (data.settings.holidays || []).filter((d) => d >= today);
      flush();
      renderSettings();
    });
    $('#holidays').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-d]');
      if (!b) return;
      data.settings.holidays = data.settings.holidays.filter((d) => d !== b.dataset.d);
      flush();
      renderSettings();
    });
    // PIN
    $('#pin-set').addEventListener('click', async () => { if (data.settings.pinHash && !(await askPin())) return; await setPinDialog(); renderSettings(); });
    $('#pin-remove').addEventListener('click', async () => {
      if (!(await askPin())) return;
      const ok = await dialog({ title: 'Remove the PIN?', danger: true, okText: 'Remove', message: 'Private snippets will show their text again.' });
      if (!ok) return;
      data.settings.pinHash = '';
      data.settings.pinSalt = '';
      await flush();
      renderSettings(); renderList();
    });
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
    $('#set-symbols').checked = st.symbols !== false;
    $('#set-desktop').checked = !!st.desktopSync;
    renderDesktopInfo();
    $('#set-emoji').checked = st.emoji !== false;
    $('#set-blanks').checked = st.blankWarning !== false;
    $('#set-clips').checked = st.clipHistory !== false;
    $('#set-sitefirst').checked = st.siteFirst !== false;
    $('#set-ticketlinks').checked = st.ticketLinks !== false;
    if (document.activeElement !== $('#set-snbase')) $('#set-snbase').value = st.snBase || '';
    if (document.activeElement !== $('#set-snportal')) $('#set-snportal').value = st.snPortal || 'sp';
    if (document.activeElement !== $('#th-list')) $('#th-list').value = st.thList || 'SnipHawk';
    $('#th-reminders').checked = st.thReminders !== false;
    $('#th-calls').checked = st.thCalls !== false;
    $('#th-autodone').checked = st.thAutoDone !== false;
    $('#th-picker').checked = st.thPicker !== false;
    $('#th-notes').checked = st.thNotes !== false;
    $('#th-track').checked = st.thTrack !== false;
    $('#th-trackdays').value = String(st.thTrackDays || 3);
    $('#set-snsaveres').checked = st.snSaveResolution !== false;
    $('#set-snnobuttons').checked = st.snNoButtons === true;
    if (document.activeElement !== $('#th-checklist')) $('#th-checklist').value = st.thChecklist || '';
    renderTaskHawk();
    $('#set-snbar').checked = st.snBar !== false;
    $('#set-claude').checked = st.claudeButtons !== false;
    $('#set-rememberans').checked = st.rememberAnswers !== false;
    $('#set-suggestsnip').checked = st.suggestSnippet !== false;
    $('#set-explog').checked = st.expansionLog !== false;
    $('#set-privacy').checked = !!st.privacyMode;
    $('#set-snguard').checked = st.snBoxGuard !== false;
    $('#set-sntone').checked = st.snToneCheck !== false;
    $('#set-snresolve').checked = st.snResolveCheck !== false;
    $('#set-snsla').checked = st.snSla !== false;
    $('#set-snlist').checked = st.snListCopy !== false;
    $('#set-sntime').checked = st.snTimeWorked !== false;
    $('#set-snrecent').checked = st.snRecent !== false;
    $('#set-snsubject').checked = st.snSubject !== false;
    if (document.activeElement !== $('#set-snsubjectfmt')) $('#set-snsubjectfmt').value = st.snSubjectFormat || '';
    if (document.activeElement !== $('#set-snsummary')) $('#set-snsummary').value = st.snSummary || '';
    $('#holidays').innerHTML = (st.holidays || []).map((d) => `<span class="pair">${esc(core.formatDate(new Date(d + 'T12:00:00'), 'ddd, MMM D, YYYY'))}<button data-d="${esc(d)}" title="Remove">${icon('x')}</button></span>`).join('') ||
      '<span class="hint">No days off added.</span>';
    $('#pin-status').textContent = st.pinHash ? 'A PIN is set. Private snippets show dots until you enter it.' : 'No PIN yet. You\'ll set one the first time you make a snippet private.';
    $('#pin-set').textContent = st.pinHash ? 'Change PIN' : 'Set PIN';
    $('#pin-remove').hidden = !st.pinHash;
    chrome.storage.local.get('sh_paused_until', (g) => {
      const paused = (g.sh_paused_until || 0) > Date.now();
      $('#pause-btn').textContent = paused ? 'Turn back on (paused until ' + core.formatDate(new Date(g.sh_paused_until), 'h:mm A') + ')' : 'Pause for an hour';
    });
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
      chrome.storage.local.set({ sh_last_export: Date.now() });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast('Backup downloaded');
    });
    $('#import').addEventListener('click', () => $('#import-file').click());
    $('#import-pack').addEventListener('click', () => $('#import-file').click());
    $('#import-sheet').addEventListener('click', () => $('#sheet-file').click());
    $('#sheet-file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importSheet(f); });
    $('#subscribe-pack').addEventListener('click', subscribeDialog);
    $$('#set-autobackup button').forEach((b) => b.addEventListener('click', async () => {
      data.settings.autoBackup = b.dataset.v;
      await flush();
      renderBackupInfo();
      if (b.dataset.v !== 'off') chrome.runtime.sendMessage({ type: 'backupNow' }, () => { void chrome.runtime.lastError; renderBackupInfo(); });
    }));
    $('#backup-now').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'backupNow' }, (r) => {
        void chrome.runtime.lastError;
        if (r && r.ok) toast('Saved ' + r.file + ' in Downloads/SnipHawk backups'); else toast('Couldn\'t save a backup' + (r && r.error ? ': ' + r.error : ''), 'error');
        renderBackupInfo();
      });
    });
    $('#subs').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const id = b.closest('.sub').dataset.f;
      if (b.dataset.act === 'check') return checkPackNow(id);
      const f = data.folders.find((x) => x.id === id);
      f.pack = { ...f.pack, url: '' };
      await flush();
      renderBackupInfo();
      renderFolders();
      toast('It won\'t update from the link anymore');
    });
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


  /* ------------------------------------------------------------ cheat sheet */

  // [code, what it does, example result]
  const CHEAT = [
    ['From the page (ServiceNow and other forms)', 'search', [
      ['[[%field(Caller)]]', 'A field from the record on screen, by its name as you see it', 'Dan Smith'],
      ['[[%field(Caller|first)]]', 'Just the first word (the first name)', 'Dan'],
      ['[[%field(Caller|last)]]', 'Just the last word (the last name)', 'Smith'],
      ['[[%field(Caller|upper)]]', 'In CAPITALS. Also |lower and |title (Title Case)', 'DAN SMITH'],
      ['[[%field(Caller/Requested for|first)]]', 'Tries each field in turn (put / between them) and uses the first one with something in it. Works on incidents, RITMs and SCTASKs', 'Dan'],
      ['[[%field(To|first)]]', 'In an email: the first name of the person it\'s going to, from the To box', 'dan.smith@… → Dan'],
      ['[[%field(To|name)]]', 'In an email: their full name from the address', 'Dan Smith'],
      ['[[%field(Caller|first|title)]]', 'Modifiers can be combined, left to right', 'Dan'],
      ['[[%field(Number)]]', 'The ticket number', 'INC0012345'],
      ['[[%field(Short description)]]', 'Any other field: Assignment group, Category, Priority, State, catalog item questions…', 'Printer jam'],
      ['[[%lastcomment]]', 'The customer\'s latest reply in the ticket\'s activity (not yours, not work notes)', 'It\'s still jamming'],
      ['[[%lastcomment|quote]]', 'The same, with each line starting with "> "', '> It\'s still jamming'],
      ['[[%lastcomment(any)]]', 'The newest entry of any kind. Also (work notes) and (comments)', ''],
      ['[[%ticketlink(Number)]]', 'A link to the record (set your address in Settings → ServiceNow)', 'INC0012345 (link)'],
      ['[[%portallink]]', 'A link to this ticket in the service portal, for customers', 'yourcompany.service-now.com/sp?id=ticket…'],
      ['[[%kb(KB0012345)]]', 'A knowledge article link. Add |portal for the portal version, or put a question to be asked: [[%kb(Article number)]]', 'KB0012345 (link)'],
      ['[[%url]]  [[%title]]  [[%domain]]', 'The page\'s address, title and site', ''],
      ['[[%u(param:sys_id)]]', 'Part of the address: host, path, q, hash, protocol, origin, or param:name', ''],
    ]],
    ['Filling fields and pressing buttons', 'form', [
      ['[[%set(Short description)]]Printer jam', 'Puts the text after it into a field by its name', ''],
      ['[[%set(Resolution code/Close code)]]', 'Tries each field name in turn', ''],
      ['[[%set(State)]]Resolved', 'Dropdowns pick the choice with that name', ''],
      ['[[%click(Save)]]', 'Clicks a button by its name', ''],
      ['[[%wait(1)]]', 'Waits a second between steps (or 500ms)', ''],
      ['[[%tab]]', 'Jumps to the next text box and keeps typing there', ''],
    ]],
    ['Only sometimes', 'filter', [
      ['[[%if(field:Priority=1)]]…[[%endif]]', 'Only when a field on the page matches. = starts with the value (1 matches "1 - Critical"), != is the opposite', ''],
      ['[[%if(field:Assignment group~Desk)]]…[[%endif]]', '~ means contains', ''],
      ['[[%if(field:Caller)]]…[[%endif]]', 'Only when the field has something in it', ''],
      ['[[%if(ticket=RITM)]]…[[%endif]]', 'Only on that kind of ticket: incident, RITM, SCTASK, change, problem, request…', ''],
      ['[[%if(Urgent)]]…[[%else]]…[[%endif]]', 'Shown when a fill-in checkbox is ticked, with [[%else]] for otherwise', ''],
      ['[[%if(Priority=High)]]…[[%endif]]', 'When a fill-in answer matches', ''],
      ['[[%if(day=Friday)]]…[[%endif]]', 'By day or time: day=Monday, weekday, weekend, time=morning, afternoon, evening, month=December', ''],
      ['[[%if(time=after 5pm)]]…[[%endif]]', 'By clock time: after 5pm, before 9am, or 9am-5pm (working hours)', ''],
      ['[[%pick]]A[[%or]]B[[%endpick]]', 'Picks one wording at random', ''],
    ]],
    ['Fill-in questions', 'form', [
      ['[[%input(Name)]]', 'A text box, asked before the snippet goes in. Add a starting answer: [[%input(Name|there)]]', ''],
      ['[[%paragraph(Details)]]', 'A bigger box for several lines', ''],
      ['[[%choice(Priority|Low|Medium|High)]]', 'A dropdown; the first choice is picked to start', ''],
      ['[[%check(Urgent| (urgent))]]', 'A checkbox that adds the text after | when ticked', ''],
      ['[[%datefield(Start date|MMMM D)]]', 'A date picker', 'January 5'],
      ['[[%track(Tracking number)]]', 'Asks for a tracking number and makes it a UPS, FedEx, USPS or DHL link', ''],
    ]],
    ['Dates and times', 'calendar', [
      ['[[%d(MMMM D, YYYY)]]', 'Today, in any format (letters below)', 'December 29, 2026'],
      ['[[%d(h:mm A)]]', 'The time', '2:05 PM'],
      ['[[%d(dddd|tomorrow)]]', 'After | : tomorrow, yesterday, next friday, last monday, in 3 days, +2 weeks, -1 month…', 'Wednesday'],
      ['[[%d(MMM D|+3 business days)]]', 'Business days skip weekends and your days off (Settings → Dates)', 'Jan 1'],
      ['[[%d(h:mm A z|@PT)]]', 'In another time zone: ET, CT, MT, PT, AZ, AKT, HT, UTC…', '11:05 AM PST'],
      ['[[%d(MMM D|from Start date +2 days)]]', 'Counted from a fill-in date question', ''],
      ['[[%d(MMM D|from field Start date -3 business days)]]', 'Counted from a date field on the page (like a RITM\'s Start date)', ''],
      ['[[%date]]  [[%time]]  [[%day]]  [[%month]]  [[%year]]', 'Quick versions', ''],
      ['YYYY YY · MMMM MMM MM M Mo · DD D Do', 'Year, month, day: 2026 26 · December Dec 12 12 12th · 09 9 9th', ''],
      ['dddd ddd dd · HH H hh h · mm ss · A a · z Z', 'Weekday, hours (24 or 12), minutes, seconds, AM/PM, zone', 'Tuesday Tue Tu · 14 14 02 2'],
      ['[text]', 'Words in brackets are kept as typed: [Due] MMM D', ''],
    ]],
    ['You and your clipboard', 'user', [
      ['[[%me(name)]]', 'From Settings → My info: name, first, last, title, email, phone, team, company, or your own', ''],
      ['[[%me(name|first)]]', 'Field modifiers work here too', ''],
      ['[[%p]]', 'What you last copied', ''],
      ['[[%p2]] … [[%p10]]', 'Earlier copies (needs clipboard history on)', ''],
      ['[[%greeting]]', 'Good morning, Good afternoon or Good evening', 'Good afternoon'],
      ['[[%qr(https://…)]]', 'A QR code picture of a link or text, in formatted boxes (|200 sets the size)', ''],
      ['[[%qr(wifi:Network:password)]]', 'A QR code that joins a Wi-Fi network', ''],
      ['[[%qr(me)]]', 'A QR code of your contact card from My info', ''],
    ]],
    ['Follow-ups and calls', 'alarm', [
      ['[[%remind(4 hours)]]', 'A reminder later (a notification that opens this page). Puts nothing in the text. Also 2 days, 3 business days, tomorrow…', ''],
      ['[[%remind(3 business days|Call Dan back)]]', 'With a note', ''],
      ['[[%timerstart]]', 'Starts the call timer (puts nothing in the text)', ''],
      ['[[%timer]]', 'How long the call has been', '6 minutes'],
      ['[[%timerstop]]', 'How long, and stops the timer', '6 minutes'],
      ['[[%timer(mm:ss)]]', 'As minutes:seconds. Also (h:mm:ss) and (minutes)', '06:12'],
    ]],
    ['TaskHawk', 'check', [
      ['[[%task(Call Dan back|tomorrow 9am)]]', 'Adds a TaskHawk task, due then (tied to the ticket on screen). Add |List for another list. Puts nothing in the text', ''],
      ['[[%tasks]]', 'This ticket\'s TaskHawk tasks, ✓ done and ☐ open. Also (done), (open), and |inline for one line', '✓ Ordered laptop\n☐ Ship laptop'],
      ['[[%donetoday]]', 'What you ticked off in TaskHawk today. [[%donetoday(ServiceNow)]] for one list', '- INC0012345: Printer jam'],
      ['[[%taskdone]]', 'Ticks off this ticket\'s TaskHawk tasks', ''],
      ['[[%timespent]]', 'Time on this ticket\'s TaskHawk timer (start it from the SnipHawk bar). Formats like [[%timer]]', '45 minutes'],
      ['[[%weekreport]]', 'TaskHawk\'s weekly report: tickets closed, still open, time worked. [[%weekreport(14)]] for two weeks', 'Closed: 12 tickets (9 incidents, 3 catalog tasks)…'],
      ['[[%strike]]  [[%strikedone]]', 'Three-strike follow-ups (TaskHawk for ServiceNow): which try this is, and tick off the current one', '2'],
      ['[[%checklist(Onboarding)]]', 'Adds your onboarding checklist (Settings → TaskHawk) as tasks, due dates from the Start date', ''],
      ['[[%remind(…)]]  [[%timerstop]]', 'Reminders become TaskHawk tasks, and stopped call timers are logged as done tasks (Settings → TaskHawk)', ''],
      ['Alt+Shift+N', 'Adds the ticket on screen to TaskHawk (also on the SnipHawk bar and right-click)', ''],
    ]],
    ['Numbers, links and extras', 'calc', [
      ['[[ 15% of 600 =]]', 'Math, worked out when it expands', '90'],
      ['[[5 GB in MB =]]', 'Unit conversions: data, length, weight, time, volume, speed, temperature', '5120 MB'],
      ['[[%counter(asset|4)]]', 'A number that goes up by one each time, 4 digits', '0007'],
      ['[[%password(16)]]', 'A new strong password. Also (12|simple), (16|words)', ''],
      ['[[%guid]]  [[%random(1-100)]]', 'A unique ID, a random number', ''],
      ['[[=brb]]', 'Another snippet\'s text, inside this one', ''],
      ['[[%c]]', 'Where the cursor ends up', ''],
      ['%name%', 'A blank to fill in after it expands; Tab jumps to the next one', ''],
    ]],
    ['Keys', 'keyboard', [
      ['Shift+Space', 'Expands the abbreviation before the cursor (change it in Settings)', ''],
      ['Ctrl+Shift+Space', 'The snippet picker. Type : for emoji, # for pinned clips and earlier copies, ! for text you typed before (draft rescue), > for commands', ''],
      ['sh go name', 'In the address bar: open a go link (Tools → Go links)', 'sh go pto'],
      ['>Ask Claude…', 'In the picker: write a question and claude.ai opens with it typed in (with the ticket\'s details on ServiceNow)', ''],
      ['Alt+Shift+K', 'Copies a summary of the ServiceNow ticket on screen (set it up in Settings → ServiceNow)', 'INC0012345 · Printer jam · Dan Smith'],
      ['Alt+Shift+T', 'Text tools for the selected text', ''],
      ['Alt+Shift+P', 'Pauses SnipHawk for an hour', ''],
    ]],
  ];

  let cheatWired = false;
  function renderCheat() {
    if (!cheatWired) {
      cheatWired = true;
      $('#cheat-q').addEventListener('input', renderCheat);
      $('#cheat-print').addEventListener('click', () => { $('#cheat-q').value = ''; renderCheat(); setTimeout(() => window.print(), 50); });
    }
    const box = $('#cheat');
    const q = ($('#cheat-q').value || '').trim().toLowerCase();
    const groups = CHEAT.map(([title, ic, rows]) => [title, ic, rows.filter(([c, w, e]) => !q || (c + ' ' + w + ' ' + e + ' ' + title).toLowerCase().includes(q))]).filter((g) => g[2].length);
    $('#cheat-jump').innerHTML = q ? '' : CHEAT.map(([t], i) => `<button class="chip" data-jump="${i}">${esc(t.replace(/ \(.*\)$/, ''))}</button>`).join('');
    box.innerHTML = groups.length ? groups.map(([title, ic, rows]) => `<div class="card cheat-card" data-g="${esc(title)}"><h2>${icon(ic)}${esc(title)}</h2><table>
      ${rows.map(([c, w, e]) => `<tr><td><button class="code" data-copy="${esc(c)}" title="Copy">${esc(c)}</button></td><td>${esc(w)}${e ? `<div class="ex">${esc(e)}</div>` : ''}</td></tr>`).join('')}
      </table></div>`).join('') : '<p class="hint">Nothing matches. Try a shorter word.</p>';
    $$('#cheat [data-copy]').forEach((b) => b.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(b.dataset.copy); toast('Copied ' + b.dataset.copy); } catch (e) { toast('Couldn\'t copy', 'error'); }
    }));
    $$('#cheat-jump [data-jump]').forEach((b) => b.addEventListener('click', () => {
      const card = $$('#cheat .cheat-card')[+b.dataset.jump];
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
  }

  /* ---------------------------------------------------------------- help */

  /** US federal holidays (with the weekday they're observed on). */
  function usHolidays(y) {
    const d = (m, day) => new Date(y, m, day);
    const nth = (m, wd, n) => { const x = new Date(y, m, 1); x.setDate(1 + ((wd - x.getDay() + 7) % 7) + (n - 1) * 7); return x; };
    const last = (m, wd) => { const x = new Date(y, m + 1, 0); x.setDate(x.getDate() - ((x.getDay() - wd + 7) % 7)); return x; };
    const observed = (x) => { const o = new Date(x); if (o.getDay() === 6) o.setDate(o.getDate() - 1); if (o.getDay() === 0) o.setDate(o.getDate() + 1); return o; };
    return [observed(d(0, 1)), nth(0, 1, 3), nth(1, 1, 3), last(4, 1), observed(d(5, 19)), observed(d(6, 4)), nth(8, 1, 1),
      nth(9, 1, 2), observed(d(10, 11)), nth(10, 4, 4), observed(d(11, 25))].map((x) => core.formatDate(x, 'YYYY-MM-DD'));
  }

  function meRow(k, v) {
    return `<div class="me-row" data-key="${esc(k)}"><input class="input me-k" placeholder="Name" value="${esc(k)}">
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
    const SN_TYPE_NAMES = { inc: 'Incidents', ritm: 'Requested items (RITM)', sctask: 'Catalog tasks (SCTASK)', req: 'Requests', chg: 'Changes', prb: 'Problems', task: 'Tasks', cs: 'Cases' };
    const snRows = Object.entries(st.sn || {}).sort((a, b) => b[1].saved - a[1].saved);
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
    const dupes = findDuplicates();
    const pool = data.snippets.filter((x) => !x.private && core.isActive(x));
    const dayNum = Math.floor(Date.now() / 864e5);
    const tip = pool.length ? pool[dayNum % pool.length] : null;

    $('#insights').innerHTML = `
      <div class="stat-tiles">
        <div class="stat"><span>Time saved</span><b>${timeText(totalSaved)}</b><small>${since ? 'since ' + esc(since) : 'so far'}</small></div>
        <div class="stat"><span>This week</span><b>${timeText(week.saved)}</b><small>${week.uses} snippet${week.uses === 1 ? '' : 's'} used</small></div>
        <div class="stat"><span>Snippets used</span><b>${totalUses.toLocaleString()}</b><small>${totalSaved.toLocaleString()} keystrokes saved</small></div>
        <div class="stat"><span>Typos fixed</span><b>${(st.typos || 0).toLocaleString()}</b><small>${data.settings.autocorrect === false ? 'Typo fixer is off' : 'as you typed'}</small></div>
      </div>
      ${snRows.length ? `<div class="card"><h2>${icon('layers')}In ServiceNow</h2>
        <table class="sn-types">${snRows.map(([t, v]) => `<tr><td><b>${esc(SN_TYPE_NAMES[t] || t.toUpperCase())}</b></td><td>${v.uses.toLocaleString()} snippet${v.uses === 1 ? '' : 's'}</td><td>${timeText(v.saved)} saved</td></tr>`).join('')}</table></div>` : ''}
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
        <div class="card"><h2>${icon('target')}Practice</h2>
          <p class="hint" style="margin-top:-4px">A quick quiz: see a snippet's text, type its abbreviation. The fastest way to remember them.</p>
          <button class="btn primary" id="practice-go">${icon('target')}Start practicing</button>
          ${tip ? `<div class="tod"><small>Snippet of the day</small><div><code>${esc(tip.name)}</code> ${esc(core.humanize(tip.body, lk).slice(0, 80))}</div></div>` : ''}
        </div>
        <div class="card"><h2>${icon('layers')}Possible duplicates</h2>
          ${dupes.length ? `<p class="hint" style="margin-top:-4px">These say the same or nearly the same thing.</p><div class="quiet">${dupes.map((d) => `<div class="dupe"><button class="quiet-item" data-open="${esc(d.a.id)}"><code>${esc(d.a.name)}</code></button><span class="hint">${d.score === 1 ? 'same as' : Math.round(d.score * 100) + '% like'}</span><button class="quiet-item" data-open="${esc(d.b.id)}"><code>${esc(d.b.name)}</code></button></div>`).join('')}</div>` : '<p class="hint">No duplicates found.</p>'}
        </div>
      </div>
      <div class="ins-grid">
        <div class="card"><h2>${icon('snippets')}Most used</h2>
          ${top.length ? `<table class="tbl"><tr><th>Snippet</th><th>Used</th><th>Saved</th><th>Last</th></tr>${top.map((r) => `<tr data-open="${esc(r.s.id)}"><td><code>${esc(r.s.name)}</code></td><td>${r.uses}</td><td>${timeText(r.saved)}</td><td>${agoText(r.last)}</td></tr>`).join('')}</table>` : '<p class="hint">Use a snippet and it shows up here.</p>'}
        </div>
        <div class="card"><h2>${icon('history')}Not used lately</h2>
          <p class="hint" style="margin-top:-4px">Not used in 60 days, or never. Worth a tidy-up?</p>
          ${quiet.length ? `<div class="quiet">${quiet.map((x) => `<button class="quiet-item" data-open="${esc(x.id)}"><code>${esc(x.name)}</code><span>${esc(core.humanize(x.body, lk).slice(0, 60))}</span><small>${agoText(((st.snippets || {})[x.id] || {}).last)}</small></button>`).join('')}</div>` : '<p class="hint">Every snippet has been used recently.</p>'}
        </div>
      </div>`;

    $('#practice-go').addEventListener('click', practice);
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

  /* ------------------------------------------------------- backups and subs */

  async function renderTaskHawk(known) {
    const r = known || await new Promise((res) => chrome.runtime.sendMessage({ type: 'thStatus' }, (x) => { void chrome.runtime.lastError; res(x); }));
    const el = $('#th-status');
    if (!el) return;
    const st = (r && r.state) || 'error';
    el.textContent = st === 'linked' ? `Linked with TaskHawk ${r.version || ''}${r.seeAll ? '' : ' (link again so SnipHawk can see your tasks)'}`.replace(/\s+\(/, ' (')
      : st === 'not-linked' ? 'TaskHawk is running. Click Link, then choose Allow in TaskHawk.'
      : st === 'no-taskhawk' ? 'TaskHawk isn\'t running on this PC. Open TaskHawk (1.5 or newer), then click Link.'
      : st === 'refused' ? 'TaskHawk didn\'t allow it. Click Link to ask again.'
      : (r && r.message) || 'Couldn\'t reach TaskHawk.';
    $('#th-link').textContent = st === 'linked' ? 'Link again' : 'Link with TaskHawk';
    $('#th-link').classList.toggle('primary', st !== 'linked');
    $('#th-unlink').hidden = st !== 'linked';
  }

  async function renderDesktopInfo() {
    const t = (await chrome.storage.local.get('sh_desktop_last')).sh_desktop_last;
    const el = $('#desktop-last');
    if (el) el.textContent = t ? core.formatDate(new Date(t), 'MMM D, h:mm A') : 'Not yet';
  }

  function saveDesktopNow(loud) {
    chrome.runtime.sendMessage({ type: 'desktopNow' }, (r) => {
      void chrome.runtime.lastError;
      if (r && r.ok) { if (loud) toast('Saved for SnipHawk Desktop'); }
      else toast('Couldn\'t save for SnipHawk Desktop' + (r && r.error ? ': ' + r.error : ''), 'error');
      renderDesktopInfo();
    });
  }

  async function renderBackupInfo() {
    $$('#set-autobackup button').forEach((b) => b.classList.toggle('on', b.dataset.v === (data.settings.autoBackup || 'weekly')));
    const info = (await chrome.storage.local.get('sh_backups')).sh_backups;
    $('#backup-last').textContent = info && info.last ? core.formatDate(new Date(info.last), 'dddd, MMMM D [at] h:mm A') + ' · Downloads/SnipHawk backups' : 'Never';
    const subs = data.folders.filter((f) => f.pack && f.pack.url);
    $('#subs-card').hidden = !subs.length;
    $('#subs').innerHTML = subs.map((f) => `<div class="sub" data-f="${esc(f.id)}">${icon('package')}
      <div><b>${esc(f.name)}</b> <span class="ftag">v${f.pack.version || 1}</span><small>${esc(f.pack.url)}</small>
      <small class="${f.pack.error ? 'err' : ''}">${f.pack.error ? 'Last check failed: ' + esc(f.pack.error) : f.pack.checked ? 'Checked ' + esc(core.formatDate(new Date(f.pack.checked), 'MMM D [at] h:mm A')) : ''}</small></div>
      <button class="btn sm" data-act="check">Check now</button><button class="btn sm ghost" data-act="stop">Stop updates</button></div>`).join('');
  }

  async function checkPackNow(folderId) {
    toast('Checking for updates…');
    const res = await new Promise((r) => chrome.runtime.sendMessage({ type: 'checkPacks', folderId }, (x) => { void chrome.runtime.lastError; r(x || {}); }));
    data = await store.load();
    renderAll();
    renderBackupInfo();
    const r = (res.results || [])[0];
    if (!r) return;
    if (r.error) toast('Couldn\'t update: ' + r.error, 'error');
    else toast(r.added || r.updated ? `${r.added} added, ${r.updated} updated${r.kept ? `, ${r.kept} kept as you changed them` : ''}` : 'Already up to date');
  }

  async function subscribeDialog() {
    const url = await dialog({
      title: 'Add a pack from a link', icon: 'link', okText: 'Add',
      message: 'Paste the link to a SnipHawk pack file, for example on a shared drive, SharePoint or GitHub. SnipHawk checks it once a day and adds updates, keeping snippets you changed yourself. Links that need you to be signed in work when you are signed in in this browser.',
      input: { label: 'Link to the pack file', placeholder: 'https://…/Team replies (SnipHawk pack).json', validate: (v) => (/^https?:\/\/\S+$/i.test(v) ? null : 'Use a full link starting with https://') },
    });
    if (!url) return;
    let file;
    try {
      const res = await fetch(url, { credentials: 'include', cache: 'no-store' });
      if (!res.ok) throw new Error('The link answered ' + res.status + '.');
      file = await res.json();
      if (!SH.packs.isPack(file)) throw new Error('That link isn\'t a SnipHawk pack file.');
    } catch (e) {
      dialog({ title: 'That pack couldn\'t be added', danger: true, message: e.message || String(e), buttons: [{ text: 'OK', value: true, primary: true }] });
      return;
    }
    await importPackFile(file, url);
  }

  /* ----------------------------------------------------- Excel/CSV import */

  async function importSheet(file) {
    let list;
    try {
      list = SH.sheet.rowsToSnippets(await SH.sheet.readSheetFile(file));
    } catch (e) {
      dialog({ title: 'That file couldn\'t be read', danger: true, message: e.message || String(e), buttons: [{ text: 'OK', value: true, primary: true }] });
      return;
    }
    if (!list.length) {
      dialog({ title: 'No snippets found', icon: 'grid', message: 'Put one snippet per row: the abbreviation in column A and the text in column B. A first row with titles like Abbreviation, Text, Folder, Tags, Note works too.', buttons: [{ text: 'OK', value: true, primary: true }] });
      return;
    }
    const clashes = list.filter((x) => data.snippets.some((y) => y.name.toLowerCase() === x.name.toLowerCase()));
    const choice = await dialog({
      title: `Import ${list.length} snippet${list.length === 1 ? '' : 's'}?`, icon: 'grid',
      message: `From ${file.name}: ${list.slice(0, 4).map((x) => x.name).join(', ')}${list.length > 4 ? '…' : ''}.${clashes.length ? ` ${clashes.length} already exist${clashes.length === 1 ? 's' : ''} (${clashes.slice(0, 3).map((x) => x.name).join(', ')}${clashes.length > 3 ? '…' : ''}).` : ''}`,
      buttons: clashes.length ? [
        { text: 'Cancel', value: null },
        { text: 'Skip those', value: 'skip' },
        { text: 'Update them', value: 'update', primary: true },
      ] : [{ text: 'Cancel', value: null }, { text: 'Import', value: 'add', primary: true }],
    });
    if (!choice) return;
    const folderFor = (name) => {
      if (!name) return null;
      let f = data.folders.find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (!f) { f = { id: 'f_' + store.uid(), name }; data.folders.push(f); }
      return f.id;
    };
    let added = 0;
    let updated = 0;
    for (const x of list) {
      const ex = data.snippets.find((y) => y.name.toLowerCase() === x.name.toLowerCase());
      if (ex) {
        if (choice !== 'update') continue;
        ex.body = x.body; delete ex.html; ex.updated = Date.now();
        if (x.tags.length) ex.tags = x.tags;
        if (x.note) ex.note = x.note;
        updated++;
        continue;
      }
      const s = { id: store.uid(), name: x.name, body: x.body, folderId: folderFor(x.folder), updated: Date.now() };
      if (x.tags.length) s.tags = x.tags;
      if (x.note) s.note = x.note;
      data.snippets.push(s);
      added++;
    }
    await flush('Before importing ' + file.name);
    folderFilter = 'all';
    renderAll();
    showView('snippets');
    toast(`${added} added${updated ? `, ${updated} updated` : ''}`);
  }

  /* ----------------------------------------------------------- duplicates */

  function findDuplicates() {
    const words = (s) => new Set((s.html ? rich.htmlToText(s.html) : s.body).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2));
    const sets = data.snippets.filter((s) => s.body.trim().length >= 12).map((s) => ({ s, w: words(s), key: core.phraseKey(s.body) }));
    const pairs = [];
    for (let i = 0; i < sets.length; i++) {
      for (let j = i + 1; j < sets.length; j++) {
        const a = sets[i];
        const b = sets[j];
        let same = 0;
        if (a.key === b.key) { pairs.push({ a: a.s, b: b.s, score: 1 }); continue; }
        if (!a.w.size || !b.w.size) continue;
        a.w.forEach((w) => { if (b.w.has(w)) same++; });
        const score = same / (a.w.size + b.w.size - same);
        if (score >= 0.8) pairs.push({ a: a.s, b: b.s, score });
      }
    }
    return pairs.sort((x, y) => y.score - x.score).slice(0, 12);
  }

  /* -------------------------------------------------------------- practice */

  async function practice() {
    const pool = data.snippets.filter((s) => !s.private && core.isActive(s) && s.body.trim()).sort(() => Math.random() - 0.5).slice(0, 10);
    if (pool.length < 2) { toast('Add a few snippets first', 'error'); return; }
    let i = 0;
    let right = 0;
    const lk = core.makeLookup(data.snippets, data.settings.caseSensitive);
    const back = document.createElement('div');
    back.className = 'dlg-backdrop';
    back.innerHTML = `<div class="dlg practice" role="dialog" aria-modal="true"><div class="dlg-body"><div class="dlg-icon">${icon('target')}</div>
      <div style="flex:1;min-width:0"><h3>Practice your abbreviations</h3><p id="pr-count"></p>
      <div class="pr-text" id="pr-text"></div>
      <label class="field"><span>Its abbreviation</span><input class="input ed-name" id="pr-in" autocomplete="off" spellcheck="false"></label>
      <div class="pr-msg" id="pr-msg"></div></div></div>
      <div class="dlg-actions"><button class="btn" data-a="skip">Show me</button><button class="btn" data-a="close">Done</button><button class="btn primary" data-a="check">Check</button></div></div>`;
    document.body.appendChild(back);
    const q = (x) => back.querySelector(x);
    let answered = false;
    const show = () => {
      if (i >= pool.length) {
        q('#pr-text').textContent = `You got ${right} of ${pool.length}. ${right === pool.length ? 'Perfect!' : right >= pool.length * 0.7 ? 'Nice work!' : 'Keep at it, it gets quick.'}`;
        q('#pr-in').parentElement.hidden = true;
        q('[data-a=skip]').hidden = true;
        q('[data-a=check]').hidden = true;
        q('#pr-msg').textContent = '';
        q('#pr-count').textContent = 'All done';
        return;
      }
      answered = false;
      q('#pr-count').textContent = `${i + 1} of ${pool.length} · ${right} right so far`;
      q('#pr-text').textContent = core.humanize(pool[i].body, lk).slice(0, 220);
      q('#pr-in').value = '';
      q('#pr-msg').textContent = '';
      q('#pr-msg').className = 'pr-msg';
      q('#pr-in').focus();
    };
    const check = () => {
      if (answered) { i++; show(); return; }
      const v = q('#pr-in').value.trim();
      const s = pool[i];
      const ok = data.settings.caseSensitive ? v === s.name : v.toLowerCase() === s.name.toLowerCase();
      answered = true;
      if (ok) right++;
      q('#pr-msg').className = 'pr-msg ' + (ok ? 'good' : 'bad');
      q('#pr-msg').textContent = ok ? 'Right! Press Enter for the next one.' : `It's “${s.name}”. Press Enter for the next one.`;
    };
    const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      if (e.key === 'Enter') { e.preventDefault(); if (i < pool.length) check(); else close(); }
    };
    document.addEventListener('keydown', onKey, true);
    q('[data-a=check]').addEventListener('click', check);
    q('[data-a=skip]').addEventListener('click', () => { if (!answered) { q('#pr-in').value = ''; check(); } else { i++; show(); } });
    q('[data-a=close]').addEventListener('click', close);
    show();
  }

  /* --------------------------------------------------------- starter packs */

  const STARTERS = {
    servicenow: { name: 'ServiceNow', icon: 'layers', blurb: 'Acknowledge, resolve (fields and all), reply, follow up with a reminder, three-strike follow-ups, call timer, portal and article links', list: [
      ['snack', 'Hi [[%field(Caller/Requested for|first)]],\n\nThank you for contacting [[%me(team)]]. I\'ve received [[%field(Number)]] and I\'m looking into it now. I\'ll update you by [[%d(h:mm A|+4 hours)]].\n\nThanks,\n[[%me(name)]]'],
      ['snres', 'Hi [[%field(Caller/Requested for|first)]],\n\nI\'m resolving [[%field(Number)]]: %what-was-done%.\n\nIf the problem comes back, just reply to this message and the ticket will reopen.\n\nThanks,\n[[%me(name)]]'],
      ['snfu', 'Hi [[%field(Caller/Requested for|first)]], following up on [[%field(Number)]] ([[%field(Short description)]]). %question%'],
      ['sncall', '[[%d(M/D/YYYY h:mm A)]] – Spoke with [[%field(Caller/Requested for)]]: %summary%'],
      ['snvm', '[[%d(M/D/YYYY h:mm A)]] – Called [[%field(Caller/Requested for)]] and left a voicemail asking them to call back about [[%field(Number)]].'],
      ['snpw', '[[%set(Short description)]]Password reset\n[[%set(Description)]][[%field(Caller/Requested for)]] asked for a password reset. Identity checked by %how%. Password reset and the user was told how to sign in.'],
      ['sn3', 'Hi [[%field(Caller/Requested for|first)]],\n\nWe haven\'t heard back about [[%field(Number)]], so we\'ll close it in 3 business days, on [[%d(dddd, MMMM D|+3 business days)]]. Reply any time before then if you still need help.\n\nThanks,\n[[%me(name)]]'],
      ['snreply', 'Hi [[%field(To/Caller/Requested for|first)]],\n\nThanks for getting back to me. You said:\n[[%lastcomment|quote]]\n\n[[%c]]\n\nThanks,\n[[%me(name)]]', ['email']],
      ['snresolveall', '[[%taskdone]][[%set(State)]]Resolved[[%set(Resolution code/Close code)]][[%choice(Resolution code|Solved (Permanently)|Solved (Work Around)|Solved Remotely (Permanently)|Not Solved (Not Reproducible))]][[%set(Resolution notes/Close notes)]][[%paragraph(What was done)]][[%set(Additional comments/Comments)]]Hi [[%field(Caller|first)]], this is resolved: [[%paragraph(What was done)]] If it comes back, just reply and the ticket will reopen.', ['incident']],
      ['snboth', '[[%set(Work notes)]][[%paragraph(Work note)]][[%set(Additional comments/Comments)]]Hi [[%field(Caller/Requested for|first)]], [[%paragraph(Update for the customer)]]'],
      ['snkb', 'Hi [[%field(To/Caller/Requested for|first)]],\n\nThis article walks through it step by step: [[%kb(Article number|portal)]]\n\nLet me know if you get stuck.\n\nThanks,\n[[%me(name)]]', ['email']],
      ['snstatus', 'Hi [[%field(To/Caller/Requested for|first)]],\n\nYou can see the status of [[%field(Number)]] any time here: [[%portallink]]\n\nThanks,\n[[%me(name)]]', ['email']],
      ['snwait', '[[%remind(3 business days|No reply yet on [[%field(Number)]])]]Hi [[%field(Caller/Requested for|first)]], I\'ve sent you a question about [[%field(Number)]]. Please reply when you can; I\'ll check back on [[%d(dddd|+3 business days)]].'],
      ['sncallstart', '[[%timerstart]][[%d(M/D/YYYY h:mm A)]] – Calling [[%field(Caller/Requested for)]]'],
      ['sncallend', 'Spoke with [[%field(Caller/Requested for)]] for [[%timerstop]]: %summary%'],
      ['snprogress', 'Hi [[%field(To/Caller/Requested for|first)]],\n\nHere\'s where [[%field(Number)]] stands:\n[[%tasks]]\n\nThanks,\n[[%me(name)]]', ['email']],
      ['sneod', 'Done today:\n[[%donetoday]]'],
      ['sntask', '[[%task(Follow up with [[%field(Caller/Requested for|first)]]|2 business days)]]I\'ll follow up on [[%d(dddd|+2 business days)]].'],
      ['snstrike1', '[[%strikedone]][[%set(Additional comments/Comments)]]Hi [[%field(Caller/Requested for|first)]], I\'m trying to reach you about [[%field(Number)]] ([[%field(Short description)]]). Please reply here or call me at [[%me(phone)]] when you can. (First try)', ['strike1']],
      ['snstrike2', '[[%strikedone]][[%set(Additional comments/Comments)]]Hi [[%field(Caller/Requested for|first)]], following up again on [[%field(Number)]]. I still need to hear from you to keep working on it. Please reply or call me at [[%me(phone)]]. (Second try)', ['strike2']],
      ['snstrike3', '[[%strikedone]][[%set(Additional comments/Comments)]]Hi [[%field(Caller/Requested for|first)]], this is my last try reaching you about [[%field(Number)]]. If I don\'t hear back by [[%d(dddd, MMMM D|+2 business days)]], I\'ll resolve the ticket. You can reply any time to reopen it. (Third try)', ['strike3']],
      ['snquiet', 'Hi [[%field(Caller/Requested for|first)]], checking in on [[%field(Number)]] ([[%field(Short description)]]). Is this still a problem, or can I close it?', ['followup']],
      ['snweek', '[[%weekreport]]'],
      ['snp1', '[[%if(field:Priority=1)]]This is a priority 1 ticket, so I\'m working on it now and will update you every hour.[[%else]]I\'m working on it and will update you by [[%d(h:mm A|+4 hours)]].[[%endif]]', ['incident']],
    ] },
    snonboard: { name: 'ServiceNow onboarding', icon: 'user', blurb: 'New-hire RITMs and SCTASKs: start date, manager, location and shipping, read from the request', list: [
      ['nhack', 'Hi [[%field(Requested for/To|first)]],\n\nI\'m setting up [[%field(New hire name/Employee name/Name of new hire)]]\'s equipment for their start on [[%d(dddd, MMMM D|from field Start date/Start Date)]]. The laptop will ship by [[%d(dddd, MMMM D|from field Start date -3 business days)]] to [[%field(Location/Shipping address/Office)]].\n\nThanks,\n[[%me(name)]]', ['ritm', 'sctask']],
      ['nhship', 'Hi [[%field(Requested for/To|first)]],\n\nThe equipment for [[%field(New hire name/Employee name)]] shipped today. Tracking: [[%track(Tracking number)]]\n\nIt should arrive before their start on [[%d(dddd, MMMM D|from field Start date)]].\n\nThanks,\n[[%me(name)]]', ['ritm', 'sctask']],
      ['nhnote', '[[%d(M/D/YYYY h:mm A)]] – Shipped [[%field(Model/Laptop model/Hardware)]] for [[%field(New hire name/Employee name)]] (start [[%d(M/D|from field Start date)]], manager [[%field(Manager)]]). Tracking [[%track(Tracking number)]].', ['sctask']],
      ['nhmgr', 'Hi [[%field(Manager|first)]],\n\n[[%field(New hire name/Employee name|first)]]\'s accounts and laptop are on track for [[%d(dddd, MMMM D|from field Start date)]].[[%if(field:Start date)]][[%else]] (I couldn\'t find the start date on the request; can you confirm it?)[[%endif]]\n\nThanks,\n[[%me(name)]]', ['ritm', 'sctask']],
      ['nhcheck', '[[%remind(1 business day|Check the laptop arrived for [[%field(New hire name/Employee name)]])]]Laptop shipped; I\'ll check tomorrow that it arrived.', ['sctask']],
    ] },
    onboarding: { name: 'IT onboarding', icon: 'user', blurb: 'Welcome email, accounts ready, laptop shipped, first-day checklist, temporary password', list: [
      ['obwelcome', 'Hi [[%input(New hire first name)]],\n\nWelcome to [[%me(company)]]! I\'m [[%me(first)]] from IT, and I\'ll help get you set up before your first day on [[%datefield(Start date|dddd, MMMM D)]].\n\nYour laptop will ship by [[%d(dddd, MMMM D|from Start date -3 business days)]]. If you have any questions before then, just reply to this email.\n\nThanks,\n[[%me(name)]]\n[[%me(title)]]'],
      ['obship', 'Hi [[%input(First name)]],\n\nYour [[%choice(Device|laptop|laptop and monitor|replacement laptop|accessories)]] shipped today with [[%choice(Carrier|UPS|FedEx|USPS)]]. You can track it here: [[%track(Tracking number)]]\n\nIt should arrive in about [[%choice(Days|2|3|5)]] business days. Please reply once it arrives.\n\nThanks,\n[[%me(name)]]'],
      ['obaccounts', 'Hi [[%input(First name)]],\n\nYour accounts are ready:\n- Username: [[%input(Username)]]\n- Email: [[%input(Email)]]\n[[%if(Temporary password)]]- Your temporary password will be sent separately. You\'ll be asked to change it the first time you sign in.\n[[%endif]]\nOn your first day, sign in and set up multi-factor authentication when asked.\n\nThanks,\n[[%me(name)]]'],
      ['obtemp', '[[%password(16)]]'],
      ['obday1', 'First-day checklist for [[%input(Name)]] ([[%datefield(Start date|MMM D)]]):\n- [ ] Laptop powered on and signed in\n- [ ] Multi-factor authentication set up\n- [ ] Email and calendar working\n- [ ] Teams signed in\n- [ ] VPN tested\n- [ ] Printer added\n- [ ] Questions answered'],
      ['obreturn', 'Hi [[%input(First name)]],\n\nPlease send back your [[%choice(Device|laptop|laptop and charger|monitor)]] by [[%d(dddd, MMMM D|+5 business days)]]. A prepaid label is attached; just drop the box at any [[%choice(Carrier|UPS|FedEx)]] location.\n\nThanks,\n[[%me(name)]]'],
    ] },
    email: { name: 'Email replies', icon: 'snippets', blurb: 'Greetings, thanks, follow-ups, out of office, meeting times, sign-offs', list: [
      ['ehi', '[[%greeting]] [[%input(Name)]],\n\n'],
      ['ety', 'Thank you for reaching out. [[%pick]]I\'ll look into this and get back to you shortly.[[%or]]I\'m on it and will follow up soon.[[%or]]I\'ll take a look and let you know what I find.[[%endpick]]'],
      ['efu', 'Hi [[%input(Name)]],\n\nJust following up on my email from [[%d(dddd|last friday)]]. [[%input(Question)]]\n\nThanks!'],
      ['eooo', 'Thanks for your email. I\'m out of the office until [[%datefield(Back on|dddd, MMMM D)]] with limited access to email. [[%if(Urgent contact)]]For anything urgent, please contact [[%input(Urgent contact)]].[[%endif]]'],
      ['emeet', 'Would [[%d(dddd, MMMM D [at] h:00 A|next business day)]] ([[%d(h:00 A z|next business day @PT)]]) work for a quick call?'],
      ['ebye', '[[%if(day=Friday)]]Have a great weekend![[%else]]Thanks![[%endif]]\n[[%me(name)]]'],
    ] },
    teams: { name: 'Teams & Outlook', icon: 'speech', blurb: 'Quick chat replies, status updates, meeting notes', list: [
      ['tbrb', 'Be right back, give me [[%choice(Minutes|5|10|15)]] minutes.'],
      ['tlook', 'Looking into it now 👀'],
      ['tdone', 'All done ✅ Let me know if anything else comes up.'],
      ['tcall', 'Can you jump on a quick call?'],
      ['tnotes', 'Meeting notes – [[%d(MMM D, YYYY)]]\n\nAttendees: %attendees%\n\nDecisions:\n- \n\nAction items:\n- '],
      ['tstatus', 'Status update ([[%d(dddd)]]):\n- Done: %done%\n- Working on: %doing%\n- Blocked: none'],
    ] },
  };

  async function addStarter(key) {
    const st = STARTERS[key];
    let folder = data.folders.find((f) => f.name === st.name && !f.parentId);
    if (!folder) { folder = { id: 'f_' + store.uid(), name: st.name }; data.folders.push(folder); }
    let added = 0;
    for (const [name, body, tags] of st.list) {
      if (data.snippets.some((x) => x.name.toLowerCase() === name)) continue;
      data.snippets.push({ id: store.uid(), name, body, folderId: folder.id, updated: Date.now(), ...(tags ? { tags } : {}) });
      added++;
    }
    await flush(`Before adding ${st.name} starter snippets`);
    folderFilter = folder.id;
    selectedId = (data.snippets.find((x) => x.folderId === folder.id) || {}).id || null;
    renderAll();
    showView('snippets');
    toast(added ? `Added ${added} ${st.name} snippets` : 'You already have them');
  }

  /* --------------------------------------------------------------- packs */

  const packSig = (x) => core.hash(JSON.stringify([x.name, x.body, x.html || '', x.variants || []]));

  async function exportPack(folderId) {
    const f = data.folders.find((x) => x.id === folderId);
    const ids = folderAndChildren(folderId);
    const list = data.snippets.filter((x) => ids.has(x.folderId));
    if (!list.length) { toast('That folder is empty', 'error'); return; }
    const mine = f.pack && f.pack.mine;
    const name = await dialog({
      title: `Share “${f.name}” as a pack`, icon: 'package', okText: 'Download pack',
      message: `${list.length} snippet${list.length === 1 ? '' : 's'}${ids.size > 1 ? ', including the folders inside it' : ''}. Send the file to teammates (or put it on a shared drive and they add it by link). Share it again after changes and their copies update, keeping anything they changed themselves.${mine ? ` This will be version ${(f.pack.version || 1) + 1}.` : ''}`,
      input: { label: 'Pack name', value: f.pack ? f.pack.name : f.name, validate: (v) => !v ? 'Give the pack a name.' : null },
    });
    if (!name) return;
    const pack = {
      id: f.pack && f.pack.id ? f.pack.id : 'pk_' + store.uid(),
      name,
      version: f.pack ? (f.pack.version || 1) + 1 : 1,
      author: (data.settings.me || {}).name || '',
      updated: new Date().toISOString(),
    };
    f.pack = { ...(f.pack || {}), ...pack, mine: true };
    await flush();
    const file = SH.packs.buildPack(data, folderId, pack);
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${name.replace(/[\\/:*?"<>|]+/g, '-')} (SnipHawk pack).json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    renderFolders();
    toast(`Pack v${pack.version} downloaded`);
  }

  async function importPack(file) { return importPackFile(file, ''); }

  async function importPackFile(file, url) {
    const p = file.pack || {};
    const existing = data.folders.find((x) => x.pack && x.pack.id === p.id);
    if (existing && existing.pack.version >= p.version && !existing.pack.mine && !url) {
      const again = await dialog({ title: 'You already have this version', icon: 'package', okText: 'Add again anyway', message: `“${p.name}” version ${existing.pack.version} is already added.` });
      if (!again) return;
    }
    const r = SH.packs.mergePack(data, file, { url });
    await flush(`Before adding pack ${p.name}`);
    folderFilter = r.folder.id;
    renderAll();
    renderBackupInfo();
    showView('snippets');
    const parts = [];
    if (r.added) parts.push(`${r.added} added`);
    if (r.updated) parts.push(`${r.updated} updated`);
    if (r.kept) parts.push(`${r.kept} kept as you changed them`);
    dialog({
      title: `${r.isUpdate ? 'Updated' : 'Added'} “${p.name}” v${p.version || 1}`, icon: 'package',
      message: (parts.join(', ') || 'Nothing changed') + '.' + (url ? ' It will update from the link every day.' : '') + (r.clashes.length ? ` Heads up: you already had snippets named ${r.clashes.slice(0, 5).join(', ')}, so only one of each will expand.` : ''),
      buttons: [{ text: 'OK', value: true, primary: true }],
    });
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
          ${row('[[%field(To|first)]]', 'In an email (like ServiceNow\'s ⋯ → Email), the first name of the person it\'s going to, from the To box: <code>dan.smith@company.com</code> or <code>Dan Smith &lt;dan.smith@…&gt;</code> gives <code>Dan</code>')}
          ${row('[[%field(Caller/Requested for|first)]]', 'Tries each field in turn and uses the first one that has something in it, so one snippet works on incidents (Caller) and on RITMs and SCTASKs (Requested for)')}
          ${row('[[%lastcomment]]', 'The customer\'s latest reply from the ticket\'s activity; <code>|quote</code> quotes it')}
          ${row('[[%portallink]]  [[%kb(KB0012345)]]', 'A service portal link to this ticket, and a knowledge article link')}
          ${row('[[%if(field:Priority=1)]]…[[%endif]]', 'Only when a field matches; <code>[[%if(ticket=RITM)]]</code> for a ticket type')}
          ${row('[[%remind(3 business days)]]  [[%timerstop]]', 'A follow-up reminder, and the call timer')}
          ${row('Alt+Shift+K', 'Copies "INC0012345 · Printer jam · Dan Smith" for Teams. Tag snippets incident, ritm or sctask to see them first on those tickets')}
          ${row('Alt+Shift+N  [[%task(…)]]  [[%tasks]]', 'With TaskHawk linked (Settings → TaskHawk): the ticket as a task, tasks from snippets, and the ticket\'s tasks in a reply')}
          ${row('[[%tab]]', 'Jumps to the next text box and keeps typing there, to fill several fields at once (for example Short description, then Description). Use the <b>Next field</b> button.')}
          ${row(data.settings.pickerHotkey || 'Ctrl+Shift+Space', 'Opens a searchable list of your snippets at the cursor, for when you can\'t remember an abbreviation')}
        </table>
        <p style="margin-top:12px">Work notes and comments are plain text, so formatted snippets go in as words there. Email and knowledge articles keep the formatting. Every code is on the <a href="#cheat" data-go="cheat">Cheat sheet</a>.</p>
        </div>
      <div class="card"><h2>${icon('package')}Starter snippets</h2>
        <p>Ready-made folders to start from. Edit them however you like; your own snippets aren't touched.</p>
        <div class="starters">${Object.entries(STARTERS).map(([k, v]) => `<button class="tile" data-starter="${k}">${icon(v.icon)}<b>${esc(v.name)}</b><small>${esc(v.blurb)}</small></button>`).join('')}</div></div>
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
      <div class="card"><h2>${icon('form')}Filling whole forms</h2>
        <p><code>[[%set(Category)]]Hardware</code> puts “Hardware” into the field labeled Category: text boxes get the text, dropdowns pick the matching choice and checkboxes tick for “yes”. Follow with more <code>[[%set(…)]]</code> steps, <code>[[%click(Save)]]</code> to press a button and <code>[[%wait(1)]]</code> to give the page a second. Right-click a filled-in form and choose <b>Save this form as a snippet</b> to make one automatically.</p></div>
      <div class="card"><h2>${icon('keyboard')}Shortcuts and the picker</h2>
        <p><b>${esc(data.settings.pickerHotkey || 'Ctrl+Shift+Space')}</b> opens the picker: favorites, this site's snippets and recent ones first. Type <code>:</code> for emoji and symbols, <code>#</code> for your recent copies, <code>&gt;</code> for commands. <b>Alt+Shift+T</b> opens text tools for the selected text (case, tidy, bullets, sort…), <b>Alt+Shift+P</b> pauses SnipHawk. Any snippet can have its own shortcut under <b>Snippet options</b>, or expand without the hotkey.</p></div>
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
        ${row('[[%d(MMM D|in 3 business days)]]', 'Business days skip weekends and the days off in Settings → Dates')}
        ${row('[[%d(h:mm A z|@PT)]]', 'A time in another time zone (ET, CT, MT, PT, AZ, AKT, HT, UTC…), like 7:00 AM PST')}
        ${row('[[%d(MMM D|from Start date -3 days)]]', 'A date counted from a fill-in date question')}
        ${row('[[%track(Tracking number)]]', 'A UPS, FedEx, USPS or DHL tracking link (asks for the number, or put the number in)')}
        ${row('[[%password(16)]]', 'A new strong password each time. Also <code>(12|simple)</code> and <code>(16|words)</code>; <code>[[%guid]]</code> is a unique ID; <code>[[%random(1-100)]]</code> or <code>[[%random(a|b|c)]]</code>')}
        ${row('[[%counter(asset|4)]]', 'A number that goes up by one each time: 0001, 0002…')}
        ${row('[[%p2]] … [[%p10]]', 'Earlier copies: [[%p2]] is what you copied before the last thing')}
        ${row('[[%ticketlink(Number)]]', 'A link to the ServiceNow record (set your address in Settings)')}
        ${row('[[5 GB in MB =]]', 'Unit conversions: data, length, weight, time, volume, speed and temperature (72 F to C)')}
        ${row('[[%if(day=Friday)]]…[[%endif]]', 'Sections by day or time: day=Monday, weekend, weekday, time=morning, month=December')}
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
    $$('#help [data-starter]').forEach((b) => b.addEventListener('click', () => addStarter(b.dataset.starter)));
    $$('#help [data-go]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); showView(a.dataset.go); }));
  }


  /* ---------------------------------------------- make a snippet a template */

  /** Above the editor: things that change from ticket to ticket, ticked, to swap for fill-ins. */
  function showTemplateBar(fromTool) {
    const s = data.snippets.find((x) => x.id === selectedId);
    if (!s) return;
    const text = s.html ? rich.htmlToText(s.html) : s.body;
    const ideas = core.templateIdeas(text, data.settings.me || {});
    const old = $('#ed-tpl');
    if (old) old.remove();
    if (!ideas.length) { if (fromTool) toast('Nothing to swap: no names, ticket numbers, dates, emails or phone numbers found'); return; }
    const bar = document.createElement('div');
    bar.className = 'tpl-bar';
    bar.id = 'ed-tpl';
    bar.innerHTML = `<b>${icon('wand')}Make it a template</b><p class="hint">Tick what should change each time. SnipHawk swaps it for a code that fills in by itself or asks you.</p>`
      + ideas.map((x, i) => `<label class="mini-chk tpl-row"><input type="checkbox" data-i="${i}" checked><span><code>${esc(x.find)}</code> → <code>${esc(x.replace)}</code> <small>${esc(x.why)}</small></span></label>`).join('')
      + `<div class="inline" style="margin-top:8px"><button class="btn primary sm" id="tpl-go">Swap the ticked ones</button><button class="btn sm ghost" id="tpl-no">Not now</button></div>`;
    $('#editor').prepend(bar);
    $('#tpl-no').addEventListener('click', () => bar.remove());
    $('#tpl-go').addEventListener('click', async () => {
      const picked = $$('#ed-tpl input:checked').map((c) => ideas[+c.dataset.i]);
      if (!picked.length) { bar.remove(); return; }
      await flush('Before making ' + s.name + ' a template');
      // Longest first, so "Pat Example" is swapped before "Pat".
      picked.sort((a, b) => b.find.length - a.find.length);
      for (const x of picked) {
        const re = new RegExp(x.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
        if (s.body) s.body = s.body.replace(re, x.replace);
        if (s.html) s.html = replaceInHtml(s.html, re, x.replace).html;
      }
      if (s.html && !s.body) s.body = rich.htmlToText(s.html);
      s.updated = Date.now();
      await flush();
      renderList();
      renderEditor();
      toast(`Swapped ${picked.length} thing${picked.length === 1 ? '' : 's'} for fill-ins`);
    });
  }

  /* ----------------------------------------------------------------- Tools */

  let toolsWired = false;
  function renderTools() {
    if (!toolsWired) { toolsWired = true; wireTools(); }
    renderFindReplace();
    renderMergeSnippets();
    renderGoLinks();
    renderExpansions();
  }

  // Find and replace: in plain text, formatted text (only the words, never the formatting) and site versions.
  const reEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function findRe() {
    const f = $('#fr-find').value;
    if (!f) return null;
    const src = $('#fr-word').checked ? `(?<![\\p{L}\\p{N}_])${reEsc(f)}(?![\\p{L}\\p{N}_])` : reEsc(f);
    return new RegExp(src, 'gu' + ($('#fr-case').checked ? '' : 'i'));
  }
  function replaceInHtml(html, re, to) {
    const doc = new DOMParser().parseFromString('<body>' + html + '</body>', 'text/html');
    let n = 0;
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const v = t.nodeValue.replace(re, () => { n++; return to; });
      if (n) t.nodeValue = v;
    }
    return { html: doc.body.innerHTML, n };
  }
  const countIn = (text, re) => (String(text || '').match(re) || []).length;
  function frMatches() {
    const re = findRe();
    if (!re) return [];
    const out = [];
    for (const sn of data.snippets) {
      const parts = [sn, ...(sn.variants || [])];
      const n = parts.reduce((a, x) => a + Math.max(countIn(x.body, re), x.html ? countIn(rich.htmlToText(x.html), re) : 0), 0);
      if (n) out.push({ sn, n });
    }
    return out;
  }
  function renderFindReplace() {
    const re = findRe();
    const list = $('#fr-list');
    const hits = frMatches();
    $('#fr-go').disabled = !hits.length;
    $('#fr-go').textContent = hits.length ? `Replace in ${hits.length} snippet${hits.length === 1 ? '' : 's'}` : 'Replace';
    if (!re) { list.innerHTML = ''; return; }
    if (!hits.length) { list.innerHTML = '<p class="hint">Not found in any snippet.</p>'; return; }
    const to = $('#fr-repl').value;
    list.innerHTML = hits.slice(0, 50).map(({ sn, n }) => {
      const locked = sn.private && data.settings.pinHash;
      const text = locked ? '' : String(sn.body || rich.htmlToText(sn.html || ''));
      re.lastIndex = 0;
      const m = re.exec(text);
      let ctx = '';
      if (m) {
        const a = Math.max(0, m.index - 40), b = Math.min(text.length, m.index + m[0].length + 40);
        ctx = (a ? '…' : '') + esc(text.slice(a, m.index)) + `<del>${esc(m[0])}</del><ins>${esc(to)}</ins>` + esc(text.slice(m.index + m[0].length, b)) + (b < text.length ? '…' : '');
      }
      return `<div class="fr-item"><b>${esc(sn.name)}</b> · ${n} time${n === 1 ? '' : 's'}${locked ? ' · private' : ''}<div class="ctx">${ctx}</div></div>`;
    }).join('') + (hits.length > 50 ? `<p class="hint">…and ${hits.length - 50} more.</p>` : '');
  }
  async function doFindReplace() {
    const re = findRe();
    const hits = frMatches();
    if (!re || !hits.length) return;
    const to = $('#fr-repl').value;
    await flush(`Before replacing "${$('#fr-find').value}"`);
    let total = 0;
    for (const { sn } of hits) {
      for (const x of [sn, ...(sn.variants || [])]) {
        if (x.body) x.body = x.body.replace(re, () => { total++; return to; });
        if (x.html) { const r = replaceInHtml(x.html, re, to); x.html = r.html; if (!x.body) total += r.n; }
      }
      sn.updated = Date.now();
    }
    await flush();
    renderList();
    toast(`Replaced ${total} time${total === 1 ? '' : 's'} in ${hits.length} snippet${hits.length === 1 ? '' : 's'}. Undo it from Backup & restore → Earlier versions.`);
    $('#fr-find').value = '';
    $('#fr-repl').value = '';
    renderFindReplace();
  }

  // Fill from a list: one filled-in copy of a snippet per row.
  let mmRows = null;
  function renderMergeSnippets() {
    const sel = $('#mm-snip');
    const cur = sel.value;
    const list = data.snippets.filter((x) => !(x.private && data.settings.pinHash)).sort((a, b) => a.name.localeCompare(b.name));
    sel.innerHTML = '<option value="">Choose a snippet…</option>' + list.map((x) => `<option value="${esc(x.id)}">${esc(x.name)} — ${esc(readable(x.body).replace(/\s+/g, ' ').slice(0, 40))}</option>`).join('');
    sel.value = cur;
  }
  const normKey = (t) => String(t || '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  async function runMerge() {
    const sn = data.snippets.find((x) => x.id === $('#mm-snip').value);
    const map = $('#mm-map');
    const outBox = $('#mm-out');
    $('#mm-acts').hidden = true;
    outBox.innerHTML = '';
    if (!sn) { map.innerHTML = ''; return; }
    const lookup = core.makeLookup(data.snippets, data.settings.caseSensitive);
    const fields = core.parseForm(sn.body, (n) => lookup(n));
    const holes = core.placeholderNames(sn.body);
    const wanted = [...fields.map((f) => ({ kind: 'form', key: f.key, label: f.label })), ...holes.map((h) => ({ kind: 'ph', key: h, label: h }))];
    if (!mmRows) {
      map.innerHTML = wanted.length ? 'Fill-in boxes: ' + wanted.map((w) => `<span class="tag">${esc(w.label)}</span>`).join('') + ' <span class="hint">Now choose a file with these as column names.</span>'
        : '<span class="hint">This snippet has no fill-in boxes or %placeholders%, so every copy would be the same.</span>';
      return;
    }
    const head = mmRows[0].map(normKey);
    const col = (w) => head.findIndex((h) => h === normKey(w.label) || h === normKey(w.key));
    map.innerHTML = wanted.map((w) => `<span class="tag${col(w) < 0 ? ' miss' : ''}" title="${col(w) < 0 ? 'No column with this name: left blank' : 'From column ' + esc(mmRows[0][col(w)])}">${esc(w.label)}${col(w) < 0 ? ' (no column)' : ''}</span>`).join('');
    const rows = mmRows.slice(1).filter((r) => r.some((x) => String(x || '').trim()));
    const results = [];
    for (const r of rows.slice(0, 500)) {
      const form = {};
      const val = (w) => { const i = col(w); return i < 0 ? '' : String(r[i] ?? ''); };
      fields.forEach((f) => { const w = wanted.find((x) => x.kind === 'form' && x.key === f.key); const v = val(w); form[f.key] = f.type === 'check' ? /^(1|y|yes|true|x|✓)$/i.test(v.trim()) : v; });
      const ctx = { getSnippet: (n) => lookup(n), me: data.settings.me || {}, holidays: data.settings.holidays || [], form, getClipboard: async () => '' };
      let text = (await core.expandBody(sn.body, ctx)).text.split(core.TAB_MARK).join('\t');
      holes.forEach((h) => { const v = val({ key: h, label: h }); if (v) text = text.split('%' + h + '%').join(v); });
      results.push(text.replace(/\u0002/g, ''));
    }
    outBox.innerHTML = results.map((t, i) => `<div class="mm-row"><pre>${esc(t)}</pre><button class="btn sm" data-mm="${i}">${icon('copy')}Copy</button></div>`).join('');
    outBox.onclick = async (e) => {
      const b = e.target.closest('[data-mm]');
      if (!b) return;
      await navigator.clipboard.writeText(results[+b.dataset.mm]);
      b.innerHTML = icon('check') + 'Copied';
    };
    $('#mm-acts').hidden = !results.length;
    $('#mm-count').textContent = `${results.length} cop${results.length === 1 ? 'y' : 'ies'}` + (rows.length > 500 ? ' (the first 500 rows)' : '');
    $('#mm-copyall').onclick = async () => { await navigator.clipboard.writeText(results.join('\n\n')); toast(`Copied all ${results.length}`); };
    $('#mm-download').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([results.join('\n\n----------\n\n')], { type: 'text/plain' }));
      a.download = `${sn.name}-filled.txt`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    };
  }

  // Go links: "sh go pto" in the address bar.
  function renderGoLinks() {
    const links = data.settings.goLinks || [];
    $('#go-list').innerHTML = links.length ? links.map(([n, u], i) => `<div class="go-item"><b>go ${esc(n)}</b><a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a><button class="icon-btn" data-go-del="${i}" title="Remove">${icon('trash')}</button></div>`).join('')
      : '<p class="hint">No go links yet.</p>';
  }

  // Recent expansions (kept by SnipHawk's background, on this computer).
  async function renderExpansions() {
    const list = (await chrome.storage.local.get('sh_expansions')).sh_expansions || [];
    const when = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : new Date(t).toLocaleDateString(); };
    $('#exp-list').innerHTML = list.length ? list.map((x, i) => `<div class="exp-item"><b>${esc(x.name)}</b><span class="t">${esc(x.site || '')}${x.text ? ' · ' + esc(x.text.slice(0, 90)) : ''}</span><small>${when(x.time)}</small>${x.text ? `<button class="icon-btn" data-exp="${i}" title="Copy">${icon('copy')}</button>` : ''}</div>`).join('')
      : `<p class="hint">${data.settings.expansionLog === false ? 'Turned off in Settings → Typing helpers.' : 'Nothing yet.'}</p>`;
    $('#exp-list').onclick = async (e) => {
      const b = e.target.closest('[data-exp]');
      if (!b) return;
      await navigator.clipboard.writeText(list[+b.dataset.exp].text);
      toast('Copied');
    };
  }

  function wireTools() {
    ['#fr-find', '#fr-repl'].forEach((id) => $(id).addEventListener('input', renderFindReplace));
    ['#fr-case', '#fr-word'].forEach((id) => $(id).addEventListener('change', renderFindReplace));
    $('#fr-go').addEventListener('click', doFindReplace);
    $('#mm-snip').addEventListener('change', runMerge);
    $('#mm-pick').addEventListener('click', () => $('#mm-file').click());
    $('#mm-file').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try { mmRows = await SH.sheet.readSheetFile(file); } catch (err) { toast('Couldn\'t read that file: ' + (err.message || err), 'error'); return; }
      if (!mmRows || mmRows.length < 2) { toast('That file needs a header row and at least one more row', 'error'); mmRows = null; return; }
      $('#mm-file-name').textContent = `${file.name} · ${mmRows.length - 1} row${mmRows.length === 2 ? '' : 's'}`;
      runMerge();
    });
    $('#go-add').addEventListener('click', () => {
      const n = $('#go-name').value.trim().toLowerCase().replace(/^go\s+/, '');
      let u = $('#go-url').value.trim();
      if (u && !/^[a-z]+:\/\//i.test(u)) u = 'https://' + u;
      if (!n || /\s/.test(n) || !u) { toast('Give it a one-word name and an address', 'error'); return; }
      data.settings.goLinks = [...(data.settings.goLinks || []).filter(([x]) => x !== n), [n, u]];
      $('#go-name').value = ''; $('#go-url').value = '';
      flush(); renderGoLinks();
    });
    $('#go-list').addEventListener('click', (e) => {
      const b = e.target.closest('[data-go-del]');
      if (!b) return;
      data.settings.goLinks.splice(+b.dataset.goDel, 1);
      flush(); renderGoLinks();
    });
    $('#exp-clear').addEventListener('click', async () => { await chrome.storage.local.remove('sh_expansions'); renderExpansions(); });
  }

  boot();
})();
