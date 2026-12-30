/*
 * SnipHawk content script: expands snippets, fills placeholders, evaluates [[math]],
 * auto-closes brackets and quotes, and optionally turns Tab into spaces.
 * © Bytehawk Studio
 */
(function () {
  'use strict';
  // One SnipHawk per page. After an update the old copy is cut off from the extension;
  // the new copy (injected into open tabs on update) switches it off and takes over.
  const alive = () => { try { return !!chrome.runtime.id; } catch (e) { return false; } };
  const version = (() => { try { return chrome.runtime.getManifest().version; } catch (e) { return ''; } })();
  const prev = window.__snipHawk;
  if (prev && prev.version === version && prev.alive()) return;
  if (prev) try { prev.stop(); } catch (e) { /* already gone */ }

  const { core, store, rich } = globalThis.SH;

  let settings = { ...store.DEFAULT_SETTINGS };
  let snippets = [];
  let lookup = () => null;
  let activeSnippets = [];   // in season right now
  let coverTips = [];        // plain snippets long enough to suggest when typed out by hand
  let active = false;
  let session = null; // placeholder session: { el, names, from }
  let lastExp = null; // the last expansion, for Backspace-to-undo
  let folders = [];
  let lookupAuto = () => null; // snippets that expand without the hotkey
  let shortcuts = [];          // snippets with their own keyboard shortcut
  let paused = false;

  async function refresh() {
    try {
      const data = await store.load();
      settings = data.settings;
      snippets = data.snippets;
      lookup = core.makeLookup(snippets, settings.caseSensitive);
      const now = new Date();
      activeSnippets = snippets.filter((x) => core.isActive(x, now));
      coverTips = activeSnippets
        .filter((x) => !x.variants && x.body.length >= 15 && !/\[\[|%[A-Za-z][\w-]*%/.test(x.body) && x.name.length < x.body.length - 5)
        .map((x) => ({ s: x, key: core.phraseKey(x.body) }))
        .filter((x) => x.key.length >= 15);
      folders = data.folders;
      lookupAuto = core.makeLookup(activeSnippets.filter((x) => x.autoExpand), settings.caseSensitive);
      shortcuts = activeSnippets.filter((x) => x.shortcut).map((x) => ({ hk: x.shortcut, s: x }));
      const pu = (await chrome.storage.local.get('sh_paused_until')).sh_paused_until || 0;
      paused = pu > Date.now();
      if (paused) setTimeout(refresh, Math.min(pu - Date.now() + 500, 2 ** 31 - 1));
      active = settings.enabled && !paused && !core.isBlocked(settings.blocklist, topUrl());
    } catch (e) {
      // Extension was reloaded or removed: stop quietly.
      active = false;
    }
  }

  function topUrl() {
    try { return window.top.location.href; } catch (e) { return document.referrer || location.href; }
  }

  refresh();
  try { store.onChange(refresh); } catch (e) { /* context gone */ }
  try { chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.sh_paused_until) refresh(); }); } catch (e) { /* gone */ }
  // Safety net: pick up changes when coming back to this tab.
  const onVisible = () => { if (document.visibilityState === 'visible' && alive()) refresh(); };
  document.addEventListener('visibilitychange', onVisible);

  /* ------------------------------------------------------------- editables */

  const TEXT_INPUTS = new Set(['text', 'search', 'url', 'tel', '']);

  function deepActive() {
    let el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    return el;
  }

  function editableOf(el) {
    if (!el) return null;
    if (el.tagName === 'TEXTAREA') return el.readOnly || el.disabled ? null : el;
    if (el.tagName === 'INPUT') {
      const type = (el.getAttribute('type') || '').toLowerCase();
      return TEXT_INPUTS.has(type) && !el.readOnly && !el.disabled ? el : null;
    }
    if (el.isContentEditable) {
      // Use the outermost editing host.
      let host = el;
      while (host.parentElement && host.parentElement.isContentEditable) host = host.parentElement;
      return host;
    }
    return null;
  }

  const isField = (el) => el.tagName === 'TEXTAREA' || el.tagName === 'INPUT';

  /**
   * The selection that holds the caret in `el`. Inside shadow DOM (ServiceNow Workspace and other
   * web-component apps) Chrome only reports it through the shadow root.
   */
  function getSel(el) {
    const root = el.getRootNode ? el.getRootNode() : null;
    if (root && root !== el.ownerDocument && typeof root.getSelection === 'function') {
      const s = root.getSelection();
      if (s) return s;
    }
    return el.ownerDocument.getSelection();
  }

  /** Tells the page's own scripts (form validation, "unsaved changes", frameworks) the field changed. */
  function notifyChanged(el) {
    try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) { /* ignore */ }
  }

  /** Code editors handle their own brackets and tabs. */
  function inCodeEditor(el) {
    return !!(el.closest && el.closest('.monaco-editor, .CodeMirror, .cm-editor, .ace_editor, [data-sniphawk-off]'));
  }

  /** Text before and after the caret within the current line / text node, or null if there's a selection. */
  function caretContext(el) {
    if (isField(el)) {
      const s = el.selectionStart;
      const e = el.selectionEnd;
      if (s == null) return null;
      return { before: el.value.slice(0, s), after: el.value.slice(e), selected: el.value.slice(s, e), collapsed: s === e };
    }
    const sel = getSel(el);
    if (!sel || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    const node = r.startContainer;
    if (node.nodeType !== Node.TEXT_NODE) {
      return { before: '', after: '', selected: sel.toString(), collapsed: r.collapsed, node: null };
    }
    const endText = r.endContainer === node ? node.data.slice(r.endOffset) : '';
    return { before: node.data.slice(0, r.startOffset), after: endText, selected: sel.toString(), collapsed: r.collapsed, node, offset: r.startOffset };
  }

  /** Selects `back` characters before and `fwd` characters after the caret. */
  function selectAround(el, back, fwd = 0) {
    if (isField(el)) {
      const s = el.selectionStart;
      el.setSelectionRange(s - back, el.selectionEnd + fwd);
      return;
    }
    const sel = getSel(el);
    const r = sel.getRangeAt(0);
    const node = r.startContainer;
    if (node.nodeType === Node.TEXT_NODE) {
      const nr = el.ownerDocument.createRange();
      nr.setStart(node, Math.max(0, r.startOffset - back));
      nr.setEnd(node, Math.min(node.data.length, r.startOffset + fwd));
      sel.removeAllRanges();
      sel.addRange(nr);
    } else {
      for (let i = 0; i < back; i++) sel.modify('extend', 'backward', 'character');
    }
  }

  let selfInput = 0; // > 0 while SnipHawk itself is changing text (not you typing)

  /** Replaces the selection with text, keeping the browser's undo history where possible. */
  function insertText(el, text) {
    selfInput++;
    try { return insertTextNow(el, text); } finally { selfInput--; }
  }

  function insertTextNow(el, text) {
    if (isField(el)) {
      const s = el.selectionStart;
      const e = el.selectionEnd;
      const before = el.value;
      let ok = false;
      try { ok = el.ownerDocument.execCommand('insertText', false, text); } catch (err) { ok = false; }
      if (!ok || el.value === before && text) {
        el.setRangeText(text, s, e, 'end');
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      }
      return;
    }
    let ok = false;
    try { ok = el.ownerDocument.execCommand('insertText', false, text); } catch (err) { ok = false; }
    if (!ok) {
      const sel = getSel(el);
      const r = sel.getRangeAt(0);
      r.deleteContents();
      const lines = text.split('\n');
      const frag = el.ownerDocument.createDocumentFragment();
      let lastNode = null;
      lines.forEach((line, i) => {
        if (i) frag.appendChild(el.ownerDocument.createElement('br'));
        lastNode = el.ownerDocument.createTextNode(line);
        frag.appendChild(lastNode);
      });
      r.insertNode(frag);
      if (lastNode) {
        r.setStart(lastNode, lastNode.data.length);
        r.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r);
      }
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
  }

  function moveCaret(el, delta) {
    if (isField(el)) {
      const p = Math.max(0, Math.min(el.value.length, el.selectionEnd + delta));
      el.setSelectionRange(p, p);
      return;
    }
    const sel = getSel(el);
    const dir = delta < 0 ? 'backward' : 'forward';
    for (let i = 0; i < Math.abs(delta); i++) sel.modify('move', dir, 'character');
  }

  /* ---------------------------------------------------------- placeholders */

  /** Selects the next placeholder in the field. Returns true if one was found. */
  function selectNextPlaceholder(el) {
    if (!session || session.el !== el) return false;
    if (isField(el)) {
      const v = el.value;
      let best = null;
      for (const name of session.names) {
        const i = v.indexOf(name, session.from);
        if (i >= 0 && (!best || i < best.start)) best = { start: i, end: i + name.length };
      }
      if (!best) return false;
      el.setSelectionRange(best.start, best.end);
      return true;
    }
    const doc = el.ownerDocument;
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      for (const name of session.names) {
        const i = node.data.indexOf(name);
        if (i >= 0) {
          const r = doc.createRange();
          r.setStart(node, i);
          r.setEnd(node, i + name.length);
          const sel = getSel(el);
          sel.removeAllRanges();
          sel.addRange(r);
          return true;
        }
      }
    }
    return false;
  }

  /* ------------------------------------------------------------- expansion */

  function getClipboard() {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'clipboard' }, (res) => {
          void chrome.runtime.lastError;
          resolve((res && res.text) || '');
        });
      } catch (e) { resolve(''); }
    });
  }

  /** The snippet as it should be on this page (a site version when one matches). */
  const resolve = (snip) => core.resolveVariant(snip, topUrl());

  function expandCtx(el) {
    return {
      getSnippet: (name) => { const x = lookup(name); return x ? resolve(x) : null; },
      getClipboard,
      getField: (label) => fieldWithFallbacks(label, el),
      me: settings.me || {},
      holidays: settings.holidays || [],
      snBase: settings.snBase || '',
      getClipboardAt: (n) => new Promise((r) => { try { chrome.runtime.sendMessage({ type: 'clipAt', n }, (res) => { void chrome.runtime.lastError; r((res && res.text) || ''); }); } catch (e) { r(''); } }),
      nextCounter: (name, start) => new Promise((r) => { try { chrome.runtime.sendMessage({ type: 'counter', name, start }, (res) => { void chrome.runtime.lastError; r(res && res.n != null ? res.n : start || 1); }); } catch (e) { r(start || 1); } }),
      url: topUrl(),
      title: (() => { try { return window.top.document.title; } catch (e) { return document.title; } })(),
      snOrigin: looksLikeServiceNow() ? location.origin : '',
      snPortal: settings.snPortal || 'sp',
      getRecord: () => currentRecord(el),
      getLastComment: (kind) => lastComment(kind),
      timer: async (what) => {
        const ms = await bg({ type: 'timer', what }).then((res) => (res && res.ms) || 0);
        if (what === 'stop' && ms > 0 && settings.thCalls !== false) logCall(ms, el);
        if (what === 'stop' && ms > 0) fillTimeWorked(ms);
        return ms;
      },
      addTask: (t) => addTicketAwareTask(t, el),
      ticketTasks: async () => { const n = ticketNumberHere(); if (!n) return []; const r = await bg({ type: 'thAll', query: { label: n } }); return (r && r.list) || []; },
      doneToday: async () => { const r = await bg({ type: 'thAll', query: { done: 'today' } }); return (r && r.list) || []; },
      taskDone: () => completeTicketTasks(true),
      checklist: (name) => makeChecklist(name, el),
      timeSpent: async () => { const st = await ticketTaskState(); return st.main ? (st.main.time_spent || 0) * 1000 : 0; },
      weekReport: async (days) => { const r = await bg({ type: 'thReport', days }); if (r && r.error) { thProblem(r); return ''; } return (r && r.text) || ''; },
      strike: async () => { const st = await ticketTaskState(); return st.strike ? st.strike.n : 0; },
      strikeDone: () => strikeDone(true),
      trackTask: (num, t) => trackingTask(num, t),
      qrImage: (text) => qrPng(text),
      remind: (at, note) => new Promise((r) => {
        const rec = { number: ticketNumberHere(), title: (() => { try { return window.top.document.title; } catch (e) { return document.title; } })() };
        try { chrome.runtime.sendMessage({ type: 'remind', at, note, url: topUrl(), number: rec.number, title: rec.title }, () => { void chrome.runtime.lastError; r(); }); } catch (e) { r(); }
      }),
    };
  }

  /** A QR code as a PNG picture (data: link) for formatted boxes. */
  function qrPng(text) {
    const m = globalThis.SH.qr.qrMatrix(text);
    const scale = 6;
    const n = m.length + 8;
    const cv = document.createElement('canvas');
    cv.width = cv.height = n * scale;
    const g = cv.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, cv.width, cv.height);
    g.fillStyle = '#000';
    m.forEach((row, y) => row.forEach((dark, x) => { if (dark) g.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale); }));
    return cv.toDataURL('image/png');
  }

  function report(type, extra) {
    try { chrome.runtime.sendMessage({ type, ...extra }, () => void chrome.runtime.lastError); } catch (e) { /* gone */ }
  }

  function saveSelection(el) {
    if (isField(el)) return { start: el.selectionStart, end: el.selectionEnd };
    const sel = getSel(el);
    return sel.rangeCount ? { range: sel.getRangeAt(0).cloneRange() } : {};
  }
  function restoreSelection(el, saved) {
    el.focus();
    if (isField(el)) { if (saved.start != null) el.setSelectionRange(saved.start, saved.end); }
    else if (saved.range) { const sl = getSel(el); sl.removeAllRanges(); sl.addRange(saved.range); }
  }

  /**
   * Inserts a snippet at the caret (after removing `replaceLength` characters before it).
   * via: 'hotkey' | 'hint' | 'picker' | 'menu' (for stats and Backspace-to-undo).
   */
  async function insertSnippet(el, snippet, replaceLength = 0, via = 'menu') {
    let sn = resolve(snippet);
    const ctx = expandCtx(el);
    // Markdown snippets go in formatted where formatting is allowed.
    if (sn.markdown && !sn.html && !isField(el)) sn = { ...sn, html: core.markdownToHtml(sn.body) };
    // A plain snippet with a QR code still gets the picture in formatted boxes.
    if (!sn.html && !isField(el) && /\[\[\s*%qr\(/i.test(sn.body)) sn = { ...sn, html: String(sn.body).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch])).replace(/\n/g, '<br>') };

    // Fill-in forms: ask first; the abbreviation stays if you cancel.
    const fields = core.parseForm(sn.html && !isField(el) ? sn.html : sn.body, ctx.getSnippet);
    if (fields.length) {
      const saved = saveSelection(el);
      const values = await openForm(el, sn, fields);
      restoreSelection(el, saved);
      if (!values) return;
      ctx.form = values;
    }

    const abbr = replaceLength ? caretContext(el).before.slice(-replaceLength) : '';
    const before = isField(el) ? { value: el.value, caret: el.selectionStart } : null;

    let insertedLength;
    let simple;
    let insertedText = '';
    if (sn.html && !isField(el)) {
      const r = await insertFormatted(el, sn, replaceLength, ctx);
      insertedLength = r.length;
      simple = !r.placeholders;
      insertedText = r.text || '';
    } else {
      const r = await insertPlain(el, sn, replaceLength, ctx);
      insertedLength = r.length;
      simple = !r.placeholders && !r.split;
      insertedText = r.text || '';
    }
    // Recent expansions (Tools, and the toolbar button): what went in, where. Private snippets: name only.
    if (settings.expansionLog !== false) report('expanded', { id: snippet.id, name: snippet.name, site: (() => { try { return new URL(topUrl()).hostname; } catch (e) { return location.hostname; } })(), text: snippet.private ? '' : String(insertedText).replace(/\u0002/g, '').slice(0, 2000) });

    report('stat', { id: snippet.id, saved: insertedLength - replaceLength - (via === 'hotkey' ? 1 : 0), sn: looksLikeServiceNow() ? ticketTypeHere() : '' });
    core.placeholderNames(sn.body).forEach((n) => insertedBlanks.add(n));
    lastExp = (replaceLength && simple && settings.undoExpand && (via === 'hotkey' || via === 'hint')) ? {
      el, abbr, before, time: Date.now(),
      end: isField(el) ? el.selectionEnd : null,
    } : null;
  }

  async function insertPlain(el, sn, replaceLength, ctx) {
    const { text, caret } = await core.expandBody(sn.body, ctx);
    el.focus();
    if (replaceLength) selectAround(el, replaceLength);

    // Workflows: [[%set(Field)]] fills named fields, [[%click(Button)]] presses buttons.
    if (text.includes(core.ACTION)) {
      if (replaceLength) insertText(el, '');
      const steps = core.actionSteps(text.split(core.TAB_MARK).join('\t'));
      await runSteps(el, steps);
      const typed = steps.filter((x) => x.type === 'text').map((x) => x.value).join('');
      return { length: typed.length, placeholders: true, split: true, text: typed };
    }

    // A box that only takes so many characters: say so when the snippet doesn't fit.
    if (isField(el) && el.maxLength > 0) {
      const room = el.maxLength - (el.value.length - (el.selectionEnd - el.selectionStart));
      const len = text.split(core.TAB_MARK)[0].length;
      if (len > room) setTimeout(() => showBubble(el, 'tip', `<div class="tip"><span class="logo"></span>This box takes ${el.maxLength} characters, so only ${Math.max(0, room)} of ${len} fit</div>`, 6000), 50);
    }

    // [[%tab]] splits the text over several boxes: fill one, move to the next text box, go on.
    const parts = text.split(core.TAB_MARK);
    for (let i = 0; i < parts.length - 1; i++) {
      insertText(el, parts[i]);
      if (isField(el)) notifyChanged(el);
      const next = nextEditable(el);
      if (!next) { parts[i + 1] = parts.slice(i + 1).join('\t'); parts.length = i + 2; insertText(el, '\t'); break; }
      el = next;
      el.focus();
      if (isField(el)) { const end = el.value.length; el.setSelectionRange(end, end); }
      else { const sel = getSel(el); const r = el.ownerDocument.createRange(); r.selectNodeContents(el); r.collapse(false); sel.removeAllRanges(); sel.addRange(r); }
    }
    const last = parts[parts.length - 1];
    const startIndex = isField(el) ? el.selectionStart : 0;
    insertText(el, last);
    if (isField(el)) notifyChanged(el);

    const names = core.placeholderNames(last);
    const caretInLast = parts.length === 1 ? caret : -1;
    if (names.length) {
      session = { el, names, from: startIndex };
      selectNextPlaceholder(el);
    } else {
      session = null;
      if (caretInLast >= 0) moveCaret(el, caretInLast - last.length);
    }
    return { length: parts.join('').length, placeholders: names.length > 0 || caretInLast >= 0, split: parts.length > 1, text: parts.join('\n') };
  }

  /** Formatted snippets keep their fonts, colors and layout in rich editors (Gmail, Outlook, etc.). */
  async function insertFormatted(el, sn, replaceLength, baseCtx) {
    const ctx = { ...baseCtx, html: true };
    const out = await core.expandBody(sn.html, ctx);
    const html = rich.sanitize(out.text);
    el.focus();
    if (replaceLength) selectAround(el, replaceLength);
    const doc = el.ownerDocument;
    let ok = false;
    selfInput++;
    try { ok = doc.execCommand('insertHTML', false, html); } catch (e) { ok = false; } finally { selfInput--; }
    if (!ok) {
      const sel = getSel(el);
      const r = sel.getRangeAt(0);
      r.deleteContents();
      const frag = r.createContextualFragment(html);
      const last = frag.lastChild;
      r.insertNode(frag);
      if (last) {
        r.setStartAfter(last);
        r.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r);
      }
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
    }

    const plain = rich.htmlToText(html);
    const names = core.placeholderNames(plain);
    const hasCaret = html.includes(core.CARET_MARK);
    if (names.length) {
      if (hasCaret) removeMarker(el, false);
      session = { el, names, from: 0 };
      selectNextPlaceholder(el);
    } else {
      session = null;
      if (hasCaret) removeMarker(el, true);
    }
    return { length: plain.length, placeholders: names.length > 0 || hasCaret, text: plain };
  }

  /** Removes the [[%c]] marker from a rich editor, optionally leaving the cursor there. */
  function removeMarker(el, placeCaret) {
    const doc = el.ownerDocument;
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const i = node.data.indexOf(core.CARET_MARK);
      if (i < 0) continue;
      const r = doc.createRange();
      r.setStart(node, i);
      r.setEnd(node, i + core.CARET_MARK.length);
      const sel = getSel(el);
      sel.removeAllRanges();
      sel.addRange(r);
      let ok = false;
      selfInput++;
      try { ok = doc.execCommand('delete'); } catch (e) { ok = false; } finally { selfInput--; }
      if (!ok) { r.deleteContents(); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); }
      if (!placeCaret) { /* placeholders take the selection next */ }
      return;
    }
  }

  function hotkeyMatches(e, hk = settings.hotkey || 'Shift+Space') {
    if (!hk) return false;
    const parts = hk.split('+');
    const key = parts.pop();
    const want = new Set(parts);
    let code;
    if (key === 'Space') code = e.code === 'Space' || e.key === ' ';
    else if (key.length === 1) code = e.key.toLowerCase() === key.toLowerCase() || e.code === 'Key' + key.toUpperCase() || e.code === 'Digit' + key;
    else code = e.key === key;
    return code &&
      e.shiftKey === want.has('Shift') && e.ctrlKey === want.has('Ctrl') &&
      e.altKey === want.has('Alt') && e.metaKey === want.has('Meta');
  }


  function tryMath(el, ctx, key) {
    let m;
    // [[ 15% of 600 ]] then "="
    if (key === '=' && (m = ctx.before.match(/\[\[([^[\]]+)\]\]$/))) {
      return replaceMath(el, m[1], m[0].length, 0);
    }
    // ProKeys style: [[ 15% of 600 =] then "]"
    if (key === ']' && (m = ctx.before.match(/\[\[([^[\]]+)=\]$/))) {
      return replaceMath(el, m[1], m[0].length, ctx.after.startsWith(']') ? 1 : 0);
    }
    return false;
  }

  function replaceMath(el, expr, back, fwd) {
    const v = core.calc(expr);
    if (v === null) return false;
    selectAround(el, back, fwd);
    insertText(el, v);
    return true;
  }

  /* ------------------------------------------------- reading the page (no API) */

  /**
   * Visits every element in a document, going into open shadow roots (Workspace-style web
   * components) and same-origin frames (ServiceNow's classic form frame, editor frames).
   */
  function walkDeep(rootNode, visit, depth = 0) {
    if (!rootNode || depth > 12) return false;
    const doc = rootNode.ownerDocument || rootNode;
    const walker = doc.createTreeWalker(rootNode, NodeFilter.SHOW_ELEMENT);
    let node = walker.currentNode;
    while (node) {
      if (node.nodeType === 1) {
        if (visit(node) === true) return true;
        if (node.shadowRoot && walkDeep(node.shadowRoot, visit, depth + 1)) return true;
        if (node.tagName === 'IFRAME' || node.tagName === 'FRAME') {
          let inner = null;
          try { inner = node.contentDocument; } catch (e) { inner = null; }
          if (inner && inner.documentElement && walkDeep(inner.documentElement, visit, depth + 1)) return true;
        }
      }
      node = walker.nextNode();
    }
    return false;
  }

  /** The top-most document this frame can reach (whole ServiceNow page from inside its frames). */
  function topDocument() {
    let w = window;
    try {
      while (w.parent && w.parent !== w && w.parent.document) w = w.parent;
    } catch (e) { /* different origin above: stop here */ }
    try { return w.document; } catch (e) { return document; }
  }

  const normLabel = (t) => String(t || '')
    .replace(/mandatory\s*-\s*must be populated before submit/ig, '')
    .replace(/field value has changed since last update/ig, '')
    .replace(/[*:]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

  function controlValue(c) {
    if (!c) return null;
    if (c.tagName === 'SELECT') {
      const o = c.options[c.selectedIndex];
      return o ? o.text : '';
    }
    if (c.tagName === 'INPUT' || c.tagName === 'TEXTAREA') {
      const type = (c.getAttribute('type') || '').toLowerCase();
      if (type === 'hidden' || type === 'password') return null;
      return c.value;
    }
    if (typeof c.value === 'string' && c.tagName.includes('-')) return c.value; // web component
    if (c.shadowRoot) {
      const inner = c.shadowRoot.querySelector('input:not([type=hidden]), textarea, select, [contenteditable="true"]');
      if (inner) return controlValue(inner);
    }
    if (c.isContentEditable) return c.innerText;
    const t = (c.innerText || c.textContent || '').trim();
    return t || null;
  }

  const visible = (el) => !!(el && el.getClientRects && el.getClientRects().length);

  /**
   * Where to look for fields, nearest first: the component or form you're typing in, then the
   * ones around it, then the page and frames above. Workspace keeps several records open at once,
   * so the nearest visible match wins.
   */
  function scopesFrom(el) {
    const scopes = [];
    let node = el;
    for (let i = 0; node && i < 20; i++) {
      const root = node.getRootNode();
      scopes.push(root.nodeType === 9 ? root.documentElement : root);
      if (root.host) { node = root.host; continue; }
      let frame = null;
      try { frame = root.defaultView && root.defaultView.frameElement; } catch (e) { frame = null; }
      node = frame;
    }
    return scopes;
  }

  /** Finds a form field by the label people see ("Caller", "Number", "Short description"). */
  function findFieldValue(label, fromEl) {
    const want = normLabel(label);
    if (!want) return '';
    const matchScore = (text) => {
      const t = normLabel(text);
      if (!t) return 0;
      if (t === want) return 3;
      if (t.startsWith(want + ' ') || t.endsWith(' ' + want)) return 2;
      return 0;
    };
    const search = (scope) => {
      let best = null;
      const consider = (score, target, getValue) => {
        if (!visible(target)) score -= 10; // hidden tabs and old records count only as a last resort
        if (best && best.score >= score) return;
        const v = getValue();
        if (v != null && String(v).trim() !== '') best = { score, value: String(v) };
      };
      walkDeep(scope, (el) => {
        if (el === fromEl) return;
        if (el.tagName === 'LABEL') {
          const sc = matchScore(el.textContent);
          if (!sc) return;
          const root = el.getRootNode();
          let c = el.control || null;
          if (!c && el.htmlFor && root.getElementById) c = root.getElementById(el.htmlFor);
          if (!c) c = el.querySelector('input, textarea, select');
          // ServiceNow read-only fields: sys_readonly.<table>.<field>
          if ((!c || controlValue(c) == null) && el.htmlFor && root.getElementById) {
            const ro = root.getElementById('sys_readonly.' + el.htmlFor.replace(/^sys_display\./, ''));
            if (ro) c = ro;
          }
          if (!c || c === fromEl) return;
          consider(sc + 0.5, visible(c) ? c : el, () => controlValue(c));
          return;
        }
        for (const attr of ['label', 'aria-label', 'data-label', 'title', 'placeholder']) {
          const a = el.getAttribute(attr);
          if (!a) continue;
          const sc = matchScore(a);
          if (!sc) continue;
          if (el.contains(fromEl) || (el.shadowRoot && el.shadowRoot.contains(fromEl))) break;
          consider(sc, el, () => controlValue(el));
          break;
        }
        const lb = el.getAttribute('aria-labelledby');
        if (lb && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) {
          const root = el.getRootNode();
          const text = lb.split(/\s+/).map((id) => (root.getElementById && root.getElementById(id) || {}).textContent || '').join(' ');
          const sc = matchScore(text);
          if (sc) consider(sc, el, () => controlValue(el));
        }
      });
      return best;
    };
    let fallback = null;
    for (const scope of scopesFrom(fromEl)) {
      const hit = search(scope);
      if (hit && hit.score > 0) return hit.value;     // visible match, nearest scope
      if (hit && !fallback) fallback = hit;
    }
    return fallback ? fallback.value : '';
  }

  /* ------------------------- the ticket behind ServiceNow's email window */

  // ServiceNow's "⋯ → Email" opens a separate email window that doesn't show the ticket's fields.
  // So while you're on a ticket, SnipHawk keeps a copy of its fields (for this browser session only),
  // and the email window uses the copy for the ticket it's about.

  const NAME_LABELS = new Set(['caller', 'requested for', 'name', 'customer', 'contact', 'user', 'requester', 'requested by']);
  const SYS_ID = /^[0-9a-f]{32}$/i;
  const NUMBER_RE = /\b(INC|RITM|REQ|CHG|PRB|SCTASK|TASK|PTASK|CTASK|CS|HR|IMS)\d{7,10}\b/gi;

  function looksLikeServiceNow() {
    if (/service-now\.com$|servicenow|\.now\.com$/i.test(location.hostname)) return true;
    if (settings.snBase && location.href.toLowerCase().startsWith(String(settings.snBase).toLowerCase())) return true;
    return !!document.querySelector('input[name="sys_uniqueValue"], input[name="sysparm_sys_id"]');
  }

  const isEmailWindow = () => /email_client|email\.do|compose/i.test(location.pathname + location.search);

  /** sys_ids in this page's address (and the page around it). `email` also reads the email window's sysparm_sys_id. */
  function idsHere(email) {
    const ids = new Set();
    const add = (v) => { if (v && SYS_ID.test(v)) ids.add(v.toLowerCase()); };
    const urls = [location.href];
    try { if (window.top !== window) urls.push(window.top.location.href); } catch (e) { /* other site */ }
    for (const u of urls) {
      try {
        const url = new URL(u);
        add(url.searchParams.get('sys_id'));
        if (email) add(url.searchParams.get('sysparm_sys_id'));
        const uri = url.searchParams.get('uri');
        const m = uri && uri.match(/sys_id=([0-9a-f]{32})/i);
        if (m) add(m[1]);
        if (!email || !/email_client/i.test(url.pathname)) (url.pathname.match(/[0-9a-f]{32}/gi) || []).forEach(add);
      } catch (e) { /* not a URL */ }
    }
    const uv = document.querySelector('input[name="sys_uniqueValue"]');
    if (uv && !email) add(uv.value);
    if (email) { const sp = document.querySelector('input[name="sysparm_sys_id"]'); if (sp) add(sp.value); }
    return [...ids];
  }

  /** Every labeled field on the page: { "caller": "Dan Smith", "number": "INC0012345", … }. */
  function collectFields() {
    const out = {};
    let n = 0;
    walkDeep(document.documentElement, (el) => {
      if (n > 300) return true;
      if (/^SNIPHAWK-/.test(el.tagName) || /^SNIPHAWK-/.test(((el.getRootNode() || {}).host || {}).tagName || '')) return;
      let label = null;
      let c = null;
      if (el.tagName === 'LABEL') {
        label = el.textContent;
        const root = el.getRootNode();
        c = el.control || null;
        if (!c && el.htmlFor && root.getElementById) c = root.getElementById(el.htmlFor);
        if (!c) c = el.querySelector('input, textarea, select');
        if ((!c || controlValue(c) == null) && el.htmlFor && root.getElementById) {
          const ro = root.getElementById('sys_readonly.' + el.htmlFor.replace(/^sys_display\./, ''));
          if (ro) c = ro;
        }
      } else if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.tagName.includes('-')) {
        label = el.getAttribute('label') || el.getAttribute('aria-label') || el.getAttribute('data-label');
        c = el;
      }
      if (!label || !c) return;
      const key = normLabel(label);
      if (!key || key.length > 60 || key in out) return;
      const v = controlValue(c);
      const t = v == null ? '' : String(v).trim();
      if (!t || t.length > 4000 || /^-+\s*none\s*-+$/i.test(t)) return;
      out[key] = t;
      n++;
    });
    return out;
  }

  let snapTimer = null;
  let lastSnap = '';
  function snapshotSoon(delay = 300) {
    if (!active || isEmailWindow() || !looksLikeServiceNow()) return;
    clearTimeout(snapTimer);
    snapTimer = setTimeout(snapshotRecord, delay);
  }

  function snapshotRecord() {
    if (!alive() || isEmailWindow()) return;
    const ids = idsHere(false);
    const fields = collectFields();
    const number = String(fields.number || '').toUpperCase();
    const keys = [...ids];
    if (/^[A-Z]{2,6}\d{7,10}$/.test(number)) keys.push(number);
    if (!keys.length || Object.keys(fields).length < 2) return;
    const sig = JSON.stringify([keys, fields]);
    if (sig === lastSnap) return;
    lastSnap = sig;
    noteTicketSeen(false);
    const labels = {};
    const order = Object.keys(fields);
    try { for (const f of ticketFields()) labels[f.key] = f.label; } catch (e) { /* just the keys then */ }
    try { chrome.runtime.sendMessage({ type: 'snRecord', keys, fields, labels, order }, () => void chrome.runtime.lastError); } catch (e) { /* gone */ }
  }

  /** Ticket ids and numbers the email window is about (its address, subject and title). */
  function emailKeys() {
    const keys = new Set(idsHere(true));
    const texts = [document.title];
    try { if (window.top !== window) texts.push(window.top.document.title); } catch (e) { /* other site */ }
    walkDeep(document.documentElement, (el) => {
      if (texts.length > 80) return true;
      if (el.tagName === 'INPUT' && el.type !== 'hidden') texts.push(el.value);
      else if (/^(H1|H2|H3)$/.test(el.tagName)) texts.push(el.textContent);
    });
    for (const t of texts) (String(t || '').match(NUMBER_RE) || []).forEach((x) => keys.add(x.toUpperCase()));
    return [...keys];
  }

  function recordField(label) {
    return new Promise((r) => {
      try {
        chrome.runtime.sendMessage({ type: 'snField', label: normLabel(label), keys: emailKeys(), email: isEmailWindow() }, (res) => {
          void chrome.runtime.lastError;
          r(res || { value: '', found: false });
        });
      } catch (e) { r({ value: '', found: false }); }
    });
  }

  /**
   * What's in an address box (To, Cc). Email windows often show addresses as "chips" next to an
   * empty text box, so this reads the whole row around the box's label as well.
   */
  function addressBox(label, fromEl) {
    const direct = findFieldValue(label, fromEl);
    if (direct && direct.includes('@')) return direct;
    const want = normLabel(label);
    let found = '';
    walkDeep(topDocument().documentElement, (el) => {
      const own = el.tagName === 'LABEL' || /^(TH|TD|SPAN|DIV)$/.test(el.tagName) && el.children.length === 0
        ? el.textContent : (el.getAttribute('aria-label') || el.getAttribute('label') || '');
      if (normLabel(own) !== want) return;
      let box = el;
      for (let i = 0; i < 4 && box; i++) {
        box = box.parentElement || (box.getRootNode && box.getRootNode().host) || null;
        if (!box) break;
        const parts = [box.innerText || ''];
        box.querySelectorAll('input, textarea').forEach((x) => { if (x.type !== 'hidden') parts.push(x.value || ''); });
        box.querySelectorAll('[title*="@"], [data-email], [aria-label*="@"]').forEach((x) => parts.push(x.getAttribute('data-email') || x.getAttribute('title') || x.getAttribute('aria-label') || ''));
        const text = parts.join('; ');
        const m = text.match(/"?[^";,\n<]*"?\s*<[^>]+@[^>]+>|[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
        if (m) { found = m[0].trim(); return true; }
      }
    });
    return found || direct || '';
  }

  /** "Dan Smith <dan.smith@…>" or "dan.smith@…" in the To box → "Dan Smith". */
  const nameFromRecipients = (fromEl) => core.nameFromAddress(addressBox('To', fromEl) || addressBox('Recipients', fromEl));

  /** A field on screen; in ServiceNow's email window, the field from the ticket it's for. */
  async function fieldWithFallbacks(label, el) {
    const want = normLabel(label);
    if (want === 'to' || want === 'cc' || want === 'recipients') return addressBox(label, el);
    const here = findFieldValue(label, el);
    if (here || !looksLikeServiceNow()) return here;
    const rec = await recordField(label);
    if (rec.value) return rec.value;
    if (!rec.found && NAME_LABELS.has(normLabel(label))) return nameFromRecipients(el);
    if (!rec.found && normLabel(label) === 'number' && isEmailWindow()) return emailKeys().find((k) => !SYS_ID.test(k)) || '';
    return '';
  }

  /* ------------------------------------------------ more from the ticket */

  /** The ticket number on screen (or the one this email window is about). */
  function ticketNumberHere() {
    const n = String(findFieldValue('Number', document.documentElement) || '').trim().toUpperCase();
    if (/^[A-Z]{2,6}\d{5,}$/.test(n)) return n;
    if (isEmailWindow()) return emailKeys().find((k) => !SYS_ID.test(k)) || '';
    return '';
  }

  /** "inc", "ritm", "sctask"… for the ticket on screen. */
  const ticketTypeHere = () => core.ticketTypeOf(ticketNumberHere());

  /** Tags that mark a snippet for a ticket type, for the picker and the SnipHawk bar. */
  const TYPE_TAGS = {
    inc: ['incident', 'incidents', 'inc'], ritm: ['ritm', 'requested item', 'request item', 'request'], req: ['req', 'request'],
    sctask: ['sctask', 'catalog task', 'task'], task: ['task'], chg: ['change', 'chg'], prb: ['problem', 'prb'], cs: ['case', 'cs'],
  };
  const forTicketType = (s, type) => !!type && (s.tags || []).some((t) => (TYPE_TAGS[type] || [type]).includes(String(t).toLowerCase()));

  /** The record behind this page: { table, sysId, number } (for portal links). */
  async function currentRecord(el) {
    let table = '';
    let sysId = '';
    const urls = [location.href];
    try { if (window.top !== window) urls.push(window.top.location.href); } catch (e) { /* other site */ }
    for (const u of urls) {
      try {
        const url = new URL(u);
        const uri = url.searchParams.get('uri') ? new URL(url.searchParams.get('uri'), url.origin) : null;
        for (const x of [url, uri].filter(Boolean)) {
          const ws = x.pathname.match(/\/record\/([a-z0-9_]+)\/([0-9a-f]{32})/i);
          if (ws) { table = table || ws[1]; sysId = sysId || ws[2]; }
          const cl = x.pathname.match(/\/([a-z0-9_]+)\.do$/i);
          if (cl && !/^(nav_to|email_client|home|navpage)$/i.test(cl[1]) && x.searchParams.get('sys_id')) { table = table || cl[1]; sysId = sysId || x.searchParams.get('sys_id'); }
          if (x.searchParams.get('sysparm_table') && x.searchParams.get('sysparm_sys_id')) { table = table || x.searchParams.get('sysparm_table'); sysId = sysId || x.searchParams.get('sysparm_sys_id'); }
        }
      } catch (e) { /* not a URL */ }
    }
    let number = ticketNumberHere();
    if (!number && isEmailWindow()) number = (await recordField('Number')).value || '';
    return { table, sysId: SYS_ID.test(sysId) ? sysId : '', number };
  }

  /**
   * The latest entry in the ticket's activity. kind: "reply" (customer-visible, from someone else),
   * "any", "work notes" or "comments". Newest entries are first in ServiceNow's activity streams.
   */
  async function lastComment(kind) {
    const me = String((settings.me || {}).name || '').trim().toLowerCase();
    const SEL = '.h-card, li.activity-stream-entry, [class*="activity-entry"], [class*="journal-entry"], [class*="activity-card"], [class*="activities-entry"], now-record-activity-entry, sn-activity-entry, [data-type="journal"]';
    const entries = [];
    walkDeep(topDocument().documentElement, (el) => {
      if (entries.length > 60) return true;
      if (!el.matches || !el.matches(SEL)) return;
      if (entries.some((e) => e.contains(el))) return;
      entries.push(el);
    });
    const textOf = (n) => (n ? (n.innerText || n.textContent || '') : '').replace(/\u00a0/g, ' ').trim();
    const pick = (root, sel) => { let hit = null; walkDeep(root, (x) => { if (x.matches && x.matches(sel)) { hit = x; return true; } }); return hit; };
    for (const e of entries) {
      const all = textOf(e);
      const type = /work notes?/i.test(all.slice(0, 200)) ? 'work notes' : /(additional )?comments?|customer/i.test(all.slice(0, 200)) ? 'comments' : 'other';
      const body = pick(e, '.sn-widget-textblock-body, [class*="textblock-body"], [class*="entry-body"], [class*="activity-body"], [class*="journal-body"], [class*="comment-body"], now-rich-text, .sn-widget-list-table');
      const author = textOf(pick(e, '.sn-card-component-createdby, [class*="createdby"], [class*="created-by"], [class*="author"], [class*="user-name"], [class*="username"]')).toLowerCase();
      const text = textOf(body);
      if (!text) continue;
      if (kind === 'any') return text;
      if (kind === 'work notes' || kind === 'work note') { if (type === 'work notes') return text; continue; }
      if (kind === 'comments' || kind === 'comment') { if (type === 'comments') return text; continue; }
      // a reply: not a work note, and not written by you
      if (type === 'work notes') continue;
      if (me && author && (author === me || author.startsWith(me) || me.startsWith(author))) continue;
      return text;
    }
    return '';
  }

  /* -------------------------------------------------------------- TaskHawk */

  /** Sends a message to SnipHawk's background and waits for the answer. */
  const bg = (msg) => new Promise((r) => { try { chrome.runtime.sendMessage(msg, (res) => { void chrome.runtime.lastError; r(res); }); } catch (e) { r(null); } });

  const thProblem = (res) => {
    if (!res || !res.error) return false;
    flashNote(/linked|link again/i.test(res.error) ? 'Link SnipHawk with TaskHawk first: SnipHawk → Settings → TaskHawk.' : 'TaskHawk: ' + res.error, 4200);
    return true;
  };

  /** [[%task(…)]]: a TaskHawk task, tied to the ticket on screen when there is one. */
  async function addTicketAwareTask(t, el) {
    const number = looksLikeServiceNow() ? ticketNumberHere() : '';
    let title = String(t.title || 'Task').trim();
    if (number && !title.toUpperCase().includes(number)) title = number + ': ' + title;
    const res = await bg({ type: 'thTask', task: { title, due: t.due || null, list: t.list || '', label: number, url: number ? topUrl() : '' } });
    if (!thProblem(res)) flashNote('Added to TaskHawk: ' + title);
  }

  /** The ticket on screen as a TaskHawk task (Alt+Shift+N, right-click, the SnipHawk bar). */
  async function ticketToTask() {
    if (!looksLikeServiceNow()) return false;
    const number = ticketNumberHere();
    if (!number) { flashNote('Open a ticket first.'); return false; }
    const have = await bg({ type: 'thAll', query: { label: number } });
    if (thProblem(have)) return false;
    const open = ((have && have.list) || []).filter((x) => !x.completed);
    if (open.length) { flashNote(`${number} is already in TaskHawk: ${open[0].title}`, 3600); return false; }
    const fmt = settings.snSummary || '[[%field(Number)]] · [[%field(Short description)]] · [[%field(Caller/Requested for)]]';
    const r = await core.expandBody(fmt, expandCtx(document.body || document.documentElement));
    const title = String(r.text || number).replace(/(\s·\s)+$/, '').replace(/(\s·\s){2,}/g, ' · ').trim() || number;
    const res = await bg({ type: 'thTask', task: { id: 'sh:ticket:' + number, title, label: number, url: topUrl() } });
    if (thProblem(res)) return false;
    flashNote('Added to TaskHawk: ' + title);
    return true;
  }

  /** Ticks off this ticket's TaskHawk tasks (any app's, like TaskHawk for ServiceNow's). */
  async function completeTicketTasks(loud) {
    const number = ticketNumberHere();
    if (!number) return 0;
    const res = await bg({ type: 'thComplete', label: number });
    if (res && res.error) { if (loud) thProblem(res); return 0; }
    const n = (res && res.completed) || 0;
    if (n || loud) flashNote(n ? `Ticked off ${n} TaskHawk task${n === 1 ? '' : 's'} for ${number}` : `No open TaskHawk tasks for ${number}`);
    return n;
  }

  /** [[%timerstop]]: the call as a done task, "Called Dan Smith (6 minutes) · INC0012345". */
  async function logCall(ms, el) {
    const who = findFieldValue('Caller', el || document.documentElement) || findFieldValue('Requested for', el || document.documentElement) || '';
    const number = looksLikeServiceNow() ? ticketNumberHere() : '';
    const title = `Called ${who || 'someone'} (${core.humanDuration(ms)})` + (number ? ' · ' + number : '');
    const res = await bg({ type: 'thTask', task: { title, completed: true, label: number, url: number ? topUrl() : '', list: settings.thList || 'SnipHawk' } });
    if (res && res.ok) flashNote('Logged in TaskHawk: ' + title);
  }

  /* ------------------------------------- 1.9: this ticket in TaskHawk (follow up, strikes, timer) */

  /**
   * What TaskHawk knows about the ticket on screen: main (the ticket's own task, from TaskHawk for ServiceNow
   * or SnipHawk), strike (the open three-strike task, { n, task }), list (all its tasks).
   */
  let taskStateCache = { at: 0, number: '', value: null };
  async function ticketTaskState(fresh) {
    const number = looksLikeServiceNow() ? ticketNumberHere() : '';
    const empty = { main: null, strike: null, list: [] };
    if (!number) return empty;
    if (!fresh && taskStateCache.number === number && Date.now() - taskStateCache.at < 8000 && taskStateCache.value) return taskStateCache.value;
    const r = await bg({ type: 'thAll', query: { label: number } });
    const list = (r && r.list) || [];
    const id = (t) => String(t.link_id || '');
    const main = list.find((t) => id(t).startsWith('sn:') && !t.deleted) || list.find((t) => id(t) === 'sh:ticket:' + number && !t.deleted) || null;
    const strikes = list.filter((t) => id(t).startsWith('sn-strike:') && !t.completed && !t.deleted)
      .map((t) => ({ n: +(id(t).split(':').pop()) || 1, task: t })).sort((a, b) => a.n - b.n);
    const value = { main, strike: strikes[0] || null, list };
    taskStateCache = { at: Date.now(), number, value };
    return value;
  }

  /** [[%strikedone]] or the bar's Done: ticks off the current three-strike task. TaskHawk for ServiceNow makes the next. */
  async function strikeDone(loud) {
    const st = await ticketTaskState(true);
    if (!st.strike) { if (loud) flashNote('No open strike for this ticket.'); return false; }
    const res = await bg({ type: 'thEdit', id: st.strike.task.id, body: { completed: true } });
    if (thProblem(res)) return false;
    taskStateCache.at = 0;
    if (loud) flashNote(`Strike ${st.strike.n} of 3 done.` + (st.strike.n < 3 ? ' TaskHawk for ServiceNow adds the next one in 2 business days.' : ' If there\'s still no answer, resolve the ticket.'), 4200);
    return true;
  }

  /** The bar's timer button: TaskHawk's timer on the ticket's task (made if it isn't there yet). */
  async function toggleTicketTimer() {
    let st = await ticketTaskState(true);
    if (!st.main) {
      const made = await ticketToTask();
      if (!made) return null;
      st = await ticketTaskState(true);
      if (!st.main) return null;
    }
    const res = await bg({ type: 'thEdit', id: st.main.id, body: { timer: st.main.timing ? 'stop' : 'start' } });
    if (thProblem(res)) return null;
    taskStateCache.at = 0;
    const t = res.task || {};
    flashNote(t.timing ? 'Timing this ticket in TaskHawk' : 'Time on this ticket: ' + core.humanDuration((t.time_spent || 0) * 1000));
    return t;
  }

  /** Private notes also go on the ticket's TaskHawk task, so they follow you to your other PCs (Settings → TaskHawk). */
  async function noteToTaskHawk(number, text, before = '') {
    if (settings.thNotes === false) return;
    const st = await ticketTaskState(true);
    if (!st.main) return;
    const all = (await chrome.storage.local.get('sh_ticket_notes')).sh_ticket_notes || {};
    const theirs = String(st.main.notes || '');
    // Replace what SnipHawk put there last time; keep anything else written in TaskHawk.
    if (theirs === text) return;
    let notes = theirs && theirs !== before ? (before && theirs.includes(before) ? theirs.replace(before, text) : (text ? theirs + '\n\n' + text : theirs)) : text;
    notes = notes.trim();
    const res = await bg({ type: 'thEdit', id: st.main.id, body: { notes } });
    if (res && res.ok && all[number]) { all[number].pushed = text; await chrome.storage.local.set({ sh_ticket_notes: all }); }
  }

  /** [[%track(…)]] inside a ticket: a "Confirm delivery" task, due a few business days out, with the tracking link. */
  const trackedNow = new Set();
  async function trackingTask(num, t) {
    if (settings.thTrack === false || !looksLikeServiceNow()) return;
    const number = ticketNumberHere();
    if (!number || trackedNow.has(num)) return;
    trackedNow.add(num);
    const days = Math.max(1, +settings.thTrackDays || 3);
    const due = core.shiftDate(new Date(), `+${days} business days`, settings.holidays || []);
    due.setHours(0, 0, 0, 0);
    const who = findFieldValue('New hire name', document.documentElement) || findFieldValue('Requested for', document.documentElement) || findFieldValue('Caller', document.documentElement) || '';
    const res = await bg({ type: 'thTask', task: { id: 'sh:track:' + num, title: `${number}: Confirm delivery${who ? ' to ' + who : ''} (${t.carrier} ${num})`, due: due.getTime(), time: false, label: number, url: t.url, notes: `Tracking: ${t.url}\nTicket: ${topUrl()}` } });
    if (res && res.ok && res.created) flashNote(`Added to TaskHawk: confirm delivery by ${core.formatDate(due, 'dddd')}`, 3200);
  }

  /**
   * The checklist from Settings → TaskHawk as tasks for this ticket, with due dates counted from its Start date:
   * each line is "Step | -3 business days" (or just "Step").
   */
  async function makeChecklist(name, el) {
    const number = ticketNumberHere();
    const who = findFieldValue('New hire name', el) || findFieldValue('Employee name', el) || findFieldValue('Requested for', el) || '';
    let start = null;
    for (const l of ['Start date', 'Start Date', 'Hire date', 'Needed by', 'Due date']) {
      const v = findFieldValue(l, el);
      start = v && core.parseFieldDate(v);
      if (start) break;
    }
    const list = (name || 'Onboarding') + (who ? ': ' + who : number ? ': ' + number : '');
    // 1.9: a TaskHawk checklist template by that name wins (TaskHawk › ⋯ › Save as a template)
    const tpls = await bg({ type: 'thTemplates' });
    const want = (name || 'Onboarding').toLowerCase();
    const tpl = ((tpls && tpls.list) || []).find((x) => String(x.name).toLowerCase() === want);
    if (tpl) {
      const pad = (n) => String(n).padStart(2, '0');
      const s0 = start || new Date();
      const res = await bg({ type: 'thApply', body: { name: tpl.name, list, start: `${s0.getFullYear()}-${pad(s0.getMonth() + 1)}-${pad(s0.getDate())}`, label: number, url: number ? topUrl() : '' } });
      if (thProblem(res)) return 0;
      flashNote(`Added ${res.added} tasks to TaskHawk from your “${tpl.name}” template (${res.list})` + (start ? '' : ' — no start date found, so dates count from today'), 4200);
      return res.added || 0;
    }
    const lines = String(settings.thChecklist || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (!lines.length) { flashNote('Add your checklist in SnipHawk → Settings → TaskHawk, or save a list as a template in TaskHawk.'); return 0; }
    let made = 0;
    for (const [i, line] of lines.entries()) {
      const [step, off = ''] = line.split('|').map((x) => x.trim());
      let due = null;
      if (start && off) due = core.shiftDate(start, off.replace(/^0$/, ''), settings.holidays || []).getTime();
      else if (start) due = start.getTime();
      const res = await bg({ type: 'thTask', task: { id: `sh:check:${number || 'x'}:${i}`, title: step, due, list, label: number, url: number ? topUrl() : '' } });
      if (thProblem(res)) return made;
      made++;
    }
    flashNote(`Added ${made} tasks to TaskHawk (${list})` + (start ? '' : ' — no start date found, so no due dates'), 4200);
    return made;
  }

  /* ---------------------------- ServiceNow email window: subject from the ticket */

  let subjectDone = false;
  async function fillEmailSubject() {
    if (subjectDone || !active || !isEmailWindow() || !looksLikeServiceNow() || settings.snSubject === false) return;
    const c = innerControl(findControl('Subject', document.documentElement));
    if (!c || controlValue(c) == null || String(controlValue(c)).trim()) { subjectDone = true; return; }
    const fmt = settings.snSubjectFormat || '[[%field(Number)]] – [[%field(Short description)]]';
    const r = await core.expandBody(fmt, expandCtx(c));
    const text = String(r.text || '').replace(/\s*–\s*$/, '').replace(/^\s*–\s*/, '').trim();
    if (!text || subjectDone || String(controlValue(c)).trim()) return;
    subjectDone = true;
    const v = c.value;
    c.value = text;
    c.dispatchEvent(new Event('input', { bubbles: true }));
    c.dispatchEvent(new Event('change', { bubbles: true }));
    if (v === c.value) subjectDone = false;
  }

  /* ------------------------------------------ ticket summary for Teams/chat */

  async function copyTicketSummary() {
    if (!looksLikeServiceNow()) return false;
    const fmt = settings.snSummary || '[[%field(Number)]] · [[%field(Short description)]] · [[%field(Caller/Requested for)]]';
    const r = await core.expandBody(fmt, expandCtx(document.body || document.documentElement));
    const text = String(r.text || '').replace(/(\s·\s)+$/, '').replace(/^(\s·\s)+/, '').replace(/(\s·\s){2,}/g, ' · ').trim();
    if (!text || !/[A-Z]{2,6}\d{5,}/.test(text)) return false;
    const ok = await copyText(text);
    if (ok) flashNote('Copied: ' + text);
    return ok;
  }

  /** Puts plain text on the clipboard. */
  async function copyText(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
    (document.body || document.documentElement).appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    if (!ok && navigator.clipboard) { try { await navigator.clipboard.writeText(text); ok = true; } catch (e) { ok = false; } }
    return ok;
  }

  /* ------------------------------------- copy the fields you pick from a ticket */

  // Boxes on a ticket that aren't ticket information (search boxes, the empty comment boxes…).
  const NOT_TICKET_FIELDS = /^(search|global search|filter|filter navigator|go to|type to search|search menus|work notes|additional comments.*|comments|post|send|subject|to|cc|bcc|body|message)$/;
  const cleanLabel = (t) => String(t || '')
    .replace(/mandatory\s*-\s*must be populated before submit/ig, '')
    .replace(/field value has changed since last update/ig, '')
    .replace(/\bread only\b|\bmandatory\b/ig, '')
    .replace(/[*:]/g, ' ').replace(/\s+/g, ' ').trim();

  /** Every field on the ticket on screen, in page order: [{ key, label, value }]. */
  function ticketFields() {
    const out = [];
    const seen = new Set();
    walkDeep(document.documentElement, (el) => {
      if (out.length > 250) return true;
      if (/^SNIPHAWK-/.test(el.tagName) || /^SNIPHAWK-/.test(((el.getRootNode() || {}).host || {}).tagName || '')) return;
      let label = null;
      let c = null;
      if (el.tagName === 'LABEL') {
        label = el.textContent;
        const root = el.getRootNode();
        c = el.control || null;
        if (!c && el.htmlFor && root.getElementById) c = root.getElementById(el.htmlFor);
        if (!c) c = el.querySelector('input, textarea, select');
        if ((!c || controlValue(c) == null) && el.htmlFor && root.getElementById) {
          const ro = root.getElementById('sys_readonly.' + el.htmlFor.replace(/^sys_display\./, ''));
          if (ro) c = ro;
        }
        if (c && !visible(c) && !visible(el)) return;
      } else if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.tagName.includes('-')) {
        if (el.tagName.includes('-') && /button|icon|tab|menu|link|tooltip|avatar|badge|toggle|pill|chip|heading|header|alert|modal/i.test(el.tagName)) return;
        label = el.getAttribute('label') || el.getAttribute('aria-label') || el.getAttribute('data-label');
        c = el;
        if (!visible(el)) return;
      }
      if (!label || !c) return;
      const nice = cleanLabel(label);
      const key = normLabel(nice);
      if (!key || key.length > 120 || seen.has(key) || NOT_TICKET_FIELDS.test(key)) return;
      let v;
      if (c.tagName === 'INPUT' && /^(checkbox|radio)$/i.test(c.type)) { if (c.type === 'radio' && !c.checked) return; v = c.type === 'radio' ? (c.value || 'Yes') : (c.checked ? 'Yes' : 'No'); }
      else v = controlValue(c);
      const value = v == null ? '' : String(v).replace(/\u00a0/g, ' ').trim();
      if (!value || /^-+\s*none\s*-+$/i.test(value) || value.length > 20000 || normLabel(value) === key) return;
      seen.add(key);
      out.push({ key, label: nice, value });
    });
    return out;
  }

  /** The fields to offer: the ones on screen, or (in ServiceNow's email window) the ticket SnipHawk saw. */
  async function copyableFields() {
    let list = [];
    if (isEmailWindow()) {
      const res = await bg({ type: 'snFields', keys: emailKeys(), email: true });
      const f = (res && res.fields) || {};
      const order = res.order || [];
      const rank = (k) => (order.includes(k) ? order.indexOf(k) : 1e4);
      list = Object.keys(f).filter((k) => !NOT_TICKET_FIELDS.test(k) && f[k] && !/^-+\s*none\s*-+$/i.test(String(f[k]))).sort((a, b) => rank(a) - rank(b))
        .map((k) => ({ key: k, label: (res.labels && res.labels[k]) || k.charAt(0).toUpperCase() + k.slice(1), value: String(f[k]) }));
    } else list = ticketFields();
    const rec = await currentRecord(document.documentElement);
    if (rec.table && rec.sysId) list.push({ key: '~link', label: 'Link to the ticket', value: `${location.origin}/nav_to.do?uri=${encodeURIComponent(rec.table + '.do?sys_id=' + rec.sysId)}`, extra: true });
    else if (!isEmailWindow()) list.push({ key: '~link', label: 'Link to the ticket', value: topUrl(), extra: true });
    const last = isEmailWindow() ? '' : await lastComment('any');
    if (last) list.push({ key: '~last', label: 'Latest activity', value: last, extra: true });
    return list;
  }

  /** Fields ticked the first time, per ticket type. After that SnipHawk remembers what you ticked. */
  const DEFAULT_COPY = {
    inc: ['number', 'caller', 'short description', 'description'],
    ritm: ['number', 'item', 'requested for', 'short description', 'description'],
    sctask: ['number', 'request item', 'requested item', 'requested for', 'short description', 'description'],
    '': ['number', 'caller', 'requested for', 'short description', 'description'],
  };
  const COPY_KEY = 'sh_copy_fields';

  /** "Label: value" lines, values only, or one line joined with " · ". */
  function formatFields(list, fmt) {
    if (fmt === 'values') return list.map((f) => f.value).join('\n');
    if (fmt === 'line') return list.map((f) => f.value.replace(/\s*\n\s*/g, ' ')).join(' · ');
    return list.map((f) => (f.value.includes('\n') ? `${f.label}:\n${f.value}` : `${f.label}: ${f.value}`)).join('\n');
  }

  /** A small note in the corner of the page. */
  function flashNote(text, ms = 2600) {
    const doc = document;
    const c = palette(window);
    const host = doc.createElement('sniphawk-note');
    host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; right: 16px; bottom: ' + (document.querySelector('sniphawk-bar') ? 58 : 16) + 'px;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>.n{font:13px/1.4 "Segoe UI",system-ui,sans-serif;background:${c.bg};color:${c.text};border:1px solid ${c.border};border-left:3px solid ${c.accent};border-radius:10px;padding:9px 12px;box-shadow:0 10px 30px rgba(0,0,0,.25);max-width:420px;}</style><div class="n"></div>`;
    root.querySelector('.n').textContent = text;
    (doc.body || doc.documentElement).appendChild(host);
    setTimeout(() => host.remove(), ms);
  }

  /* -------------------------------------------------- the SnipHawk bar on tickets */

  let snBar = null;
  let lastBox = null;
  function trackBox(e) {
    const el = editableOf(e.composedPath ? e.composedPath()[0] : e.target);
    if (el && !(snBar && snBar.contains(el))) lastBox = el;
  }

  /** Where a bar click goes: the box you were last in, or the comment/work notes/email body box. */
  function barTarget() {
    if (lastBox && lastBox.isConnected) return lastBox;
    for (const label of ['Additional comments', 'Comments', 'Work notes', 'Body', 'Message']) {
      const c = innerControl(findControl(label, document.documentElement));
      const ed = c && editableOf(c);
      if (ed && visible(ed)) return ed;
    }
    return null;
  }

  function showSnBar() {
    if (snBar || !active || settings.snBar === false || !looksLikeServiceNow() || !document.body) return;
    const newForm = /[?&]sys_id=-1\b/.test(location.search) || /\/record\/[a-z0-9_]+\/-1\b/i.test(location.pathname);
    const isRecord = isEmailWindow() || ((idsHere(false).length || newForm) && ticketNumberHere());
    if (!isRecord) return;
    if (window !== window.top) { try { if (window.top.document.querySelector('sniphawk-bar')) return; } catch (e) { /* other site */ } }
    const c = palette(window);
    const host = document.createElement('sniphawk-bar');
    host.style.cssText = 'all: initial; position: fixed; z-index: 2147483646; right: 14px; bottom: 14px;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      .w { font: 13px/1.35 "Segoe UI", system-ui, sans-serif; color: ${c.text}; display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
      .pill { display: flex; align-items: center; gap: 6px; background: ${c.bg}; border: 1px solid ${c.border}; border-radius: 999px; padding: 5px 11px 5px 8px; cursor: pointer; box-shadow: 0 6px 18px rgba(0,0,0,.18); font-weight: 600; user-select: none; touch-action: none; }
      .pill.dragging { cursor: grabbing; box-shadow: 0 10px 28px rgba(0,0,0,.28); }
      .grip { color: ${c.text3}; font-size: 11px; letter-spacing: -2px; margin-right: 1px; cursor: grab; }
      .w.down { flex-direction: column-reverse; }
      .w.left { align-items: flex-start; }
      .pill:hover { border-color: ${c.accent}; }
      .dot { width: 10px; height: 10px; border-radius: 3px; background: ${c.accent}; }
      .x { margin-left: 4px; color: ${c.text3}; font-weight: 400; padding: 0 2px; }
      .x:hover { color: ${c.text}; }
      .panel { display: none; background: ${c.bg}; border: 1px solid ${c.border}; border-radius: 12px; padding: 6px; box-shadow: 0 12px 34px rgba(0,0,0,.25); width: 300px; max-height: 340px; overflow: auto; }
      .open .panel { display: block; }
      .h { font-size: 11px; font-weight: 700; color: ${c.text3}; text-transform: uppercase; letter-spacing: .04em; padding: 6px 8px 3px; }
      .it { display: flex; gap: 8px; align-items: baseline; padding: 6px 8px; border-radius: 8px; cursor: pointer; }
      .it:hover { background: ${c.soft}; }
      .ab { font: 600 12px ui-monospace, Consolas, monospace; color: ${c.accent2}; white-space: nowrap; }
      .pv { color: ${c.text2}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .act { display: flex; gap: 6px; padding: 6px 4px 2px; border-top: 1px solid ${c.border}; margin-top: 4px; }
      .btn { flex: 1; text-align: center; padding: 6px; border-radius: 8px; cursor: pointer; color: ${c.text2}; font-size: 12px; }
      .btn:hover { background: ${c.soft}; color: ${c.text}; }
      .empty { padding: 8px; color: ${c.text3}; font-size: 12px; }
      .panel.wide { width: 380px; max-height: none; overflow: visible; }
      .q { box-sizing: border-box; width: calc(100% - 8px); margin: 2px 4px 6px; padding: 6px 9px; border: 1px solid ${c.border}; border-radius: 8px; background: ${c.bg}; color: ${c.text}; font: inherit; outline: none; }
      .q:focus { border-color: ${c.accent}; }
      .fl { max-height: 290px; overflow: auto; }
      .fr { display: flex; gap: 8px; align-items: flex-start; padding: 5px 8px; border-radius: 8px; cursor: pointer; }
      .fr:hover { background: ${c.soft}; }
      .fr input { margin: 2px 0 0; accent-color: ${c.accent}; flex: none; }
      .fr .fx { min-width: 0; flex: 1; }
      .fr b { display: block; font-weight: 600; font-size: 12px; }
      .fr span { display: block; color: ${c.text2}; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .fr.extra b { color: ${c.accent2}; }
      .seg { display: flex; margin: 6px 4px 0; border: 1px solid ${c.border}; border-radius: 8px; overflow: hidden; }
      .seg div { flex: 1; text-align: center; padding: 5px 4px; font-size: 12px; color: ${c.text2}; cursor: pointer; }
      .seg div + div { border-left: 1px solid ${c.border}; }
      .seg div.on { background: ${c.soft}; color: ${c.text}; font-weight: 600; }
      .dot.has-note { box-shadow: 0 0 0 2px ${c.bg}, 0 0 0 3.5px #eab308; }
      .dot.sla-warn { background: #f59e0b; }
      .dot.sla-bad { background: #dc2626; }
      .note { margin: 4px; padding: 7px 9px; border-radius: 8px; background: #fef9c3; color: #422006; font-size: 12px; white-space: pre-wrap; cursor: pointer; max-height: 90px; overflow: auto; }
      .it.act1 .fx { min-width: 0; }
      .it.act1 b { display: block; font-weight: 600; font-size: 12.5px; }
      .it.act1 .pv { display: block; font-size: 11.5px; }
      .nt { resize: vertical; font-size: 12.5px; }
      .it.st .pv { color: ${c.text}; font-size: 13px; }
      .it.st.cur .ab, .it.st.cur .pv { color: ${c.accent2}; font-weight: 600; }
      .btn.sla { cursor: default; color: ${c.text}; font-weight: 600; }
      .btn.pri { flex: 1.7; white-space: nowrap; background: ${c.accent}; color: #fff; font-weight: 600; }
      .btn.pri:hover { background: ${c.accent}; color: #fff; filter: brightness(1.08); }
      .chips { display: flex; flex-wrap: wrap; gap: 5px; padding: 4px; }
      .chip { font-size: 11.5px; padding: 4px 9px; border-radius: 999px; background: ${c.soft}; color: ${c.text2}; display: flex; gap: 6px; align-items: center; }
      .chip.stale { background: #fef3c7; color: #92400e; }
      .chip.strike { background: #ede9fe; color: #4c1d95; }
      .chip.time { cursor: pointer; }
      .chip.time:hover { color: ${c.text}; }
      .chip.time.on { background: ${c.accent}; color: #fff; }
      .chip .cb { cursor: pointer; font-weight: 700; text-decoration: underline; }
      .dot.stale { box-shadow: 0 0 0 2px ${c.bg}, 0 0 0 3.5px #f59e0b; }
    </style><div class="w"><div class="panel"></div><div class="pill" title="Click to open · drag to move"><span class="grip">⋮⋮</span><span class="dot"></span>SnipHawk<span class="x" title="Hide on this page">×</span></div></div>`;
    const w = root.querySelector('.w');
    const panel = root.querySelector('.panel');
    const type = ticketTypeHere();
    // Extras on the bar: your private note on this ticket, other tickets from the same person, the SLA.
    const number = ticketNumberHere();
    let note = '';
    let sameWho = [];
    let thLinked = false;
    let thState = { main: null, strike: null, list: [] };
    let noteFromTh = false;
    const loadExtras = async () => {
      note = number ? await ticketNote(number) : '';
      if (thLinked && number) {
        thState = await ticketTaskState(true).catch(() => thState);
        // A note written on another PC comes back through TaskHawk
        noteFromTh = !note && !!(thState.main && thState.main.notes);
        if (noteFromTh) note = String(thState.main.notes);
      }
      const who = findFieldValue('Caller', document.documentElement) || findFieldValue('Requested for', document.documentElement) || '';
      sameWho = who ? (await recentTickets()).filter((t) => t.number !== number && t.who && t.who.toLowerCase() === who.toLowerCase()).slice(0, 5) : [];
      root.querySelector('.dot').classList.toggle('has-note', !!note);
      root.querySelector('.dot').classList.toggle('stale', !note && !!(thState.main && (thState.main.stale || thState.strike)));
    };
    loadExtras();
    let slaText = '';
    const slaTick = () => {
      if (settings.snSla === false || !host.isConnected) return;
      const m = slaMinutesLeft();
      const dot = root.querySelector('.dot');
      dot.classList.toggle('sla-bad', m != null && m <= 15);
      dot.classList.toggle('sla-warn', m != null && m > 15 && m <= 60);
      slaText = m == null ? '' : m < 0 ? 'SLA breached' : m < 60 ? `SLA: ${Math.round(m)} min left` : m < 1440 ? `SLA: ${Math.floor(m / 60)} h ${Math.round(m % 60)} min left` : `SLA: ${Math.round(m / 1440)} days left`;
      root.querySelector('.pill').title = 'Click to open · drag to move' + (slaText ? ' · ' + slaText : '');
    };
    setTimeout(slaTick, 500);
    const slaTimer = setInterval(() => { if (!host.isConnected) clearInterval(slaTimer); else slaTick(); }, 60000);
    const fmtDue = (d) => { if (!d) return ''; const x = new Date(d + 'T00:00'); const t = new Date(); t.setHours(0, 0, 0, 0); const days = Math.round((x - t) / 86400000); return days < 0 ? 'overdue' : days === 0 ? 'due today' : days === 1 ? 'due tomorrow' : 'due ' + core.formatDate(x, 'ddd'); };
    const statusHtml = () => {
      if (!thLinked) return '';
      const m = thState.main, st = thState.strike;
      const bits = [];
      if (st) bits.push(`<div class="chip strike"><b>Strike ${st.n} of 3</b> ${escHtml(fmtDue(st.task.due_date))}<span class="cb" data-a="strikedone">Done</span></div>`);
      if (m && m.stale) bits.push(`<div class="chip stale" title="No change in ServiceNow for ${m.quiet_days} business days">Quiet ${m.quiet_days} business day${m.quiet_days === 1 ? '' : 's'} · time to follow up</div>`);
      bits.push(`<div class="chip time${m && m.timing ? ' on' : ''}" data-a="timer" title="TaskHawk's timer on this ticket">${m && m.timing ? '■ Stop timer' : '▶ Start timer'}${m && m.time_spent ? ' · ' + escHtml(core.humanDuration(m.time_spent * 1000)) : ''}</div>`);
      return `<div class="chips">${bits.join('')}</div>`;
    };
    const extrasHtml = () => statusHtml() + (note ? `<div class="note" data-a="note" title="${noteFromTh ? 'From the ticket\'s task in TaskHawk' : 'Your private note'}. Click to edit.">📝 ${escHtml(note)}</div>` : '')
      + (sameWho.length ? `<div class="h">Also from ${escHtml(sameWho[0].who)}</div>` + sameWho.map((t) => `<div class="it tk" data-url="${escHtml(t.url)}"><span class="ab">${escHtml(t.number)}</span><span class="pv">${escHtml(t.short || '')}${t.state ? ' · ' + escHtml(t.state) : ''}</span></div>`).join('') : '');
    const renderTools = () => {
      panel.classList.remove('wide');
      panel.innerHTML = `<div class="h">Ticket tools</div>`
        + [['fill', 'Fill this ticket from what I copied', 'Copy fields from another ticket, an email or a Teams message ("Name: value" lines) first'],
          ['clone', 'Clone into a new incident', 'A new incident with this ticket\'s caller, description, category…'],
          ['assign', 'Assign to me', settings.me && settings.me.name ? 'Assigned to: ' + settings.me.name : 'Add your name in Settings → My info'],
          ['kb', 'Knowledge article draft', 'Copies a problem / cause / fix draft from this ticket'],
          ['editnote', note ? 'Edit my note on this ticket' : 'Add a private note to this ticket', 'Only on this computer; shows on the bar whenever you open it'],
          ['eod', 'Copy the tickets I worked on today', 'For a handoff or a Teams update'],
          ['state', 'Change state', (() => { const v = findFieldValue('State', document.documentElement); return v ? 'Now: ' + v : statesFor(type).join(' · '); })()],
          ['rows', 'Copy ticked rows as a table', (() => { const t = settings.snListCopy === false ? null : tickedRows()[0]; return t ? `${t.rows.length} row${t.rows.length === 1 ? '' : 's'} ticked: for email, Teams or Excel` : 'Tick rows in a related list below first'; })()],
          ['claude', 'Ask Claude about this ticket', 'Opens claude.ai with your question and the ticket\'s details typed in']]
          .map(([a, t, d]) => `<div class="it act1" data-a="${a}"><div class="fx"><b>${escHtml(t)}</b><span class="pv">${escHtml(d)}</span></div></div>`).join('')
        + '<div class="act"><div class="btn" data-a="back">Back</div></div>';
    };
    const renderStates = () => {
      panel.classList.remove('wide');
      const now = (findFieldValue('State', document.documentElement) || '').trim().toLowerCase();
      panel.innerHTML = `<div class="h">Change state of ${escHtml(number || 'this ticket')}</div>`
        + statesFor(type).map((st) => `<div class="it st${st.toLowerCase() === now ? ' cur' : ''}" data-state="${escHtml(st)}"><span class="ab">${st.toLowerCase() === now ? '●' : '○'}</span><span class="pv">${escHtml(st)}${st.toLowerCase() === now ? ' (now)' : ''}</span></div>`).join('')
        + '<div class="act"><div class="btn" data-a="tools">Back</div></div>';
    };
    const renderNote = () => {
      panel.classList.add('wide');
      panel.innerHTML = `<div class="h">My note on ${escHtml(number || 'this ticket')}</div><textarea class="q nt" rows="5" placeholder="Only you see this, on this computer. Like: Dan prefers phone, call after 2 PM"></textarea>`
        + '<div class="act"><div class="btn" data-a="back">Cancel</div><div class="btn" data-a="delnote">Delete</div><div class="btn pri" data-a="savenote">Save note</div></div>';
      const ta = panel.querySelector('.nt');
      ta.value = note;
      setTimeout(() => ta.focus(), 0);
    };
    const render = () => {
      panel.classList.remove('wide');
      // 1.9: a waiting ticket puts its strike snippets first; a quiet one its follow-up snippets
      const tagged = (x, ...want) => (x.tags || []).some((t) => want.includes(String(t).toLowerCase()));
      const st = thState.strike;
      const firstTitle = st ? `Strike ${st.n} of 3` : thState.main && thState.main.stale ? 'Follow up' : '';
      const first = st ? activeSnippets.filter((x) => tagged(x, 'strike' + st.n, 'strike')) : thState.main && thState.main.stale ? activeSnippets.filter((x) => tagged(x, 'followup', 'follow up', 'follow-up')) : [];
      const forType = activeSnippets.filter((x) => forTicketType(x, type) && !first.includes(x));
      const fav = activeSnippets.filter((x) => x.favorite && !forType.includes(x) && !first.includes(x));
      const item = (x) => `<div class="it" data-id="${escHtml(x.id)}"><span class="ab">${escHtml(x.name)}</span><span class="pv">${(x.private && settings.pinHash) || settings.privacyMode ? '••••••' : escHtml(core.humanize(x.body, lookup).replace(/\s+/g, ' ').slice(0, 70))}</span></div>`;
      const label = type ? type.toUpperCase() : 'this ticket';
      panel.innerHTML = extrasHtml() + (first.length ? `<div class="h">${escHtml(firstTitle)}</div>` + first.slice(0, 6).map(item).join('') : '')
        + (forType.length ? `<div class="h">For ${escHtml(label)}</div>` + forType.slice(0, 10).map(item).join('') : '')
        + (fav.length ? '<div class="h">Favorites</div>' + fav.slice(0, 10).map(item).join('') : '')
        + (!forType.length && !fav.length && !first.length ? '<div class="empty">Star snippets, or tag them with the ticket type (incident, ritm, sctask…), and they show up here.</div>' : '')
        + '<div class="act"><div class="btn" data-a="pick">All snippets…</div><div class="btn" data-a="fields">Copy fields…</div><div class="btn" data-a="copy">Copy summary</div></div>'
        + '<div class="act"><div class="btn" data-a="tools">Ticket tools…</div>' + (slaText ? `<div class="btn sla" title="From the ticket's SLA">${escHtml(slaText)}</div>` : '') + '</div>'
        + (thLinked ? '<div class="act"><div class="btn" data-a="task">Add to TaskHawk</div>' + (/^(ritm|sctask|req)$/.test(type) ? '<div class="btn" data-a="checklist">Onboarding checklist</div>' : '<div class="btn" data-a="done">Tick off its tasks</div>') + '</div>' : '');
    };
    // "Copy fields…": tick the fields you want this time; SnipHawk remembers them for the ticket type.
    let fieldList = [];
    let picked = new Set();
    let fmt = 'labels';
    let pickType = type;
    const renderFields = async () => {
      panel.classList.add('wide');
      panel.innerHTML = '<div class="empty">Reading the ticket…</div>';
      fieldList = await copyableFields();
      const saved = ((await chrome.storage.local.get(COPY_KEY).catch(() => ({})))[COPY_KEY]) || {};
      fmt = saved.fmt || 'labels';
      const number = ticketNumberHere() || (fieldList.find((f) => f.key === 'number') || {}).value || 'this ticket';
      pickType = type || core.ticketTypeOf(number) || '';
      const want = saved[pickType || 'other'] || DEFAULT_COPY[pickType] || DEFAULT_COPY[''];
      picked = new Set(fieldList.filter((f) => want.includes(f.key)).map((f) => f.key));
      panel.innerHTML = `<div class="h">Copy from ${escHtml(number)}</div>`
        + (fieldList.length ? '<input class="q" placeholder="Find a field…">' : '')
        + '<div class="fl">' + (fieldList.length ? fieldList.map((f) => `<label class="fr${f.extra ? ' extra' : ''}" data-k="${escHtml(f.key)}"><input type="checkbox"${picked.has(f.key) ? ' checked' : ''}><div class="fx"><b>${escHtml(f.label)}</b><span>${escHtml(f.value.replace(/\s+/g, ' ').slice(0, 120))}</span></div></label>`).join('')
          : '<div class="empty">' + (isEmailWindow() ? 'Open the ticket once first, then come back to this email window.' : 'No fields found on this page.') + '</div>') + '</div>'
        + `<div class="seg">${[['labels', 'Label: value'], ['values', 'Values only'], ['line', 'One line']].map(([k, t]) => `<div data-f="${k}"${fmt === k ? ' class="on"' : ''}>${t}</div>`).join('')}</div>`
        + '<div class="act"><div class="btn" data-a="fall">All</div><div class="btn" data-a="fnone">None</div><div class="btn" data-a="back">Back</div><div class="btn pri" data-a="fcopy"></div></div>';
      countLabel();
    };
    const countLabel = () => { const b = panel.querySelector('[data-a="fcopy"]'); if (b) b.textContent = picked.size ? `Copy ${picked.size} field${picked.size === 1 ? '' : 's'}` : 'Copy'; };
    const savePicks = () => chrome.storage.local.get(COPY_KEY).then((r) => {
      const all = r[COPY_KEY] || {};
      all[pickType || 'other'] = [...picked];
      all.fmt = fmt;
      return chrome.storage.local.set({ [COPY_KEY]: all });
    }).catch(() => {});
    const copyPicked = async () => {
      const list = fieldList.filter((f) => picked.has(f.key));
      if (!list.length) { flashNote('Tick the fields you want to copy.'); return; }
      savePicks();
      const ok = await copyText(formatFields(list, fmt));
      w.classList.remove('open');
      flashNote(ok ? `Copied ${list.length} field${list.length === 1 ? '' : 's'}: ${list.map((f) => f.label).join(', ')}` : 'Couldn\'t copy. Try again.');
    };
    panel.addEventListener('change', (e) => {
      const row = e.target.closest('.fr');
      if (!row) return;
      if (e.target.checked) picked.add(row.dataset.k); else picked.delete(row.dataset.k);
      countLabel();
    });
    panel.addEventListener('input', (e) => {
      if (!e.target.classList.contains('q')) return;
      const q = e.target.value.trim().toLowerCase();
      panel.querySelectorAll('.fr').forEach((r) => { r.style.display = !q || r.textContent.toLowerCase().includes(q) ? '' : 'none'; });
    });
    panel.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && panel.classList.contains('wide') && !e.target.classList.contains('nt')) { e.preventDefault(); copyPicked(); }
      if (e.key === 'Escape') w.classList.remove('open');
    });
    openFieldsHere = () => { render(); w.classList.add('open'); renderFields(); };

    bg({ type: 'thStatus' }).then((r) => { thLinked = !!(r && r.state === 'linked'); if (thLinked) loadExtras(); });
    root.querySelector('.pill').addEventListener('mousedown', (e) => e.preventDefault());
    panel.addEventListener('mousedown', (e) => { if (!e.target.closest('input, textarea')) e.preventDefault(); });
    // Drag the pill to move the bar anywhere; it stays there on this site (Settings → ServiceNow resets it).
    const pill = root.querySelector('.pill');
    const POS_KEY = 'sh_bar_pos';
    const site = location.hostname;
    const place = (right, bottom) => {
      const vw = window.innerWidth, vh = window.innerHeight;
      const pw = pill.offsetWidth || 110, ph = pill.offsetHeight || 32;
      right = Math.min(Math.max(4, right), Math.max(4, vw - pw - 4));
      bottom = Math.min(Math.max(4, bottom), Math.max(4, vh - ph - 4));
      // Open the list away from the edges: below the pill near the top, to the right near the left edge.
      // The host is pinned on the pill's side, so opening the list never moves the pill.
      const down = bottom > vh / 2;
      const left = right > vw / 2;
      w.classList.toggle('down', down);
      w.classList.toggle('left', left);
      if (down) { host.style.top = (vh - bottom - ph) + 'px'; host.style.bottom = 'auto'; }
      else { host.style.bottom = bottom + 'px'; host.style.top = 'auto'; }
      if (left) { host.style.left = (vw - right - pw) + 'px'; host.style.right = 'auto'; }
      else { host.style.right = right + 'px'; host.style.left = 'auto'; }
      return { right, bottom };
    };
    let pos = { right: 14, bottom: 14 };
    chrome.storage.local.get(POS_KEY).then((r) => { const p = (r[POS_KEY] || {})[site]; if (p) pos = place(p.right, p.bottom); }).catch(() => {});
    window.addEventListener('resize', () => { pos = place(pos.right, pos.bottom); });
    let drag = null;
    let dragged = false;
    pill.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.x')) return;
      drag = { x: e.clientX, y: e.clientY, right: pos.right, bottom: pos.bottom };
      dragged = false;
      pill.setPointerCapture(e.pointerId);
    });
    pill.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!dragged && Math.abs(dx) + Math.abs(dy) < 5) return;
      if (!dragged) { dragged = true; w.classList.remove('open'); pill.classList.add('dragging'); }
      pos = place(drag.right - dx, drag.bottom - dy);
    });
    const endDrag = (e) => {
      if (!drag) return;
      drag = null;
      pill.classList.remove('dragging');
      try { pill.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      if (dragged) {
        chrome.storage.local.get(POS_KEY).then((r) => { const all = r[POS_KEY] || {}; all[site] = pos; return chrome.storage.local.set({ [POS_KEY]: all }); }).catch(() => {});
      }
    };
    pill.addEventListener('pointerup', endDrag);
    pill.addEventListener('pointercancel', endDrag);
    pill.addEventListener('click', (e) => {
      if (dragged) { dragged = false; e.preventDefault(); return; }
      if (e.target.closest('.x')) { host.remove(); snBar = null; snBarHidden = true; return; }
      if (!w.classList.contains('open')) { slaTick(); render(); loadExtras().then(() => { if (w.classList.contains('open') && !panel.classList.contains('wide') && !panel.querySelector('.act1')) render(); }); }
      w.classList.toggle('open');
    });
    panel.addEventListener('click', async (e) => {
      const it = e.target.closest('.it');
      const btn = e.target.closest('.btn');
      const seg = e.target.closest('.seg div');
      if (seg) { fmt = seg.dataset.f; panel.querySelectorAll('.seg div').forEach((d) => d.classList.toggle('on', d === seg)); return; }
      if (btn && btn.dataset.a === 'fields') { renderFields(); return; }
      if (btn && btn.dataset.a === 'tools') { renderTools(); return; }
      const chip = e.target.closest('[data-a="timer"], [data-a="strikedone"]');
      if (chip) {
        if (chip.dataset.a === 'timer') { chip.textContent = '…'; await toggleTicketTimer(); }
        else await strikeDone(true);
        await loadExtras();
        render();
        return;
      }
      if (btn && btn.dataset.a === 'savenote') { await saveTicketNote(number, panel.querySelector('.nt').value); await loadExtras(); render(); return; }
      if (btn && btn.dataset.a === 'delnote') { await saveTicketNote(number, ''); await loadExtras(); render(); return; }
      const tool = e.target.closest('.act1, .note');
      if (tool) {
        const a = tool.dataset.a;
        if (a === 'state') { renderStates(); return; }
        if (a === 'note' || a === 'editnote') { if (!number) { flashNote('No ticket number here.'); return; } renderNote(); return; }
        w.classList.remove('open');
        if (a === 'fill') fillFromClipboard();
        else if (a === 'clone') cloneTicket();
        else if (a === 'assign') assignToMe();
        else if (a === 'kb') kbDraft();
        else if (a === 'eod') endOfDayList(true);
        else if (a === 'claude') askClaude(document.documentElement);
        else if (a === 'rows') copyTickedRows();
        return;
      }
      const stRow = e.target.closest('.it.st');
      if (stRow) { w.classList.remove('open'); changeState(stRow.dataset.state); return; }
      const tk = e.target.closest('.it.tk');
      if (tk) { w.classList.remove('open'); if (tk.dataset.url) report('openUrl', { url: tk.dataset.url }); return; }
      if (btn && btn.dataset.a === 'back') { render(); return; }
      if (btn && btn.dataset.a === 'fcopy') { copyPicked(); return; }
      if (btn && (btn.dataset.a === 'fall' || btn.dataset.a === 'fnone')) {
        const on = btn.dataset.a === 'fall';
        panel.querySelectorAll('.fr').forEach((r) => { if (r.style.display === 'none') return; r.querySelector('input').checked = on; if (on) picked.add(r.dataset.k); else picked.delete(r.dataset.k); });
        countLabel();
        return;
      }
      if (e.target.closest('.fr, .q, .nt')) return;
      if (btn && btn.dataset.a === 'copy') { w.classList.remove('open'); copyTicketSummary(); return; }
      if (btn && btn.dataset.a === 'task') { w.classList.remove('open'); ticketToTask(); return; }
      if (btn && btn.dataset.a === 'done') { w.classList.remove('open'); completeTicketTasks(true); return; }
      if (btn && btn.dataset.a === 'checklist') { w.classList.remove('open'); makeChecklist('Onboarding', document.documentElement); return; }
      const el = barTarget();
      if (btn && btn.dataset.a === 'pick') { w.classList.remove('open'); if (el) { el.focus(); openPicker(el); } else flashNote('Click in a text box first.'); return; }
      if (!it) return;
      const snip = snippets.find((x) => x.id === it.dataset.id);
      w.classList.remove('open');
      if (!el) { flashNote('Click in the comment, work notes or email box first.'); return; }
      el.focus();
      await insertSnippet(el, snip, 0, 'menu');
    });
    document.body.appendChild(host);
    snBar = host;
  }
  let snBarHidden = false;
  let openFieldsHere = null;

  /** Opens the bar's "Copy fields…" checklist (picker command, right-click, keyboard shortcut). */
  function openCopyFields() {
    if (!looksLikeServiceNow()) return false;
    if (!snBar) { snBarHidden = false; showSnBar(); }
    if (!snBar || !openFieldsHere) { flashNote('Open a ticket (INC, RITM, SCTASK…) first.'); return false; }
    openFieldsHere();
    return true;
  }

  /** The next text box after `el` in page order (for [[%tab]]), skipping hidden and read-only ones. */
  function nextEditable(el) {
    const all = [];
    const doc = el.ownerDocument;
    walkDeep(doc.documentElement, (node) => {
      const ed = editableOf(node);
      if (ed !== node) return;
      if (ed.tagName === 'INPUT' && (ed.type === 'hidden')) return;
      const rects = ed.getClientRects();
      if (!rects.length) return;
      const cs = ed.ownerDocument.defaultView.getComputedStyle(ed);
      if (cs.visibility === 'hidden' || cs.display === 'none') return;
      all.push(ed);
    });
    const i = all.indexOf(el);
    return i >= 0 ? all[i + 1] || null : null;
  }

  /* ------------------------------------------------------ editor frames */

  /*
   * Rich-text editors (ServiceNow's email and knowledge editors use TinyMCE) often live in frames
   * the page writes itself, which browsers don't give extensions. SnipHawk listens in those frames
   * from the page around them.
   */
  function adoptFrames() {
    walkDeep(document.documentElement, (node) => {
      if (node.tagName !== 'IFRAME' && node.tagName !== 'FRAME') return;
      let w = null;
      let d = null;
      try { w = node.contentWindow; d = node.contentDocument; } catch (e) { return; }
      if (!w || !d || !d.documentElement) return;
      if (d.documentElement.hasAttribute('data-sniphawk')) return; // has its own SnipHawk
      // Adding the same listener twice is ignored, so this is safe to repeat.
      w.addEventListener('keydown', onKeyDown, true);
      w.addEventListener('mousedown', onMouseDown, true);
      w.addEventListener('input', onInput, true);
      w.addEventListener('focusout', onFocusOut, true);
      w.addEventListener('copy', onCopy, true);
    });
  }

  /* ---------------------------------------- fill named fields, click buttons */

  /** Finds the control for a field label (or a button, with kind 'button'), nearest visible first. */
  function findControl(label, fromEl, kind = 'field') {
    const want = normLabel(label);
    if (!want) return null;
    const score = (text) => {
      const t = normLabel(text);
      if (!t) return 0;
      if (t === want) return 3;
      if (t.startsWith(want + ' ') || t.endsWith(' ' + want)) return 2;
      return 0;
    };
    const search = (scope) => {
      let best = null;
      const take = (sc, el) => {
        if (!el || el === fromEl) return;
        const v = visible(el) ? sc : sc - 10;
        if (!best || v > best.score) best = { score: v, el };
      };
      walkDeep(scope, (el) => {
        if (kind === 'button') {
          const isBtn = el.tagName === 'BUTTON' || el.tagName === 'A' || el.getAttribute('role') === 'button' ||
            (el.tagName === 'INPUT' && /^(submit|button)$/i.test(el.type)) || (el.tagName.includes('-') && el.hasAttribute('label') && /button/i.test(el.tagName));
          if (!isBtn) return;
          const text = el.getAttribute('aria-label') || el.getAttribute('title') || (el.tagName === 'INPUT' ? el.value : '') || el.getAttribute('label') || el.textContent;
          const sc = score(text);
          if (sc) take(sc, el);
          return;
        }
        if (el.tagName === 'LABEL') {
          const sc = score(el.textContent);
          if (!sc) return;
          const root = el.getRootNode();
          let c = el.control || null;
          if (!c && el.htmlFor && root.getElementById) c = root.getElementById(el.htmlFor);
          if (!c) c = el.querySelector('input, textarea, select, [contenteditable="true"]');
          take(sc + 0.5, c);
          return;
        }
        for (const attr of ['label', 'aria-label', 'data-label', 'placeholder', 'title']) {
          const a = el.getAttribute(attr);
          if (!a) continue;
          const sc = score(a);
          if (sc && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable || el.tagName.includes('-'))) take(sc, el);
          break;
        }
      });
      return best;
    };
    let fallback = null;
    for (const scope of scopesFrom(fromEl)) {
      const hit = search(scope);
      if (hit && hit.score > 0) return hit.el;
      if (hit && !fallback) fallback = hit.el;
    }
    return fallback;
  }

  /** The real input inside a control (web components keep theirs in a shadow root). */
  function innerControl(c) {
    if (!c) return null;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(c.tagName) || c.isContentEditable) return c;
    if (c.shadowRoot) {
      const inner = c.shadowRoot.querySelector('input:not([type=hidden]), textarea, select, [contenteditable="true"]');
      if (inner) return innerControl(inner);
    }
    return c.querySelector ? c.querySelector('input:not([type=hidden]), textarea, select, [contenteditable="true"]') : null;
  }

  /** Puts a value in a field: text boxes are replaced, dropdowns pick the matching choice, checkboxes tick. */
  function setControl(c, value) {
    const v = String(value).replace(/^\n+|\n+$/g, '');
    if (c.tagName === 'SELECT') {
      const lv = v.trim().toLowerCase();
      const opt = [...c.options].find((o) => o.text.trim().toLowerCase() === lv || o.value.toLowerCase() === lv) ||
        [...c.options].find((o) => o.text.trim().toLowerCase().startsWith(lv));
      if (opt) { c.value = opt.value; c.dispatchEvent(new Event('input', { bubbles: true })); notifyChanged(c); }
      return !!opt;
    }
    if (c.tagName === 'INPUT' && /^(checkbox|radio)$/i.test(c.type)) {
      const want = /^(yes|true|on|checked|1|x)$/i.test(v.trim());
      if (c.checked !== want) c.click();
      return true;
    }
    c.focus();
    if (isField(c)) c.select();
    else { const sel = getSel(c); const r = c.ownerDocument.createRange(); r.selectNodeContents(c); sel.removeAllRanges(); sel.addRange(r); }
    insertText(c, v);
    if (isField(c)) notifyChanged(c);
    return true;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Runs [[%set]], [[%click]] and [[%wait]] steps; plain text goes where the cursor is. Returns the last box used. */
  let lastSetLabel = '';
  async function runSteps(el, steps) {
    let target = null; // a control picked by [[%set]]
    let cur = el;
    const missing = [];
    for (const st of steps) {
      if (st.type === 'text') {
        if (target) {
          setControl(target, st.value);
          if (editableOf(target)) cur = editableOf(target);
          // Resolving or closing a ticket ticks off its TaskHawk tasks
          if (settings.thAutoDone !== false && looksLikeServiceNow() && /^state\b/i.test(lastSetLabel) && /resolved|closed|complete|cancel/i.test(st.value)) completeTicketTasks(false);
        }
        else { cur.focus(); insertText(cur, st.value); if (isField(cur)) notifyChanged(cur); }
      } else if (st.type === 'set') {
        lastSetLabel = st.value;
        let c = innerControl(findControl(st.value, cur));
        // [[%set(Resolution code/Close code)]] tries each name.
        if (!c && st.value.includes('/')) for (const part of st.value.split('/').map((x) => x.trim()).filter(Boolean)) { c = innerControl(findControl(part, cur)); if (c) break; }
        if (!c) { missing.push(st.value); target = null; continue; }
        target = c;
      } else if (st.type === 'click') {
        if (noSnButtons()) { missing.push(st.value + ' button (SnipHawk never presses ServiceNow buttons: Settings → ServiceNow)'); target = null; continue; }
        const b = findControl(st.value, cur, 'button');
        if (b) { b.click(); await sleep(150); } else missing.push(st.value + ' button');
        target = null;
      } else if (st.type === 'wait') {
        await sleep(+st.value || 0);
      }
    }
    if (missing.length) {
      showBubble(cur, 'tip', `<div class="tip"><span class="logo"></span>Couldn't find ${missing.map((m) => '“' + escHtml(m) + '”').join(', ')} on this page</div>`, 6000);
    }
    return cur;
  }

  /* --------------------------------------------------- save a form as snippet */

  function labelFor(c) {
    const root = c.getRootNode();
    if (c.id && root.querySelector) {
      try { const l = root.querySelector(`label[for="${CSS.escape(c.id)}"]`); if (l) return l.textContent; } catch (e) { /* ignore */ }
    }
    const wrap = c.closest && c.closest('label');
    if (wrap) return wrap.textContent;
    const lb = c.getAttribute('aria-labelledby');
    if (lb && root.getElementById) return lb.split(/\s+/).map((id) => (root.getElementById(id) || {}).textContent || '').join(' ');
    const host = root.host;
    if (host && host.getAttribute('label')) return host.getAttribute('label');
    return c.getAttribute('aria-label') || c.getAttribute('placeholder') || c.getAttribute('title') || '';
  }

  /** Everything filled in on this page's form, as [[%set(Label)]]value lines. */
  function captureForm() {
    const lines = [];
    const seen = new Set();
    walkDeep(topDocument().documentElement, (el) => {
      if (!/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !el.isContentEditable) return;
      if (el.isContentEditable && el.parentElement && el.parentElement.isContentEditable) return;
      if (el.tagName === 'INPUT' && /^(hidden|password|submit|button|file|image|reset)$/i.test(el.type)) return;
      if (el.disabled || el.readOnly || !visible(el)) return;
      const raw = labelFor(el).replace(/mandatory\s*-\s*must be populated before submit/ig, '').replace(/[*:]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!raw || raw.length > 60) return;
      let value;
      if (el.tagName === 'INPUT' && /^(checkbox|radio)$/i.test(el.type)) { if (!el.checked) return; value = 'yes'; }
      else value = controlValue(el);
      if (value == null || !String(value).trim()) return;
      const key = raw.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      lines.push(`[[%set(${raw.replace(/[|()[\]]/g, '')})]]${String(value).trim()}`);
    });
    return lines.join('\n');
  }

  /* ------------------------------------------------------------- text tools */

  const TEXT_TOOLS = [
    ['UPPERCASE', (t) => t.toUpperCase()],
    ['lowercase', (t) => t.toLowerCase()],
    ['Title Case', (t) => t.toLowerCase().replace(/(^|[\s(\-"'])(\p{L})/gu, (m, a, b) => a + b.toUpperCase())],
    ['Sentence case', (t) => t.toLowerCase().replace(/(^\s*|[.!?]\s+|\n\s*)(\p{L})/gu, (m, a, b) => a + b.toUpperCase())],
    ['Tidy spacing', (t) => t.replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').replace(/ ([,.!?;:])/g, '$1').trim()],
    ['Join into one line', (t) => t.replace(/\s*\n+\s*/g, ' ').replace(/\s{2,}/g, ' ').trim()],
    ['Bullet list', (t) => t.split(/\n/).map((x) => x.trim()).filter(Boolean).map((x) => '• ' + x.replace(/^[-*•]\s*/, '')).join('\n')],
    ['Numbered list', (t) => t.split(/\n/).map((x) => x.trim()).filter(Boolean).map((x, i) => (i + 1) + '. ' + x.replace(/^(\d+[.)]|[-*•])\s*/, '')).join('\n')],
    ['Sort lines A→Z', (t) => t.split(/\n/).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })).join('\n')],
    ['Remove duplicate lines', (t) => { const seen = new Set(); return t.split(/\n/).filter((x) => { const k = x.trim().toLowerCase(); if (k && seen.has(k)) return false; seen.add(k); return true; }).join('\n'); }],
  ];

  let tools = null;

  /** A menu of text changes for the selected text (in a text box it's replaced; elsewhere copied). */
  function openTextTools() {
    closeTextTools();
    let el = editableOf(deepActive());
    let text = '';
    let saved = null;
    if (el) {
      const ctx = caretContext(el);
      text = ctx ? ctx.selected : '';
      if (isField(el) && !text) { el.select(); text = el.value; }
      else if (!text && el.isContentEditable) { const sel = getSel(el); const r = el.ownerDocument.createRange(); r.selectNodeContents(el); sel.removeAllRanges(); sel.addRange(r); text = sel.toString(); }
      saved = saveSelection(el);
    } else {
      text = String(document.getSelection() || '');
    }
    if (!text.trim()) { if (el) showBubble(el, 'tip', '<div class="tip"><span class="logo"></span>Select some text first</div>', 3000); return; }
    const doc = el ? el.ownerDocument : document;
    const win = doc.defaultView;
    const c = palette(win);
    let rect;
    if (el) rect = isField(el) ? el.getBoundingClientRect() : caretRect(el);
    else { const r = document.getSelection().getRangeAt(0).getBoundingClientRect(); rect = r; }
    const host = doc.createElement('sniphawk-tools');
    host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; top: 0; left: 0;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
        .m { position: fixed; width: 250px; padding: 6px; border-radius: 12px; font: 13px/1.35 "Segoe UI", system-ui, -apple-system, sans-serif;
          background: ${c.bg}; color: ${c.text}; border: 1px solid ${c.border}; box-shadow: 0 18px 50px rgba(0,0,0,.35); }
        .h { font-size: 11px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: ${c.text3}; padding: 4px 8px 6px; }
        button { display: flex; width: 100%; gap: 8px; align-items: center; text-align: left; border: 0; background: transparent; color: inherit;
          font: inherit; padding: 6px 8px; border-radius: 7px; cursor: pointer; }
        button:hover, button:focus { background: ${c.soft}; outline: none; }
        kbd { margin-left: auto; font: 11px ui-monospace, monospace; color: ${c.text3}; }
      </style><div class="m" role="menu"><div class="h">Text tools ${el ? '' : '· result is copied'}</div>
      ${TEXT_TOOLS.map(([name], i) => `<button role="menuitem" data-i="${i}">${escHtml(name)}<kbd>${i < 9 ? i + 1 : 0}</kbd></button>`).join('')}</div>`;
    (doc.body || doc.documentElement).appendChild(host);
    const m = root.querySelector('.m');
    m.style.left = Math.max(6, Math.min(rect.left, win.innerWidth - 262)) + 'px';
    const top = rect.bottom + 6 + 380 > win.innerHeight ? Math.max(6, rect.top - 386) : rect.bottom + 6;
    m.style.top = top + 'px';
    const apply = async (i) => {
      const out = TEXT_TOOLS[i][1](text);
      closeTextTools();
      if (el) {
        restoreSelection(el, saved);
        insertText(el, out);
        if (isField(el)) notifyChanged(el);
      } else {
        try { await navigator.clipboard.writeText(out); } catch (e) {
          const ta = document.createElement('textarea'); ta.value = out; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
        }
      }
    };
    m.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) apply(+b.dataset.i); });
    const onKey = (e) => {
      if (!e.composedPath().includes(host)) return;
      e.stopPropagation();
      const btns = [...root.querySelectorAll('button')];
      const i = btns.indexOf(root.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); closeTextTools(); if (el) restoreSelection(el, saved); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); btns[(i + 1) % btns.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length].focus(); }
      else if (/^[0-9]$/.test(e.key)) { e.preventDefault(); const n = e.key === '0' ? 9 : +e.key - 1; if (TEXT_TOOLS[n]) apply(n); }
    };
    doc.addEventListener('keydown', onKey, true);
    const outside = (e) => { if (!e.composedPath().includes(host)) closeTextTools(); };
    doc.addEventListener('mousedown', outside, true);
    tools = { host, cleanup: () => { doc.removeEventListener('keydown', onKey, true); doc.removeEventListener('mousedown', outside, true); } };
    root.querySelector('button').focus();
  }
  function closeTextTools() {
    if (!tools) return;
    tools.cleanup();
    tools.host.remove();
    tools = null;
  }

  /* -------------------------------------------------- leftover blank warning */

  const insertedBlanks = new Set(); // %placeholders% SnipHawk put on this page
  let bypassBlanksUntil = 0;

  /** Text boxes near `from` that still contain a placeholder SnipHawk inserted. */
  function leftoverBlanks(from) {
    if (!settings.blankWarning || !insertedBlanks.size || Date.now() < bypassBlanksUntil) return [];
    const found = [];
    const doc = from.ownerDocument || document;
    walkDeep(doc.documentElement, (el) => {
      const ed = editableOf(el);
      if (ed !== el || !visible(el)) return;
      const text = isField(el) ? el.value : el.innerText;
      for (const name of insertedBlanks) if (text && text.includes(name)) { found.push({ el, name }); break; }
    });
    return found;
  }

  function warnBlanks(found, proceed) {
    const { el, name } = found[0];
    const doc = el.ownerDocument;
    const c = palette(doc.defaultView);
    const host = doc.createElement('sniphawk-warn');
    host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; inset: 0;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
        .back { position: fixed; inset: 0; background: rgba(5,8,14,.35); display: grid; place-items: start center; padding-top: 14vh; font: 14px/1.45 "Segoe UI", system-ui, sans-serif; }
        .d { width: min(440px, calc(100vw - 32px)); background: ${c.bg}; color: ${c.text}; border: 1px solid ${c.border}; border-radius: 14px; box-shadow: 0 24px 60px rgba(0,0,0,.45); padding: 18px 20px 16px; }
        h3 { margin: 0 0 6px; font-size: 15px; } p { margin: 0; color: ${c.text2}; } code { font: 600 13px ui-monospace, monospace; color: ${c.accent2}; }
        .a { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
        button { height: 34px; padding: 0 14px; border-radius: 8px; border: 1px solid ${c.border}; background: ${c.bg2}; color: ${c.text}; font: inherit; font-weight: 600; cursor: pointer; }
        button.go { background: ${c.accent}; border-color: ${c.accent}; color: #1a1204; }
      </style><div class="back"><div class="d" role="alertdialog" aria-modal="true">
        <h3>A blank is still empty</h3><p><code>${escHtml(name)}</code> is still in your text${found.length > 1 ? `, and ${found.length - 1} more` : ''}. Fill it in before it goes out?</p>
        <div class="a"><button class="send">Send anyway</button><button class="go">Fill it in</button></div></div></div>`;
    (doc.body || doc.documentElement).appendChild(host);
    const close = () => host.remove();
    root.querySelector('.go').addEventListener('click', () => {
      close();
      session = { el, names: [...insertedBlanks], from: 0 };
      el.focus();
      selectNextPlaceholder(el);
    });
    root.querySelector('.send').addEventListener('click', () => {
      close();
      found.forEach((f) => insertedBlanks.delete(f.name));
      bypassBlanksUntil = Date.now() + 10000;
      proceed();
    });
    root.querySelector('.go').focus();
  }

  const SEND_WORDS = /^(send|submit|save|post|update|reply|reply all|resolve|close|add|done|ok|publish|share|comment)\b/i;

  function onClickCapture(e) {
    if (!active || !insertedBlanks.size) return;
    const path = e.composedPath ? e.composedPath() : [e.target];
    const btn = path.find((n) => n && n.nodeType === 1 && (n.tagName === 'BUTTON' || n.getAttribute('role') === 'button' || (n.tagName === 'INPUT' && /^(submit|button)$/i.test(n.type))));
    if (!btn) return;
    const label = (btn.getAttribute('aria-label') || btn.getAttribute('title') || btn.value || btn.textContent || '').trim();
    if (!SEND_WORDS.test(label)) return;
    const found = leftoverBlanks(btn);
    if (!found.length) return;
    stop(e);
    warnBlanks(found, () => btn.click());
  }

  function onSubmitCapture(e) {
    if (!active || !insertedBlanks.size) return;
    const found = leftoverBlanks(e.target);
    if (!found.length) return;
    stop(e);
    const form = e.target;
    warnBlanks(found, () => { if (form.requestSubmit) form.requestSubmit(); else form.submit(); });
  }

  /* ---------------------------------------------------------- clipboard copies */

  function onCopy() {
    if (!active || !settings.clipHistory) return;
    let text = '';
    const a = deepActive();
    if (a && isField(a)) {
      if (a.tagName === 'INPUT' && a.type === 'password') return;
      text = a.value.slice(a.selectionStart, a.selectionEnd);
    } else {
      text = String(getSelection() || '');
    }
    if (text.trim()) report('copied', { text });
  }

  /* ------------------------------------------------------------ the picker */

  let picker = null;

  /** The snippet picker: favorites, this site's and recent snippets, plus emoji (:), clipboard (#) and commands (>). */
  async function openPicker(el, startQuery = '') {
    closePicker();
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const saved = saveSelection(el);
    let rect = el.getBoundingClientRect();
    if (!isField(el) && saved.range) { const rr = saved.range.getClientRects(); if (rr.length) rect = rr[rr.length - 1]; }
    else if (isField(el)) rect = caretRect(el);

    const stats = await new Promise((r) => { try { chrome.storage.local.get('sh_stats', (g) => r((g && g.sh_stats) || {})); } catch (e) { r({}); } });
    const clips = await new Promise((r) => { try { chrome.runtime.sendMessage({ type: 'clips' }, (res) => { void chrome.runtime.lastError; r((res && res.list) || []); }); } catch (e) { r([]); } });
    const pins = await new Promise((r) => { try { chrome.storage.local.get('sh_pins', (g) => r((g && g.sh_pins) || [])); } catch (e) { r([]); } });
    const drafts = await loadDrafts();
    const hereKey = boxKey(el);
    const emptyBox = !boxText(el).trim();
    const suggestedHere = emptyBox && settings.suggestSnippet !== false ? suggestFor(el).map((x) => x.s) : [];
    const uses = (stats && stats.snippets) || {};
    const url = topUrl();
    const siteFolders = new Set(folders.filter((f) => f.sites && core.isBlocked(String(f.sites).split(/[,\s]+/).filter(Boolean), url)).map((f) => f.id));
    const forSite = (s) => siteFolders.has(s.folderId) || (s.variants || []).some((v) => core.isBlocked(String(v.sites || '').split(/[,\s]+/).filter(Boolean), url));
    const c = palette(win);
    const host = doc.createElement('sniphawk-picker');
    host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; top: 0; left: 0;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        .box { position: fixed; width: 400px; max-height: 420px; display: flex; flex-direction: column; overflow: hidden;
          font: 13.5px/1.4 "Segoe UI", system-ui, -apple-system, sans-serif; border-radius: 12px;
          background: ${c.bg}; color: ${c.text}; border: 1px solid ${c.border}; box-shadow: 0 18px 50px rgba(0,0,0,.35); }
        .top { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid ${c.line}; }
        .logo { width: 18px; height: 18px; border-radius: 5px; background: ${c.accent}; flex: none; }
        input { flex: 1; border: 0; outline: 0; background: transparent; color: inherit; font: inherit; font-size: 14px; }
        .list { overflow: auto; padding: 6px; }
        .sec { font-size: 10.5px; font-weight: 700; letter-spacing: .07em; text-transform: uppercase; color: ${c.text3}; padding: 8px 10px 4px; }
        .it { display: flex; gap: 10px; align-items: center; padding: 7px 10px; border-radius: 8px; cursor: pointer; }
        .it.on { background: ${c.soft}; }
        .tx { flex: 1; min-width: 0; }
        .ab { font: 600 12.5px ui-monospace, Consolas, monospace; color: ${c.accent2}; }
        .tag { font: 600 10px system-ui, sans-serif; margin-left: 6px; padding: 0 5px; border-radius: 4px; background: ${c.soft}; }
        .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; vertical-align: 1px; }
        .pv { font-size: 12.5px; color: ${c.text2}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .big { font-size: 20px; width: 28px; text-align: center; flex: none; }
        .empty { padding: 18px; text-align: center; color: ${c.text3}; }
        .foot { padding: 6px 12px; font-size: 11.5px; color: ${c.text3}; border-top: 1px solid ${c.line}; }
      </style>
      <div class="box" role="dialog" aria-label="SnipHawk">
        <div class="top"><span class="logo"></span><input placeholder="Search snippets" aria-label="Search snippets"></div>
        <div class="list" role="listbox"></div>
        <div class="foot">Enter insert · Esc close · <b>:</b> emoji · <b>#</b> clipboard · <b>!</b> lost text · <b>&gt;</b> commands</div>
      </div>`;
    (doc.body || doc.documentElement).appendChild(host);
    const box = root.querySelector('.box');
    let top = rect.bottom + 6;
    if (top + 420 > win.innerHeight && rect.top > 430) top = rect.top - 426;
    box.style.left = Math.max(8, Math.min(rect.left, win.innerWidth - 412)) + 'px';
    box.style.top = Math.max(8, top) + 'px';

    const input = root.querySelector('input');
    const list = root.querySelector('.list');
    const lookupFn = (n) => lookup(n);
    let items = [];
    let sel = 0;
    const preview = (s) => (s.private || settings.privacyMode ? '••••••' : core.humanize(s.body, lookupFn).slice(0, 90));
    const when = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago'; };
    const draftItem = (d) => ({ kind: 'text', text: d.text, html: `<div class="tx"><div><span class="ab">${escHtml(d.number || d.label || d.site)}</span><span class="tag">${escHtml(when(d.time))}</span></div><div class="pv">${settings.privacyMode ? '••••••' : escHtml(d.text.replace(/\s+/g, ' ').slice(0, 110))}</div></div>` });
    const snipItem = (s) => ({ kind: 'snip', s, html: `<div class="tx"><div>${s.color ? `<span class="dot" style="background:${escHtml(s.color)}"></span>` : ''}<span class="ab">${escHtml(s.name)}</span>${s.favorite ? '<span class="tag">★</span>' : ''}${s.html || s.markdown ? '<span class="tag">Formatted</span>' : ''}</div><div class="pv">${escHtml(preview(s))}</div></div>` });
    let dueTasks = null;
    if (settings.thPicker !== false) {
      bg({ type: 'thAll', query: { due: 'today' } }).then((r) => {
        dueTasks = (r && !r.error && r.list) || [];
        try { if (dueTasks.length && !input.value.trim()) render(); } catch (e) { /* picker closed */ }
      });
    }
    const COMMANDS = [
      ['New snippet', () => report('formCaptured', { body: '', title: '' })],
      ['Save this form as a snippet', () => { const body = captureForm(); report('formCaptured', { body, title: '' }); }],
      ['Text tools for the selection', () => { restoreSelection(el, saved); openTextTools(); }],
      ['Pause SnipHawk for an hour', () => report('pause', { minutes: 60 })],
      ['Turn SnipHawk off on this site', async () => { const d = await store.load(); let h = ''; try { h = new URL(url).hostname; } catch (e) { /* ignore */ } if (h && !d.settings.blocklist.includes(h)) { d.settings.blocklist.push(h); await store.save(d); } }],
      ['Open SnipHawk', () => report('openOptions', {})],
      ['Open Insights', () => report('openOptions', { hash: '#insights' })],
      ['Copy ticket summary (ServiceNow)', () => copyTicketSummary()],
      ['Copy ticket fields… (ServiceNow)', () => openCopyFields()],
      ['Ask Claude…', () => setTimeout(() => askClaude(el), 0)],
      ['Paste as plain text', () => pastePlain(el)],
      ['Fill this ticket from what I copied (ServiceNow)', () => fillFromClipboard()],
      ['Clone into a new incident (ServiceNow)', () => cloneTicket()],
      ['Assign to me (ServiceNow)', () => assignToMe()],
      ...[...new Set([...TICKET_STATES.inc, ...TICKET_STATES.task])].map((st) => [`Set state: ${st} (ServiceNow)`, () => changeState(st)]),
      ...(settings.snNoButtons === true ? [] : [
        ['Save (ServiceNow)', () => pressButton(['Save'])],
        ['Update (ServiceNow)', () => pressButton(['Update'])],
        ['Resolve (ServiceNow)', () => pressButton(['Resolve', 'Resolve Incident', 'Close Task', 'Close'])],
        ['Post (ServiceNow)', () => pressButton(['Post', 'Post comment', 'Post work notes'])],
      ]),
      ['Go to work notes (ServiceNow)', () => goToBox('Work notes')],
      ['Go to additional comments (ServiceNow)', () => goToBox('Additional comments')],
      ['Knowledge article draft from this ticket (ServiceNow)', () => kbDraft()],
      ['Copy the tickets I worked on today (ServiceNow)', () => endOfDayList(true)],
      ['Get back lost text', () => setTimeout(() => openPicker(el, '!'), 0)],
      ['Pin what I copied', async () => { const t = await getClipboard(); if (!t.trim()) { flashNote('Nothing on the clipboard.'); return; } report('pinClip', { text: t }); flashNote('Pinned. Find it in the picker under # and in the toolbar button.'); }],
      ['Add this ticket to TaskHawk', () => ticketToTask()],
      ['Tick off this ticket\'s TaskHawk tasks', () => completeTicketTasks(true)],
      ['Make the onboarding checklist in TaskHawk', () => makeChecklist('Onboarding', el)],
      ['Start the call timer', () => { try { chrome.runtime.sendMessage({ type: 'timer', what: 'start' }, () => { void chrome.runtime.lastError; flashNote('Call timer started'); }); } catch (e) { /* gone */ } }],
    ];
    const render = () => {
      const raw = input.value;
      const q = raw.trim().toLowerCase();
      const sections = [];
      if (q.startsWith('>')) {
        const qq = q.slice(1).trim();
        sections.push(['Commands', COMMANDS.filter(([n]) => !qq || n.toLowerCase().includes(qq)).map(([n, fn]) => ({ kind: 'cmd', fn, html: `<div class="tx">${escHtml(n)}</div>` }))]);
      } else if (q.startsWith('!')) {
        const qq = q.slice(1).trim();
        const match = (d) => !qq || (d.text + ' ' + d.label + ' ' + d.number + ' ' + d.site).toLowerCase().includes(qq);
        const here = drafts.filter((d) => d.key === hereKey && match(d));
        const site = drafts.filter((d) => d.key !== hereKey && d.site === location.hostname && match(d));
        const other = drafts.filter((d) => d.key !== hereKey && d.site !== location.hostname && match(d));
        sections.push(['Typed in this box', here.map(draftItem)], ['On this site', site.map(draftItem)], ['Elsewhere', other.map(draftItem)]);
      } else if (q.startsWith('#')) {
        const qq = q.slice(1).trim();
        sections.push(['Pinned', pins.filter((p) => !qq || p.text.toLowerCase().includes(qq)).map((p) => ({ kind: 'text', text: p.text, html: `<span class="big" style="font-size:14px;color:${c.accent2}">📌</span><div class="tx"><div class="pv" style="color:${c.text}">${settings.privacyMode ? '••••••' : escHtml(p.text.replace(/\s+/g, ' ').slice(0, 120))}</div></div>` }))]);
        sections.push(['Recent copies', clips.map((t, i) => ({ t, i })).filter(({ t }) => !qq || t.toLowerCase().includes(qq))
          .map(({ t, i }) => ({ kind: 'text', text: t, html: `<span class="big" style="font-size:12px;color:${c.text3}">${i + 1}</span><div class="tx"><div class="pv" style="color:${c.text}">${settings.privacyMode ? '••••••' : escHtml(t.replace(/\s+/g, ' ').slice(0, 120))}</div></div>` }))]);
      } else if (q.startsWith(':')) {
        const qq = q.slice(1).trim();
        const ex = SH.extras;
        const emo = ex.EMOJI.filter(([k, , words]) => !qq || k.includes(qq) || words.includes(qq)).slice(0, 40)
          .map(([k, v]) => ({ kind: 'text', text: v, html: `<span class="big">${v}</span><div class="tx"><span class="ab">:${escHtml(k)}:</span></div>` }));
        const sym = ex.SYMBOL_PICKS.filter(([v, name]) => !qq || name.includes(qq)).slice(0, 30)
          .map(([v, name]) => ({ kind: 'text', text: v, html: `<span class="big">${escHtml(v)}</span><div class="tx">${escHtml(name)}</div>` }));
        sections.push(['Emoji', emo], ['Symbols', sym]);
      } else if (!q) {
        const tType = looksLikeServiceNow() ? ticketTypeHere() : '';
        const typed = tType ? activeSnippets.filter((s) => forTicketType(s, tType)) : [];
        const fav = activeSnippets.filter((s) => s.favorite && !typed.includes(s));
        const site = settings.siteFirst !== false ? activeSnippets.filter((s) => !s.favorite && !typed.includes(s) && forSite(s)) : [];
        const shown = new Set([...typed, ...fav, ...site].map((s) => s.id));
        const recent = activeSnippets.filter((s) => !shown.has(s.id) && uses[s.id]).sort((a, b) => uses[b.id].last - uses[a.id].last).slice(0, 5);
        recent.forEach((s) => shown.add(s.id));
        const rest = activeSnippets.filter((s) => !shown.has(s.id)).sort((a, b) => a.name.localeCompare(b.name));
        const due = (dueTasks || []).slice(0, 6).map((t) => ({ kind: 'cmd', fn: () => { if (t.url) report('openUrl', { url: t.url }); }, html: `<span class="big" style="font-size:12px;color:${c.text3}">${t.due_date && t.due_date < core.formatDate(new Date(), 'YYYY-MM-DD') ? '!' : '•'}</span><div class="tx"><div class="pv" style="color:${c.text}">${escHtml(t.title)}</div></div>` }));
        const lostHere = drafts.filter((d) => d.key === hereKey);
        if (emptyBox && lostHere.length) sections.push(['Get back what you typed here', lostHere.slice(0, 2).map(draftItem)]);
        const sugg = suggestedHere.filter((s) => !typed.includes(s));
        if (sugg.length) sections.push(['Suggested here', sugg.map(snipItem)]);
        sections.push(['Due today in TaskHawk', due]);
        sections.push(['For this ' + (tType ? tType.toUpperCase() : 'ticket'), typed.map(snipItem)], ['Favorites', fav.map(snipItem)], ['For this site', site.map(snipItem)], ['Recent', recent.map(snipItem)], ['All snippets', rest.slice(0, 60).map(snipItem)]);
      } else {
        const hits = activeSnippets
          .filter((s) => s.name.toLowerCase().includes(q) || (!s.private && s.body.toLowerCase().includes(q)) || (s.tags || []).some((t) => t.toLowerCase().includes(q)) || (s.note || '').toLowerCase().includes(q))
          .map((s) => {
            const n = s.name.toLowerCase();
            let rank = n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : 3;
            if (s.favorite) rank -= 0.5;
            if (settings.siteFirst !== false && forSite(s)) rank -= 0.3;
            if (forTicketType(s, looksLikeServiceNow() ? ticketTypeHere() : '')) rank -= 0.4;
            return { s, rank };
          })
          .sort((a, b) => a.rank - b.rank || a.s.name.localeCompare(b.s.name))
          .slice(0, 50).map((x) => snipItem(x.s));
        sections.push(['', hits]);
        if (q.length >= 2) {
          const emo = SH.extras.EMOJI.filter(([k, , words]) => k.includes(q) || words.split(' ').some((w) => w.startsWith(q))).slice(0, 6)
            .map(([k, v]) => ({ kind: 'text', text: v, html: `<span class="big">${v}</span><div class="tx"><span class="ab">:${escHtml(k)}:</span></div>` }));
          sections.push(['Emoji', emo]);
        }
      }
      items = [];
      let html = '';
      for (const [title, arr] of sections) {
        if (!arr.length) continue;
        if (title) html += `<div class="sec">${escHtml(title)}</div>`;
        for (const it of arr) { html += `<div class="it ${items.length === sel ? 'on' : ''}" data-i="${items.length}" role="option">${it.html}</div>`; items.push(it); }
      }
      sel = Math.min(sel, Math.max(0, items.length - 1));
      list.innerHTML = html || `<div class="empty">${q.startsWith('#') ? 'Nothing copied yet in this browser session' : 'Nothing matches'}</div>`;
      const on = list.querySelector('.it.on');
      if (on) on.scrollIntoView({ block: 'nearest' });
    };
    const choose = (it) => {
      closePicker();
      if (it.kind === 'cmd') { it.fn(); return; }
      restoreSelection(el, saved);
      if (it.kind === 'text') { insertText(el, it.text); if (isField(el)) notifyChanged(el); return; }
      insertSnippet(el, it.s, 0, 'picker');
    };
    input.addEventListener('input', () => { sel = 0; render(); });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); render(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); render(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (items[sel]) choose(items[sel]); }
      else if (e.key === 'Escape') { e.preventDefault(); closePicker(); restoreSelection(el, saved); }
    });
    ['keyup', 'keypress'].forEach((t) => input.addEventListener(t, (e) => e.stopPropagation()));
    list.addEventListener('mousedown', (e) => e.preventDefault());
    list.addEventListener('click', (e) => { const it = e.target.closest('.it'); if (it) choose(items[+it.dataset.i]); });
    const outside = (e) => { if (!e.composedPath().includes(host)) closePicker(); };
    doc.addEventListener('mousedown', outside, true);
    picker = { host, cleanup: () => doc.removeEventListener('mousedown', outside, true) };
    if (startQuery) input.value = startQuery;
    render();
    input.focus();
  }

  function closePicker() {
    if (!picker) return;
    picker.cleanup();
    picker.host.remove();
    picker = null;
  }

  /* ------------------------------------------------------ shared overlay look */

  function isDark(win) {
    if (settings.theme === 'dark') return true;
    if (settings.theme === 'light') return false;
    return !!(win.matchMedia && win.matchMedia('(prefers-color-scheme: dark)').matches);
  }
  function palette(win) {
    const d = isDark(win);
    return {
      bg: d ? '#161c28' : '#ffffff', bg2: d ? '#0f141d' : '#f4f6fa', text: d ? '#e8ecf4' : '#141a26', text2: d ? '#a9b3c6' : '#4d5870',
      text3: d ? '#707c93' : '#8590a6', border: d ? '#313d55' : '#d6dce8', line: d ? '#263044' : '#e6eaf2',
      accent: d ? '#f59e0b' : '#d97706', accent2: d ? '#fbbf24' : '#b45309', soft: d ? 'rgba(245,158,11,.16)' : 'rgba(217,119,6,.12)',
    };
  }

  /** Where the caret is on screen, for text boxes too (measured with a hidden copy of the box). */
  function caretRect(el) {
    if (!isField(el)) {
      const sel = getSel(el);
      if (sel.rangeCount) {
        const r = sel.getRangeAt(0).cloneRange();
        r.collapse(false);
        const rects = r.getClientRects();
        if (rects.length) return rects[rects.length - 1];
      }
      return el.getBoundingClientRect();
    }
    const doc = el.ownerDocument;
    const cs = doc.defaultView.getComputedStyle(el);
    const div = doc.createElement('div');
    ['boxSizing', 'width', 'height', 'overflowX', 'overflowY', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth',
      'borderLeftWidth', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontStyle', 'fontVariant',
      'fontWeight', 'fontStretch', 'fontSize', 'lineHeight', 'fontFamily', 'textAlign', 'textTransform', 'textIndent',
      'letterSpacing', 'wordSpacing', 'tabSize'].forEach((p) => { div.style[p] = cs[p]; });
    div.style.position = 'absolute';
    div.style.visibility = 'hidden';
    div.style.top = '0';
    div.style.left = '-9999px';
    div.style.whiteSpace = el.tagName === 'INPUT' ? 'pre' : 'pre-wrap';
    div.style.wordWrap = 'break-word';
    const pos = el.selectionEnd || 0;
    div.textContent = el.value.slice(0, pos);
    const span = doc.createElement('span');
    span.textContent = el.value.slice(pos) || '.';
    div.appendChild(span);
    (doc.body || doc.documentElement).appendChild(div);
    const r = el.getBoundingClientRect();
    const top = r.top + span.offsetTop - el.scrollTop;
    const left = r.left + span.offsetLeft - el.scrollLeft;
    const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.25 || 18;
    div.remove();
    const x = Math.max(r.left, Math.min(left, r.right - 8));
    const y = Math.max(r.top, Math.min(top, r.bottom - lh));
    return { left: x, right: x, top: y, bottom: y + lh };
  }

  /* ------------------------------------------------------------- bubbles */

  let bubble = null; // { host, kind, el, items, word, timer }

  /** A small note under the caret (suggestions while typing, tips). Never takes focus. */
  function showBubble(el, kind, html, ms) {
    hideBubble();
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const c = palette(win);
    const rect = caretRect(el);
    const host = doc.createElement('sniphawk-bubble');
    host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; top: 0; left: 0; pointer-events: none;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
        .b { position: fixed; max-width: 420px; padding: 6px 8px; border-radius: 10px; font: 12.5px/1.4 "Segoe UI", system-ui, -apple-system, sans-serif;
          background: ${c.bg}; color: ${c.text}; border: 1px solid ${c.border}; box-shadow: 0 10px 30px rgba(0,0,0,.25); }
        .row { display: flex; gap: 8px; align-items: baseline; padding: 3px 6px; border-radius: 6px; white-space: nowrap; }
        .row.on { background: ${c.soft}; }
        .ab { font: 600 12px ui-monospace, Consolas, monospace; color: ${c.accent2}; }
        .pv { color: ${c.text2}; overflow: hidden; text-overflow: ellipsis; max-width: 300px; }
        .k { margin-left: auto; font-size: 11px; color: ${c.text3}; padding-left: 10px; }
        .tip { padding: 2px 4px; }
        .logo { display: inline-block; width: 9px; height: 9px; border-radius: 3px; background: ${c.accent}; margin-right: 6px; }
      </style><div class="b">${html}</div>`;
    (doc.body || doc.documentElement).appendChild(host);
    const b = root.querySelector('.b');
    const vh = win.innerHeight;
    const vw = win.innerWidth;
    const h = b.offsetHeight || 40;
    const w = b.offsetWidth || 200;
    let top = rect.bottom + 6;
    if (top + h > vh - 4) top = rect.top - h - 6;
    b.style.top = Math.max(4, top) + 'px';
    b.style.left = Math.max(4, Math.min(rect.left - 6, vw - w - 8)) + 'px';
    bubble = { host, kind, el, timer: ms ? setTimeout(hideBubble, ms) : null };
    return bubble;
  }

  function hideBubble() {
    if (!bubble) return;
    clearTimeout(bubble.timer);
    bubble.host.remove();
    bubble = null;
  }

  const escHtml = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

  /* ---------------------------------------------- suggestions while typing */

  /** The word being typed if it could be the start of an abbreviation, with the snippets it matches. */
  function hintMatches(before) {
    const word = (before.match(/(\S+)$/) || [])[1];
    if (!word) return null;
    for (let i = 0; i < word.length; i++) {
      if (i > 0 && /[\p{L}\p{N}_]/u.test(word[i - 1])) continue;
      const w = word.slice(i);
      if (w.length < 2) break;
      const lw = settings.caseSensitive ? w : w.toLowerCase();
      const items = activeSnippets
        .filter((x) => (settings.caseSensitive ? x.name : x.name.toLowerCase()).startsWith(lw))
        .sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || a.name.length - b.name.length || a.name.localeCompare(b.name))
        .slice(0, 3);
      if (items.length) return { word: w, items };
    }
    return null;
  }

  function showHint(el, m) {
    const lookupFn = (n) => lookup(n);
    const rows = m.items.map((x, i) => `<div class="row ${i === 0 ? 'on' : ''}"><span class="ab">${escHtml(x.name)}</span>
      <span class="pv">${escHtml(x.private || settings.privacyMode ? '••••••' : core.humanize(x.body, lookupFn).slice(0, 70))}</span>${i === 0 ? '<span class="k">Tab</span>' : ''}</div>`).join('');
    const b = showBubble(el, 'hint', rows, 0);
    b.word = m.word;
    b.items = m.items;
  }

  /* ----------------------------------------------- typing notes (local only) */

  const typed = new WeakMap(); // element -> { buf }
  const tipShown = new Map();  // snippet id -> time

  function onInput(e) {
    if (!active || !alive()) return;
    const path = e.composedPath ? e.composedPath() : [e.target];
    if (bubble && bubble.kind === 'picker') return;
    const el = editableOf(path[0]) || editableOf(deepActive());
    if (!el) return;
    draftSoon(el);
    checkSoon(el);
    const t = typed.get(el) || { buf: '' };
    if (selfInput) { t.buf += '\n'; typed.set(el, t); return; }
    if (e.inputType === 'insertText' && e.data) t.buf += e.data;
    else if (e.inputType === 'deleteContentBackward') t.buf = t.buf.slice(0, -1);
    else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') t.buf += '\n';
    else t.buf += '\n'; // pasted or expanded text isn't "typed": break sentences there
    if (t.buf.length > 4000) t.buf = t.buf.slice(-3000);
    typed.set(el, t);

    // Suggestions while typing an abbreviation.
    if (settings.inlineHints && e.inputType === 'insertText' && !inCodeEditor(el)) {
      const ctx = caretContext(el);
      const m = ctx && ctx.collapsed ? hintMatches(ctx.before) : null;
      if (m) { showHint(el, m); return; }
    }
    if (bubble && bubble.kind === 'hint') hideBubble();

    // "You have a snippet for this": you just typed out a snippet's text by hand.
    if (e.inputType === 'insertText' && e.data && /[\s.!?,]/.test(e.data) && coverTips.length) {
      const tail = core.phraseKey(t.buf.slice(-500));
      for (const c of coverTips) {
        if (!tail.endsWith(c.key)) continue;
        const last = tipShown.get(c.s.id) || 0;
        if (Date.now() - last < 30 * 60 * 1000) break;
        tipShown.set(c.s.id, Date.now());
        showBubble(el, 'tip', `<div class="tip"><span class="logo"></span>Tip: type <span class="ab">${escHtml(c.s.name)}</span> then ${escHtml(settings.hotkey)} for this next time</div>`, 6000);
        break;
      }
    }
  }

  /** Smart suggestions: when you leave a text box, its typed sentences are counted (in this browser only). */
  function onFocusOut(e) {
    if (bubble && bubble.kind !== 'picker') hideBubble();
    if (!active || !settings.suggestions) return;
    const path = e.composedPath ? e.composedPath() : [e.target];
    const el = editableOf(path[0]);
    if (!el) return;
    harvest(el);
  }

  function harvest(el) {
    const t = typed.get(el);
    if (!t || t.buf.length < 20) return;
    const sentences = t.buf
      .split(/\n+|(?<=[.!?])\s+/)
      .map((x) => x.trim())
      .filter((x) => x.length >= 20 && x.length <= 300 && x.split(/\s+/).length >= 4);
    t.buf = '';
    if (sentences.length) report('phrases', { list: sentences });
  }

  /* -------------------------------------------------------- undo expansion */

  function canUndo(el) {
    if (!lastExp || lastExp.el !== el || Date.now() - lastExp.time > 20000) return false;
    if (isField(el)) return el.selectionStart === el.selectionEnd && el.selectionEnd === lastExp.end;
    const sel = getSel(el);
    return sel.rangeCount && sel.getRangeAt(0).collapsed;
  }

  function undoExpansion(el) {
    const exp = lastExp;
    lastExp = null;
    hideBubble();
    el.focus();
    const doc = el.ownerDocument;
    if (isField(el)) {
      try { doc.execCommand('undo'); } catch (e) { /* ignore */ }
      if (el.value !== exp.before.value) {
        el.value = exp.before.value;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'historyUndo' }));
      }
      el.setSelectionRange(exp.before.caret, exp.before.caret);
      notifyChanged(el);
      return;
    }
    for (let i = 0; i < 3; i++) {
      try { doc.execCommand('undo'); } catch (e) { break; }
      const ctx = caretContext(el);
      if (ctx && (ctx.before.endsWith(exp.abbr) || ctx.selected === exp.abbr)) break;
    }
    const sel = getSel(el);
    if (sel.rangeCount && !sel.getRangeAt(0).collapsed) sel.collapseToEnd();
  }

  /* -------------------------------------------------------- fill-in forms */

  /** Asks a snippet's fill-in questions. Resolves with { label key: value } or null if cancelled. */
  const ANSWERS_KEY = 'sh_form_answers';
  function openForm(el, sn, fields) {
    // eslint-disable-next-line no-async-promise-executor
    return new Promise(async (resolve) => {
      // Fill-in forms start with what you typed last time for this snippet (Settings → Typing helpers).
      const remember = settings.rememberAnswers !== false && !sn.private;
      let mem = {};
      if (remember) { try { mem = (((await chrome.storage.local.get(ANSWERS_KEY))[ANSWERS_KEY] || {})[sn.id]) || {}; } catch (e) { mem = {}; } }
      const defOf = (f) => (Object.prototype.hasOwnProperty.call(mem, f.key) && typeof mem[f.key] === 'string' ? mem[f.key] : f.def);
      closePicker();
      hideBubble();
      const doc = el.ownerDocument;
      const win = doc.defaultView;
      const c = palette(win);
      const host = doc.createElement('sniphawk-form');
      host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; inset: 0;';
      const root = host.attachShadow({ mode: 'closed' });
      const fieldHtml = fields.map((f, i) => {
        const id = 'f' + i;
        if (f.type === 'check') {
          return `<label class="chk"><input type="checkbox" id="${id}" data-k="${escHtml(f.key)}"${mem[f.key] === true ? ' checked' : ''}><span>${escHtml(f.label)}</span></label>`;
        }
        let ctl;
        if (f.type === 'choice') ctl = `<select id="${id}" data-k="${escHtml(f.key)}">${f.options.map((o) => `<option${mem[f.key] === o ? ' selected' : ''}>${escHtml(o)}</option>`).join('')}</select>`;
        else if (f.type === 'paragraph') ctl = `<textarea id="${id}" data-k="${escHtml(f.key)}" rows="3">${escHtml(defOf(f) || '')}</textarea>`;
        else ctl = `<input id="${id}" data-k="${escHtml(f.key)}" value="${escHtml(defOf(f) || '')}" autocomplete="off">`;
        return `<label class="fld"><span>${escHtml(f.label)}</span>${ctl}</label>`;
      }).join('');
      root.innerHTML = `<style>
          .back { position: fixed; inset: 0; background: rgba(5,8,14,.45); display: grid; place-items: start center; padding-top: 10vh;
            font: 14px/1.45 "Segoe UI", system-ui, -apple-system, sans-serif; color: ${c.text}; }
          .dlg { width: min(520px, calc(100vw - 32px)); max-height: 80vh; display: flex; flex-direction: column; background: ${c.bg};
            border: 1px solid ${c.border}; border-radius: 14px; box-shadow: 0 24px 60px rgba(0,0,0,.45); overflow: hidden; }
          .head { display: flex; align-items: center; gap: 10px; padding: 16px 18px 6px; }
          .logo { width: 22px; height: 22px; border-radius: 6px; background: ${c.accent}; flex: none; }
          h3 { margin: 0; font-size: 15px; }
          .ab { font: 600 12.5px ui-monospace, Consolas, monospace; color: ${c.accent2}; }
          .body { padding: 8px 18px; overflow: auto; }
          .fld { display: block; margin: 10px 0; }
          .fld > span { display: block; font-size: 12px; font-weight: 600; color: ${c.text2}; margin-bottom: 5px; }
          input:not([type=checkbox]), select, textarea { width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 8px;
            border: 1px solid ${c.border}; background: ${c.bg2}; color: ${c.text}; font: inherit; }
          input:focus, select:focus, textarea:focus { outline: none; border-color: ${c.accent}; box-shadow: 0 0 0 3px ${c.soft}; }
          .chk { display: flex; gap: 9px; align-items: center; margin: 10px 0; cursor: pointer; }
          .chk input { width: 16px; height: 16px; accent-color: ${c.accent}; margin: 0; }
          .pv { margin-top: 12px; padding: 10px 12px; border-radius: 9px; background: ${c.bg2}; border: 1px dashed ${c.border};
            white-space: pre-wrap; font-size: 13px; max-height: 160px; overflow: auto; }
          .pvl { font-size: 11.5px; font-weight: 600; color: ${c.text3}; margin-top: 12px; text-transform: uppercase; letter-spacing: .06em; }
          .acts { display: flex; justify-content: flex-end; gap: 8px; padding: 14px 18px 16px; border-top: 1px solid ${c.line}; }
          button { height: 34px; padding: 0 16px; border-radius: 8px; border: 1px solid ${c.border}; background: ${c.bg2}; color: ${c.text};
            font: inherit; font-weight: 600; cursor: pointer; }
          button.go { background: ${c.accent}; border-color: ${c.accent}; color: #1a1204; }
          .hint { font-size: 11.5px; color: ${c.text3}; margin-right: auto; align-self: center; }
        </style>
        <div class="back"><div class="dlg" role="dialog" aria-modal="true" aria-label="Fill in the snippet">
          <div class="head"><span class="logo"></span><h3>Fill in <span class="ab">${escHtml(sn.name)}</span></h3></div>
          <div class="body">${fieldHtml}<div class="pvl">Preview</div><div class="pv"></div></div>
          <div class="acts"><span class="hint">Ctrl+Enter to insert · Esc to cancel</span><button class="no">Cancel</button><button class="go">Insert</button></div>
        </div></div>`;
      (doc.body || doc.documentElement).appendChild(host);
      const ctls = [...root.querySelectorAll('[data-k]')];
      const values = () => {
        const v = {};
        ctls.forEach((x) => { v[x.dataset.k] = x.type === 'checkbox' ? x.checked : x.value; });
        return v;
      };
      let seq = 0;
      const preview = async () => {
        const my = ++seq;
        const ctx = { ...expandCtx(el), form: values(), getClipboard: async () => '(clipboard)' };
        const out = await core.expandBody(sn.body, ctx);
        if (my !== seq) return;
        root.querySelector('.pv').textContent = out.text.split(core.TAB_MARK).join('  →  ');
      };
      const done = (v) => {
        host.remove();
        doc.removeEventListener('keydown', trap, true);
        if (v && remember) {
          chrome.storage.local.get(ANSWERS_KEY).then((r) => {
            const all = r[ANSWERS_KEY] || {};
            all[sn.id] = v;
            const ids = Object.keys(all);
            if (ids.length > 300) delete all[ids[0]];
            return chrome.storage.local.set({ [ANSWERS_KEY]: all });
          }).catch(() => {});
        }
        resolve(v);
      };
      const trap = (e) => {
        if (!e.composedPath().includes(host)) return;
        e.stopPropagation();
        if (e.key === 'Escape') { e.preventDefault(); done(null); }
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || e.target.tagName !== 'TEXTAREA')) { e.preventDefault(); done(values()); }
      };
      doc.addEventListener('keydown', trap, true);
      ['keyup', 'keypress'].forEach((t) => host.addEventListener(t, (e) => e.stopPropagation()));
      root.addEventListener('input', preview);
      root.addEventListener('change', preview);
      root.querySelector('.no').addEventListener('click', () => done(null));
      root.querySelector('.go').addEventListener('click', () => done(values()));
      root.querySelector('.back').addEventListener('mousedown', (e) => { if (e.target.classList.contains('back')) done(null); });
      preview();
      setTimeout(() => { const f = ctls[0] || root.querySelector('.go'); f.focus(); if (f.select && f.value) f.select(); }, 0);
    });
  }

  /* -------------------------------------------------------------- keyboard */

  function onKeyDown(e) {
    if (!active || e.isComposing || e.defaultPrevented) return;
    if (!alive()) { window.__snipHawk && window.__snipHawk.stop(); return; }
    const el = editableOf(e.composedPath ? e.composedPath()[0] : e.target) || editableOf(deepActive());
    if (!el) return;
    const mods = e.ctrlKey || e.altKey || e.metaKey;
    const modifierOnly = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key);

    // A snippet's own keyboard shortcut.
    if (!modifierOnly && shortcuts.length && (e.ctrlKey || e.altKey || e.metaKey)) {
      const hit = shortcuts.find((x) => hotkeyMatches(e, x.hk));
      if (hit) { stop(e); hideBubble(); insertSnippet(el, hit.s, 0, 'shortcut'); return; }
    }

    // Ctrl+Enter sends in many apps: check for blanks left in first.
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && insertedBlanks.size) {
      const found = leftoverBlanks(el);
      if (found.length) {
        stop(e);
        warnBlanks(found, () => { el.focus(); showBubble(el, 'tip', '<div class="tip"><span class="logo"></span>Press Ctrl+Enter again to send</div>', 4000); });
        return;
      }
    }

    // Backspace right after an expansion brings the abbreviation back.
    if (lastExp && !modifierOnly) {
      if (e.key === 'Backspace' && !mods && !e.shiftKey && canUndo(el)) { stop(e); undoExpansion(el); return; }
      lastExp = null;
    }

    // Suggestion while typing: Tab takes the first one; Escape hides it.
    if (bubble && bubble.kind === 'hint' && bubble.el === el && !modifierOnly) {
      if (e.key === 'Tab' && !mods && !e.shiftKey) {
        const b = bubble;
        hideBubble();
        stop(e);
        insertSnippet(el, b.items[0], b.word.length, 'hint');
        return;
      }
      if (e.key === 'Escape') { hideBubble(); stop(e); return; }
      if (e.key.length !== 1) hideBubble(); // arrows, Enter, etc.
    } else if (bubble && bubble.kind === 'tip' && !modifierOnly && e.key.length !== 1) {
      hideBubble();
    }

    // Placeholders: Tab jumps to the next one.
    if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && session && session.el === el) {
      if (selectNextPlaceholder(el)) { stop(e); return; }
      session = null;
    }
    if (e.key === 'Escape') session = null;

    if (hotkeyMatches(e)) {
      const ctx = caretContext(el);
      if (ctx && ctx.collapsed) {
        const hit = core.matchAbbreviation(ctx.before, lookup);
        if (hit) {
          stop(e);
          hideBubble();
          insertSnippet(el, hit.snippet, hit.length, 'hotkey');
          return;
        }
      }
    }

    if (settings.pickerHotkey && hotkeyMatches(e, settings.pickerHotkey)) {
      stop(e);
      openPicker(el);
      return;
    }

    const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
    if (!plain) return;
    let ctx = caretContext(el);
    if (!ctx) return;

    const delimiter = ctx.collapsed && (e.key === ' ' || e.key === 'Enter' || e.key === 'Tab' || /^[.,!?;:)]$/.test(e.key));

    // Auto-expand snippets: they go in when you finish typing them, no hotkey needed.
    if (delimiter && !inCodeEditor(el)) {
      const hit = core.matchAbbreviation(ctx.before, lookupAuto);
      if (hit) {
        stop(e);
        hideBubble();
        const key = e.key;
        insertSnippet(el, hit.snippet, hit.length, 'hotkey').then(() => {
          if (key === ' ' || /^[.,!?;:)]$/.test(key)) insertText(el, key);
          else if (key === 'Enter' && el.tagName === 'TEXTAREA') insertText(el, '\n');
          else if (key === 'Enter' && el.isContentEditable) el.ownerDocument.execCommand('insertParagraph');
        });
        return;
      }
    }

    // Emoji: :thumbsup: becomes 👍 when you type the closing colon.
    if (settings.emoji !== false && e.key === ':' && ctx.collapsed && !inCodeEditor(el)) {
      const m = ctx.before.match(/(^|[\s(\[])(:([a-z0-9_+-]{1,30}))$/i);
      const hit = m && SH.extras.EMOJI.find(([k]) => k === m[3].toLowerCase());
      if (hit) {
        stop(e);
        selectAround(el, m[2].length);
        insertText(el, hit[1]);
        return;
      }
    }

    if ((e.key === ' ' || e.key === 'Enter' || /^[.,!?;:)]$/.test(e.key)) && ctx.collapsed && !inCodeEditor(el) && !(el.tagName === 'INPUT' && /^(url|email)$/i.test(el.type))) {
      const word = (ctx.before.match(/(\S+)$/) || [])[1] || '';
      // Ticket numbers become links to the ServiceNow record (in emails and other rich editors).
      if (settings.ticketLinks !== false && settings.snBase && !isField(el) && core.TICKET_RE.test(word)) {
        const url = core.ticketUrl(word, settings.snBase);
        if (url) {
          stop(e);
          selectAround(el, word.length);
          const after = e.key === ' ' ? '&nbsp;' : e.key === 'Enter' ? '<br>' : escHtml(e.key);
          selfInput++;
          try { el.ownerDocument.execCommand('insertHTML', false, `<a href="${escHtml(url)}">${escHtml(word.toUpperCase())}</a>${after}`); } finally { selfInput--; }
          return;
        }
      }
      // Symbols: -> becomes →, (c) becomes ©, 72deg becomes 72°.
      if (settings.symbols !== false && e.key !== 'Enter') {
        const sym = SH.extras.SYMBOLS.find(([k]) => word === k);
        const deg = word.match(/^(-?\d+(?:\.\d+)?)deg$/i);
        if (sym || deg) {
          selectAround(el, sym ? sym[0].length : word.length);
          insertText(el, sym ? sym[1] : deg[1] + '°');
          ctx = caretContext(el) || ctx;
        }
      }
    }

    // Typo fixer: when a word ends, fix it if it's a known typo (the key you pressed still types).
    if (settings.autocorrect && ctx.collapsed && (e.key === ' ' || /^[.,!?;:)]$/.test(e.key)) && !inCodeEditor(el)) {
      const m = ctx.before.match(/(^|[^\p{L}\p{N}'@./\\_#:-])([\p{L}']{2,})$/u);
      if (m && !lookup(m[2])) {
        const fix = core.fixTypo(m[2], settings.typos, settings.builtInTypos !== false);
        if (fix) {
          selectAround(el, m[2].length);
          insertText(el, fix);
          report('typo');
          ctx = caretContext(el) || ctx;
        }
      }
    }

    if (settings.math && (e.key === '=' || e.key === ']') && ctx.collapsed) {
      if (tryMath(el, ctx, e.key)) { stop(e); return; }
    }

    if (settings.tabSpaces && e.key === 'Tab' && !e.shiftKey && !inCodeEditor(el) && el.tagName !== 'INPUT') {
      stop(e);
      insertText(el, ' '.repeat(Math.max(1, Math.min(8, settings.tabSize | 0 || 4))));
      return;
    }

    if (settings.autoPairs && !inCodeEditor(el)) handlePairs(e, el, ctx);
  }

  function handlePairs(e, el, ctx) {
    const pairs = settings.pairs || [];
    if (e.key === 'Backspace' && ctx.collapsed) {
      const prev = ctx.before.slice(-1);
      const next = ctx.after.charAt(0);
      if (prev && pairs.some(([o, c]) => o === prev && c === next)) {
        stop(e);
        selectAround(el, 1, 1);
        insertText(el, '');
      }
      return;
    }
    if (e.key.length !== 1) return;
    const key = e.key;
    // Typing a closing character right before the same one just steps over it.
    const closer = pairs.find(([, c]) => c === key);
    if (ctx.collapsed && closer && ctx.after.charAt(0) === key &&
        (closer[0] !== closer[1] || /\S/.test(ctx.before.slice(-1)))) {
      stop(e);
      moveCaret(el, 1);
      return;
    }
    const pair = pairs.find(([o]) => o === key);
    if (!pair) return;
    const [open, close] = pair;
    const prev = ctx.before.slice(-1);
    // Don't pair apostrophes and quotes that follow a letter or number (don't, 5", it's).
    if (open === close && /[\p{L}\p{N}]/u.test(prev)) return;
    // Don't auto-close when the caret sits right before a word.
    if (ctx.collapsed && /[\p{L}\p{N}]/u.test(ctx.after.charAt(0))) return;
    stop(e);
    if (!ctx.collapsed && ctx.selected) {
      insertText(el, open + ctx.selected + close);
      return;
    }
    insertText(el, open + close);
    moveCaret(el, -close.length);
  }

  function stop(e) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  }

  const onMouseDown = () => { session = null; lastExp = null; if (bubble) hideBubble(); };
  const onScroll = () => { if (bubble) hideBubble(); };
  const onPageHide = () => { const a = editableOf(deepActive()); if (a && settings.suggestions && active) harvest(a); };
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('mousedown', onMouseDown, true);
  window.addEventListener('input', onInput, true);
  window.addEventListener('focusout', onFocusOut, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('copy', onCopy, true);
  window.addEventListener('cut', onCopy, true);
  window.addEventListener('click', onClickCapture, true);
  window.addEventListener('submit', onSubmitCapture, true);
  // ServiceNow: keep a copy of the ticket's fields for its email window (see snapshotRecord).
  window.addEventListener('mousedown', () => snapshotSoon(150), true);
  window.addEventListener('focusout', () => snapshotSoon(400), true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) snapshotSoon(0); });
  setTimeout(() => snapshotSoon(0), 1500);
  window.addEventListener('focusin', trackBox, true);
  // A clone started from another ticket fills the new form (in the frame that has the form).
  if (window !== window.top || !document.querySelector('iframe#gsft_main')) { setTimeout(fillCloneIfAny, 1800); setTimeout(fillCloneIfAny, 4200); }
  setTimeout(() => { fillEmailSubject(); if (!snBarHidden) showSnBar(); }, 1600);
  setTimeout(() => { fillEmailSubject(); if (!snBarHidden) showSnBar(); }, 4500);
  setTimeout(() => snapshotSoon(0), 5000);
  // Marks this page as having SnipHawk, so the page around a frame doesn't add a second copy.
  try { document.documentElement.setAttribute('data-sniphawk', version); } catch (e) { /* ignore */ }
  // Focus moving into a frame blurs this window: that's when editor frames get SnipHawk.
  const onBlur = () => setTimeout(() => { if (alive()) adoptFrames(); }, 0);
  window.addEventListener('blur', onBlur);
  setTimeout(() => { if (alive()) adoptFrames(); }, 1500);

  window.__snipHawk = {
    alive,
    version,
    stop() {
      active = false;
      closePicker();
      hideBubble();
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('input', onInput, true);
      window.removeEventListener('focusout', onFocusOut, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('copy', onCopy, true);
      window.removeEventListener('cut', onCopy, true);
      window.removeEventListener('click', onClickCapture, true);
      window.removeEventListener('submit', onSubmitCapture, true);
      closeTextTools();
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisible);
      walkDeep(document.documentElement, (node) => {
        if (node.tagName !== 'IFRAME' && node.tagName !== 'FRAME') return;
        try {
          node.contentWindow.removeEventListener('keydown', onKeyDown, true);
          node.contentWindow.removeEventListener('mousedown', onMouseDown, true);
          node.contentWindow.removeEventListener('input', onInput, true);
          node.contentWindow.removeEventListener('focusout', onFocusOut, true);
        } catch (e) { /* other origin */ }
      });
    },
  };

  /* =========================================================== ServiceNow 1.8 */

  /** Puts a value in a named field ("Assigned to", "Requested for/Caller" tries each). Returns the control or null. */
  function setNamedField(label, value, opts = {}) {
    for (const part of String(label).split('/').map((x) => x.trim()).filter(Boolean)) {
      const c = innerControl(findControl(part, document.documentElement));
      if (!c) continue;
      const cur = controlValue(c);
      if (opts.onlyEmpty && cur && String(cur).trim() && !/^-+\s*none\s*-+$/i.test(String(cur).trim())) return { kept: true, label: part };
      return setControl(c, value) ? { ok: true, label: part } : { label: part, failed: true };
    }
    return null;
  }

  // Names people use in emails and Teams messages → the ticket fields they mean.
  const FIELD_ALIASES = {
    name: ['Caller', 'Requested for'], caller: ['Caller', 'Requested for'], 'requested for': ['Requested for', 'Caller'], user: ['Caller', 'Requested for'],
    employee: ['Requested for', 'Caller'], requester: ['Caller', 'Requested for'], 'new hire': ['Requested for'],
    phone: ['Phone', 'Business phone', 'Mobile phone', 'Contact number'], 'phone number': ['Phone', 'Business phone', 'Mobile phone'], mobile: ['Mobile phone', 'Phone'],
    email: ['Email', 'E-mail'], 'e-mail': ['Email', 'E-mail'], location: ['Location'], office: ['Location'], site: ['Location'], department: ['Department'],
    issue: ['Short description'], problem: ['Short description'], subject: ['Short description'], summary: ['Short description'], title: ['Short description'],
    details: ['Description'], message: ['Description'], body: ['Description'], notes: ['Description'],
    'requested item': ['Requested item', 'Request item', 'Item'], 'request item': ['Request item', 'Requested item', 'Item'],
    computer: ['Configuration item'], asset: ['Configuration item'], device: ['Configuration item'], ci: ['Configuration item'],
  };
  // Never copied into another ticket: they belong to the ticket they came from.
  const NOT_CLONED = /^(number|state|opened|opened by|created|created by|updated|updated by|resolved|resolved by|closed|closed by|resolution.*|close.*|work notes.*|additional comments.*|comments.*|link to the ticket|latest activity|sla.*|time worked|duration|business duration|made sla|reopen count|watch list|upon (approval|reject).*|approval.*|sys .*|domain|activity|parent|request|request item)$/;

  /** "Label: value" lines (values can run onto more lines), "Label<Tab>value", or a header row plus one row. */
  function parseLabeled(text) {
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    const pairs = [];
    if (lines.length >= 2 && lines[0].includes('\t') && lines[1].includes('\t') && !/:\s/.test(lines[0])) {
      const head = lines[0].split('\t');
      const row = lines[1].split('\t');
      head.forEach((h, i) => { if (h.trim() && (row[i] || '').trim()) pairs.push([h.trim(), row[i].trim()]); });
      return pairs;
    }
    for (const line of lines) {
      const m = line.match(/^\s*([A-Za-z][\w ./()&'-]{0,40}?)\s*(?::|\t)\s*(.*)$/);
      if (m && !/^https?$/i.test(m[1])) pairs.push([m[1].trim(), m[2]]);
      else if (pairs.length) pairs[pairs.length - 1][1] += '\n' + line;
    }
    return pairs.map(([k, v]) => [k, v.replace(/\s+$/, '')]).filter(([, v]) => v.trim());
  }

  /** Fills this ticket's empty fields from pairs. Fields that already have something are kept. */
  function fillFromPairs(pairs, opts = {}) {
    const filled = [], kept = [], missing = [];
    const done = new Set();
    for (const [label, value] of pairs) {
      const key = normLabel(label);
      if (!key || key === 'number' || NOT_CLONED.test(key)) continue;
      const tries = [label, ...(FIELD_ALIASES[key] || [])].filter((x) => !done.has(normLabel(x)));
      let r = null;
      for (const t of tries) { r = setNamedField(t, value.trim(), { onlyEmpty: opts.overwrite !== true }); if (r) break; }
      if (!r) { missing.push(label); continue; }
      done.add(normLabel(r.label));
      if (r.kept) kept.push(r.label); else if (r.ok) filled.push(r.label); else missing.push(label);
    }
    return { filled, kept, missing };
  }
  function reportFill(r, what) {
    if (!r.filled.length && !r.kept.length) { flashNote(`Nothing to fill: no field names from ${what} match this form.`, 4200); return; }
    flashNote(`Filled ${r.filled.length}: ${r.filled.join(', ') || 'none'}` + (r.kept.length ? ` · kept what's already in ${r.kept.join(', ')}` : '') + (r.missing.length ? ` · not on this form: ${r.missing.slice(0, 5).join(', ')}` : ''), 6500);
  }

  /** Bar / picker: fill this ticket from what you copied (Copy fields, an email, a Teams message…). */
  async function fillFromClipboard() {
    const text = await getClipboard();
    const pairs = parseLabeled(text);
    if (!pairs.length) { flashNote('Copy some "Name: value" lines first (Copy fields…, an email or a Teams message).', 4500); return; }
    reportFill(fillFromPairs(pairs), 'what you copied');
  }

  /** Bar: opens a new incident with this ticket's details filled in. */
  async function cloneTicket() {
    const fields = ticketFields().filter((f) => !NOT_CLONED.test(f.key));
    if (!fields.length) { flashNote('No fields found to clone.'); return; }
    const from = ticketNumberHere();
    await chrome.storage.local.set({ sh_clone: { pairs: fields.map((f) => [f.label, f.value]), from, time: Date.now() } });
    const url = `${location.origin}/incident.do?sys_id=-1&sysparm_sh_clone=1`;
    window.open(url, '_blank');
    flashNote('Opening a new incident with ' + fields.length + ' fields from ' + (from || 'this ticket') + '…');
  }
  /** On a new record: fill it from a clone started in the last 2 minutes. */
  async function fillCloneIfAny() {
    if (!looksLikeServiceNow()) return;
    const newForm = /[?&]sys_id=-1\b/.test(location.search) || /\/record\/[a-z0-9_]+\/-1\b/i.test(location.pathname);
    if (!newForm) return;
    let c;
    try { c = (await chrome.storage.local.get('sh_clone')).sh_clone; } catch (e) { return; }
    if (!c || Date.now() - c.time > 120000) return;
    if (!findControl('Short description', document.documentElement)) return; // the form isn't in this frame
    await chrome.storage.local.remove('sh_clone');
    const r = fillFromPairs(c.pairs);
    reportFill(r, c.from || 'the other ticket');
    if (c.from) setTimeout(() => { const w = innerControl(findControl('Work notes', document.documentElement)); if (w && !controlValue(w)) setControl(w, 'Cloned from ' + c.from); }, 300);
  }

  // Ticket tools → Change state: the states for each kind of ticket.
  const TICKET_STATES = {
    inc: ['Open', 'In Progress', 'Awaiting Customer', 'On Hold', 'Resolved', 'Cancelled'],
    task: ['Pending', 'Open', 'Work in Progress', 'Closed Complete', 'Closed Incomplete', 'Closed Skipped'],
  };
  const statesFor = (type) => (type === 'inc' ? TICKET_STATES.inc : TICKET_STATES.task);

  /** Sets the ticket's State. "Awaiting Customer" falls back to On Hold + an awaiting reason when that's how the form has it. */
  function changeState(name) {
    const c = innerControl(findControl('State', document.documentElement)) || innerControl(findControl('Incident state', document.documentElement));
    if (!c) { flashNote('No State field on this page.'); return false; }
    const want = String(name).toLowerCase();
    const has = (n) => c.tagName !== 'SELECT' || [...c.options].some((o) => o.text.trim().toLowerCase() === n.toLowerCase());
    let ok = false;
    let extra = '';
    if (has(name)) ok = setControl(c, name);
    else if (/awaiting/.test(want) && has('On Hold')) {
      ok = setControl(c, 'On Hold');
      const reason = innerControl(findControl('On hold reason', document.documentElement));
      if (ok && reason && reason.tagName === 'SELECT') {
        const opt = [...reason.options].find((o) => /awaiting (customer|caller|user)/i.test(o.text));
        if (opt) { setControl(reason, opt.text.trim()); extra = ` with On hold reason "${opt.text.trim()}"`; }
      }
    } else if (/cancel/.test(want) && has('Canceled')) ok = setControl(c, 'Canceled');
    if (!ok) { flashNote(`This ticket's State has no "${name}" option.`); return false; }
    c.dispatchEvent(new Event('change', { bubbles: true }));
    const after = [];
    if (/^on hold$/.test(want) && !extra) after.push('pick an On hold reason');
    if (/resolved|closed|cancel/.test(want) && settings.thAutoDone !== false) completeTicketTasks(false);
    flashNote(`State set to ${name}${extra}. ` + (after.length ? `Now ${after.join(', ')}, then save` : 'Save') + ' or update the ticket to keep it.', 5000);
    return true;
  }

  /** Bar / picker: Assigned to = you (My info → Name). */
  function assignToMe() {
    const me = String((settings.me || {}).name || '').trim();
    if (!me) { flashNote('Add your name in SnipHawk → Settings → My info first.'); return; }
    const r = setNamedField('Assigned to', me);
    flashNote(r && r.ok ? `Assigned to ${me}. Pick your name from the list if ServiceNow shows one, then save.` : 'No "Assigned to" field on this page.', 4200);
  }

  /** [[%timerstop]] also puts the time in the ticket's Time worked (when the form has one). */
  function fillTimeWorked(ms) {
    if (settings.snTimeWorked === false || !looksLikeServiceNow() || !(ms > 0)) return;
    const c = innerControl(findControl('Time worked', document.documentElement));
    if (!c) return;
    const t = Math.round(ms / 1000);
    const hms = [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60].map((n) => String(n).padStart(2, '0')).join(':');
    // The classic timer field keeps hours, minutes and seconds in three boxes.
    const root = c.getRootNode();
    const id = c.id || '';
    const base = id.replace(/^ni\.|(_hour|_min|_sec)$/g, '');
    const parts = ['_hour', '_min', '_sec'].map((x) => root.getElementById && root.getElementById(base + x)).filter(Boolean);
    if (parts.length === 3) { hms.split(':').forEach((v, i) => setControl(parts[i], String(+v))); return; }
    setControl(c, hms);
  }

  /** Picker commands and shortcuts: press one of the ticket's buttons by its name. */
  /** Settings → ServiceNow → "Never press ServiceNow buttons": SnipHawk only fills in fields there. */
  function noSnButtons() { return settings.snNoButtons === true && looksLikeServiceNow(); }

  function pressButton(names, done) {
    if (noSnButtons()) { flashNote(`SnipHawk doesn't press ServiceNow buttons (Settings → ServiceNow). Click ${names[0]} yourself.`, 4000); return false; }
    for (const n of names) {
      const b = findControl(n, document.documentElement, 'button');
      if (b) { b.click(); if (done) flashNote(done); return true; }
    }
    flashNote(`No ${names[0]} button on this page.`);
    return false;
  }
  function goToBox(label) {
    const c = innerControl(findControl(label, document.documentElement));
    const ed = c && editableOf(c);
    if (!ed) { flashNote(`No ${label} box on this page.`); return; }
    ed.scrollIntoView({ block: 'center' });
    ed.focus();
  }

  /** Bar: a knowledge article draft from a resolved ticket: problem, cause, fix. */
  async function kbDraft() {
    const get = (...names) => { for (const n of names) { const v = findFieldValue(n, document.documentElement); if (v && v.trim() && !/^-+\s*none\s*-+$/i.test(v.trim())) return v.trim(); } return ''; };
    const title = get('Short description');
    const problem = get('Description') || title;
    const cause = get('Cause', 'Root cause', 'Resolution code', 'Close code');
    const fix = get('Resolution notes', 'Close notes') || (await lastComment('work notes')) || '';
    const ci = get('Configuration item', 'Category');
    if (!title && !problem) { flashNote('Open a ticket with a short description first.'); return; }
    const sec = (h, t) => (t ? `${h}\n${t}\n` : '');
    const text = `${title}\n\n` + sec('Applies to', ci) + '\n' + sec('Problem', problem) + '\n' + sec('Cause', cause) + '\n' + sec('Fix', fix || '(how it was fixed)');
    const html = `<h2>${escHtml(title)}</h2>` + [['Applies to', ci], ['Problem', problem], ['Cause', cause], ['Fix', fix || '(how it was fixed)']].filter(([, v]) => v)
      .map(([h, v]) => `<h3>${escHtml(h)}</h3><p>${escHtml(v).replace(/\n/g, '<br>')}</p>`).join('');
    const ok = copyRich(text.replace(/\n{3,}/g, '\n\n').trim(), html);
    flashNote(ok ? 'Copied a knowledge article draft. Paste it into a new article (Knowledge → Create new).' : 'Couldn\'t copy.', 5000);
  }

  /** Copies plain text and formatted HTML together (lists, KB drafts). */
  function copyRich(text, html) {
    const on = (e) => { e.clipboardData.setData('text/plain', text); e.clipboardData.setData('text/html', html); e.preventDefault(); };
    document.addEventListener('copy', on, true);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.removeEventListener('copy', on, true);
    return ok;
  }

  /* ------------------------------ checks on customer-visible comments and emails */

  const INTERNAL_WORDS = /\b(work ?notes?|internal only|internal|do not share|don'?t (tell|share)|between us|confidential|admin password|password is|pw:|vendor ticket|escalat\w* to (tier|level|l)\s?\d|per (my|our) manager|not billable|our fault|my fault)\b/i;
  const HARSH_WORDS = /\b(stupid|dumb|obviously|as i (already )?said|per my last|like i said|calm down|your fault|you should have|ridiculous)\b/i;
  const ACRONYM = /^(INC|RITM|REQ|SCTASK|CHG|PRB|TASK|HTTP|HTTPS|ASAP|FYI|PTO|VPN|URL|USB|HDMI|MFA|SSO|PDF|CSV|XLSX|IT|PC|OK|CEO|CFO|HR|USA|EST|PST|CST|MST|UTC|ID|PIN|IP|DNS|RAM|SSD|HDD|CPU|GPU|LAN|WAN|WIFI|AV|OS|IOS|SMS|IMEI|SIM|MAC|LTE)\d*$/;
  const isCustomerBox = (label) => /additional comments|customer visible|comments \(customer|^comments$|^reply$/.test(label);
  const isEmailBody = (label) => isEmailWindow() && /^(body|message)$/.test(label);
  function commentProblems(text, label) {
    const out = [];
    const t = String(text || '').trim();
    if (!t) return out;
    const custom = settings.typos || [];
    if (settings.snBoxGuard !== false && isCustomerBox(label)) {
      const m = t.match(INTERNAL_WORDS);
      if (m) out.push({ kind: 'box', text: `This box is customer visible, and it says “${m[0]}”. Should it be a work note?` });
    }
    if (settings.snToneCheck === false) return out;
    const typos = [...new Set((t.match(/[A-Za-z']{3,}/g) || []).filter((w) => core.fixTypo(w, custom, true)))];
    if (typos.length) out.push({ kind: 'typo', text: 'Typos: ' + typos.slice(0, 5).map((w) => `${w} → ${core.fixTypo(w, custom, true)}`).join(', '), typos });
    const caps = [...new Set((t.match(/\b[A-Z]{4,}\b/g) || []).filter((w) => !ACRONYM.test(w)))];
    if (caps.length >= 2 || (t.length > 20 && t === t.toUpperCase() && /[A-Z]/.test(t))) out.push({ kind: 'caps', text: 'ALL CAPS reads as shouting' + (caps.length ? ': ' + caps.slice(0, 3).join(', ') : '') });
    if (/!{2,}|\?{3,}/.test(t)) out.push({ kind: 'punct', text: 'Several !!! or ??? in a row can sound upset' });
    const h = t.match(HARSH_WORDS);
    if (h) out.push({ kind: 'harsh', text: `“${h[0]}” can come across as rude` });
    if (t.length > 120) {
      const first = t.split('\n')[0].trim();
      if (!/^(hi|hello|hey|good (morning|afternoon|evening)|dear|greetings|thanks|thank you)\b/i.test(first)) out.push({ kind: 'greet', text: 'No greeting (Hi …,)' });
      const tail = t.slice(-160).toLowerCase();
      const me = String((settings.me || {}).name || '').toLowerCase();
      if (!/(thanks|thank you|regards|best|cheers|sincerely|have a (good|great|nice))/.test(tail) && !(me && tail.includes(me.split(' ')[0]))) out.push({ kind: 'sign', text: 'No sign-off (Thanks, your name)' });
    }
    return out;
  }
  let checkHost = null;
  const checkTimers = new WeakMap();
  function hideCheck() { if (checkHost) { checkHost.remove(); checkHost = null; } }
  function checkSoon(el) {
    if (!looksLikeServiceNow() || (settings.snBoxGuard === false && settings.snToneCheck === false)) return;
    clearTimeout(checkTimers.get(el));
    checkTimers.set(el, setTimeout(() => runCheck(el), 900));
  }
  function runCheck(el) {
    if (!el.isConnected) return;
    let label = '';
    try { label = normLabel(labelFor(el)) || normLabel(el.getAttribute('aria-label')); } catch (e) { label = ''; }
    if (!label) { const host = el.getRootNode().host; if (host) label = normLabel(host.getAttribute('label') || host.getAttribute('aria-label')); }
    if (!isCustomerBox(label) && !isEmailBody(label)) { if (checkHost && checkHost.__el === el) hideCheck(); return; }
    const probs = commentProblems(boxText(el), label);
    hideCheck();
    if (!probs.length) return;
    const doc = el.ownerDocument;
    const c = palette(doc.defaultView);
    const r = el.getBoundingClientRect();
    const host = doc.createElement('sniphawk-check');
    host.__el = el;
    host.style.cssText = `all: initial; position: absolute; z-index: 2147483646; left: ${r.left + doc.defaultView.scrollX}px; top: ${r.bottom + doc.defaultView.scrollY + 3}px;`;
    const root = host.attachShadow({ mode: 'closed' });
    const box = probs.some((p) => p.kind === 'box');
    root.innerHTML = `<style>.c{font:12px/1.4 "Segoe UI",system-ui,sans-serif;background:${c.bg};color:${c.text};border:1px solid ${c.border};border-left:3px solid ${box ? '#dc2626' : c.accent};border-radius:9px;padding:6px 8px 6px 10px;box-shadow:0 6px 18px rgba(0,0,0,.15);max-width:${Math.max(280, Math.min(520, r.width))}px;display:flex;gap:8px;align-items:flex-start}
      ul{margin:0;padding:0 0 0 14px;flex:1}li{margin:1px 0}.b{cursor:pointer;color:${c.accent2};font-weight:600;white-space:nowrap}.x{cursor:pointer;color:${c.text3};padding:0 3px}</style>
      <div class="c"><ul>${probs.map((p) => `<li>${escHtml(p.text)}</li>`).join('')}</ul>${probs.some((p) => p.kind === 'typo') ? '<span class="b" data-a="fix">Fix typos</span>' : ''}<span class="x" title="Hide">×</span></div>`;
    root.addEventListener('mousedown', (e) => e.preventDefault());
    root.addEventListener('click', (e) => {
      if (e.target.closest('.x')) { hideCheck(); return; }
      if (e.target.closest('[data-a="fix"]')) {
        const custom = settings.typos || [];
        const fixed = boxText(el).replace(/[A-Za-z']{3,}/g, (w) => core.fixTypo(w, custom, true) || w);
        if (isField(el)) { el.value = fixed; notifyChanged(el); } else { el.focus(); const sel = getSel(el); const rg = doc.createRange(); rg.selectNodeContents(el); sel.removeAllRanges(); sel.addRange(rg); insertText(el, fixed); }
        runCheck(el);
      }
    });
    (doc.body || doc.documentElement).appendChild(host);
    checkHost = host;
  }

  /* ---------------------------------------- resolve checklist (State → Resolved) */

  function onSnChange(e) {
    if (!active || settings.snResolveCheck === false || !looksLikeServiceNow()) return;
    const el = e.composedPath ? e.composedPath()[0] : e.target;
    if (!el || el.tagName !== 'SELECT') return;
    let label = '';
    try { label = normLabel(labelFor(el)); } catch (err) { label = ''; }
    if (label !== 'state' && label !== 'incident state') return;
    const v = controlValue(el) || '';
    if (!/resolved|closed|complete/i.test(v)) return;
    setTimeout(() => {
      const missing = [];
      const empty = (...names) => names.every((n) => { const x = findFieldValue(n, document.documentElement); return !x || !x.trim() || /^-+\s*none\s*-+$/i.test(x.trim()); });
      const has = (n) => !!findControl(n, document.documentElement);
      if ((has('Resolution code') || has('Close code')) && empty('Resolution code', 'Close code')) missing.push('Resolution code');
      if ((has('Resolution notes') || has('Close notes')) && empty('Resolution notes', 'Close notes')) missing.push('Resolution notes');
      // Required fields that are still empty (ServiceNow marks them with a mandatory sign)
      walkDeep(document.documentElement, (lab) => {
        if (lab.tagName !== 'LABEL' || missing.length > 8) return;
        const mand = lab.querySelector('.mandatory, .required-marker, [class*="mandatory"]');
        if (!mand || !visible(lab) || !visible(mand) || mand.getAttribute('mandatory') === 'false' || /hidden|invisible/.test(mand.className)) return;
        const cs = mand.ownerDocument.defaultView.getComputedStyle(mand);
        if (cs.display === 'none' || cs.visibility === 'hidden') return;
        const name = cleanLabel(lab.textContent);
        if (!name || missing.includes(name) || /^(additional comments|comments|work notes)/i.test(name)) return;
        const val = findFieldValue(name, document.documentElement);
        if (!val || !val.trim() || /^-+\s*none\s*-+$/i.test(val.trim())) missing.push(name);
      });
      const comment = findFieldValue('Additional comments', document.documentElement) || findFieldValue('Comments', document.documentElement);
      const tips = [];
      if (!comment || !comment.trim()) tips.push('nothing for the customer in Additional comments yet');
      if (missing.length || tips.length) flashNote('Before you resolve: ' + [missing.length ? 'fill in ' + missing.join(', ') : '', ...tips].filter(Boolean).join(' · '), 8000);
      else flashNote('Ready to resolve: resolution code and notes are filled in.', 2600);
    }, 250);
  }
  window.addEventListener('change', onSnChange, true);

  /* ------------------------------ 1.9: resolution notes you typed → offer to save them as a snippet */

  const RES_KEY = 'sh_resolution_offer';
  function onResolveClick(e) {
    if (!active || settings.snSaveResolution === false || !looksLikeServiceNow()) return;
    const path = e.composedPath ? e.composedPath() : [e.target];
    const btn = path.find((n) => n && n.nodeType === 1 && (n.tagName === 'BUTTON' || n.getAttribute('role') === 'button' || (n.tagName === 'INPUT' && /^(submit|button)$/i.test(n.type))));
    if (!btn) return;
    const label = (btn.getAttribute('aria-label') || btn.getAttribute('title') || btn.value || btn.textContent || '').trim();
    if (!/^(resolve|resolve incident|close|close task|close complete|close incomplete|update|save)$/i.test(label)) return;
    const notes = (findFieldValue('Resolution notes', document.documentElement) || findFieldValue('Close notes', document.documentElement) || '').trim();
    const state = findFieldValue('State', document.documentElement) || '';
    if (!/^(resolve|close)/i.test(label) && !/resolved|closed|complete/i.test(state)) return;
    const offer = resolutionOffer(notes);
    if (!offer) return;
    const rec = { text: notes, type: ticketTypeHere() || '', number: ticketNumberHere() || '', time: Date.now(), hash: core.hash(notes) };
    chrome.storage.local.set({ [RES_KEY]: rec }).catch(() => {});
    // The page often reloads after Resolve; the offer shows again on the next page if it went away.
    setTimeout(() => showResolutionOffer(rec), 400);
  }

  /** Long enough, typed by hand (not one of your snippets), and not offered before. */
  function resolutionOffer(notes) {
    if (notes.length < 60) return false;
    const plain = (b) => String(b || '').replace(/\[\[[\s\S]*?\]\]/g, ' ').replace(/%[\w -]+%/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    const n = notes.replace(/\s+/g, ' ').toLowerCase();
    for (const x of activeSnippets) {
      const p = plain(x.body);
      for (const part of p.split(/\s{2,}|[.!?]\s/).filter((q) => q.length >= 30)) if (n.includes(part.slice(0, 60))) return false;
    }
    return true;
  }

  let resShown = '';
  async function showResolutionOffer(rec) {
    if (!rec || resShown === rec.hash || window !== window.top) return;
    const seen = (await chrome.storage.local.get('sh_resolution_seen')).sh_resolution_seen || [];
    if (seen.includes(rec.hash)) return;
    resShown = rec.hash;
    const done = async (save) => {
      host.remove();
      await chrome.storage.local.set({ sh_resolution_seen: [...seen, rec.hash].slice(-200) });
      await chrome.storage.local.remove(RES_KEY);
      if (!save) return;
      const tag = { inc: 'incident', ritm: 'ritm', sctask: 'sctask', req: 'request', chg: 'change', prb: 'problem' }[rec.type] || rec.type;
      const words = rec.text.replace(/[^\w\s]/g, ' ').toLowerCase().split(/\s+/).filter((w) => w.length > 3 && !/^(that|this|with|from|have|were|the|and|user|they|their|issue|resolved|ticket)$/.test(w)).slice(0, 2);
      await chrome.storage.local.set({ sh_pending_new: { body: rec.text, name: 'fix' + (words.length ? '-' + words.join('-') : ''), tags: tag ? [tag, 'resolution'] : ['resolution'], time: Date.now() } });
      report('openOptions', { hash: '#new' });
    };
    const c = palette(window);
    const host = document.createElement('sniphawk-note');
    host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; right: 16px; bottom: ' + (document.querySelector('sniphawk-bar') ? 58 : 16) + 'px;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>.n{font:13px/1.4 "Segoe UI",system-ui,sans-serif;background:${c.bg};color:${c.text};border:1px solid ${c.border};border-left:3px solid ${c.accent};border-radius:10px;padding:10px 12px;box-shadow:0 10px 30px rgba(0,0,0,.25);width:340px;}
      .q{color:${c.text2};font-size:12px;margin:4px 0 8px;max-height:54px;overflow:hidden}.r{display:flex;gap:8px;justify-content:flex-end}
      .b{padding:5px 11px;border-radius:8px;cursor:pointer;font-weight:600;font-size:12.5px}.b.p{background:${c.accent};color:#fff}.b.s{color:${c.text2}}.b.s:hover{background:${c.soft}}</style>
      <div class="n"><b>Save these resolution notes as a snippet?</b><div class="q"></div><div class="r"><span class="b s" data-a="no">No thanks</span><span class="b p" data-a="yes">Save as snippet</span></div></div>`;
    root.querySelector('.q').textContent = rec.text.slice(0, 200);
    root.addEventListener('click', (e) => { const b = e.target.closest('.b'); if (b) done(b.dataset.a === 'yes'); });
    (document.body || document.documentElement).appendChild(host);
    setTimeout(() => { if (host.isConnected) host.remove(); }, 20000);
  }
  window.addEventListener('click', onResolveClick, true);
  // Shown again on the page after Resolve (within 10 minutes)
  setTimeout(async () => {
    if (!active || window !== window.top || !looksLikeServiceNow()) return;
    const rec = (await chrome.storage.local.get(RES_KEY).catch(() => ({})))[RES_KEY];
    if (rec && Date.now() - rec.time < 600000) showResolutionOffer(rec);
  }, 2500);

  /* --------------------------------- 1.9: a TaskHawk task from Outlook or Teams on the web */

  function mailContext(selection) {
    const host = location.hostname;
    const teams = /teams\./.test(host);
    let subject = '';
    if (!teams) {
      const el = document.querySelector('[role="main"] [role="heading"][aria-level="2"], [role="main"] h2, .allowTextSelection [role="heading"]');
      subject = el ? el.textContent.trim() : '';
    }
    if (!subject) subject = document.title.replace(/\s*[-|–]\s*(Outlook|Microsoft Teams|Mail|Teams).*$/i, '').replace(/^(Mail|Chat|Inbox)\s*[-|–]\s*/i, '').trim();
    const sel = String(selection || '').replace(/\s+/g, ' ').trim();
    return { teams, subject, title: sel ? sel.slice(0, 120) : (teams ? 'Follow up: ' : 'Reply: ') + (subject || 'this message'), notes: sel ? `${sel}\n\nFrom: ${subject || (teams ? 'a Teams message' : 'an email')}` : '' };
  }

  function mailTaskDialog(selection, link) {
    const cx = mailContext(selection);
    const url = /^https:\/\//.test(link) ? link : location.href;
    const c = palette(window);
    const host = document.createElement('sniphawk-note');
    host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; right: 20px; top: 70px;';
    const root = host.attachShadow({ mode: 'closed' });
    const pad = (n) => String(n).padStart(2, '0');
    const day = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const t0 = new Date();
    const opts = [['', 'No date'], [day(t0), 'Today'], [day(new Date(t0.getTime() + 86400000)), 'Tomorrow'], [day(core.shiftDate(t0, '+2 business days', settings.holidays || [])), 'In 2 business days'], [day(core.shiftDate(t0, 'next monday', settings.holidays || [])), 'Next Monday']];
    let due = opts[2][0];
    root.innerHTML = `<style>.d{font:13px/1.4 "Segoe UI",system-ui,sans-serif;background:${c.bg};color:${c.text};border:1px solid ${c.border};border-radius:12px;padding:14px;box-shadow:0 14px 40px rgba(0,0,0,.3);width:360px}
      h3{margin:0 0 8px;font-size:14px}input{box-sizing:border-box;width:100%;padding:7px 9px;border:1px solid ${c.border};border-radius:8px;background:${c.bg};color:${c.text};font:inherit;outline:none}input:focus{border-color:${c.accent}}
      .ch{display:flex;flex-wrap:wrap;gap:5px;margin:10px 0}.ch span{padding:4px 9px;border-radius:999px;background:${c.soft};color:${c.text2};cursor:pointer;font-size:12px}.ch span.on{background:${c.accent};color:#fff}
      .s{color:${c.text3};font-size:11.5px}.r{display:flex;gap:8px;justify-content:flex-end;margin-top:10px}.b{padding:6px 12px;border-radius:8px;cursor:pointer;font-weight:600}.b.p{background:${c.accent};color:#fff}.b.c{color:${c.text2}}</style>
      <div class="d"><h3>Make a TaskHawk task</h3><input class="t"><div class="ch">${opts.map(([v, l]) => `<span data-v="${v}"${v === due ? ' class="on"' : ''}>${l}</span>`).join('')}</div>
      <div class="s">Links back to this ${cx.teams ? 'chat' : 'email'}, so you can open it from the task.</div><div class="r"><span class="b c" data-a="no">Cancel</span><span class="b p" data-a="add">Add task</span></div></div>`;
    const input = root.querySelector('.t');
    input.value = cx.title;
    const add = async () => {
      const title = input.value.trim();
      if (!title) return;
      host.remove();
      const res = await bg({ type: 'thTask', task: { title, dueDate: due || undefined, url, notes: cx.notes, list: settings.thList || 'SnipHawk' } });
      if (!thProblem(res)) flashNote('Added to TaskHawk: ' + title);
    };
    root.addEventListener('click', (e) => {
      const chip = e.target.closest('.ch span');
      if (chip) { due = chip.dataset.v; root.querySelectorAll('.ch span').forEach((x) => x.classList.toggle('on', x === chip)); return; }
      const b = e.target.closest('.b');
      if (b) { if (b.dataset.a === 'add') add(); else host.remove(); }
    });
    root.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') add(); if (e.key === 'Escape') host.remove(); });
    (document.body || document.documentElement).appendChild(host);
    setTimeout(() => { input.focus(); input.select(); }, 0);
  }

  /* ----------------------------------- recent tickets, private notes, same caller */

  /** Remembers the ticket on screen (Recent tickets in the toolbar button, end of day, same caller). */
  function noteTicketSeen(worked) {
    if (settings.snRecent === false || !looksLikeServiceNow() || isEmailWindow()) return;
    const number = ticketNumberHere();
    if (!number) return;
    const g = (...n) => { for (const x of n) { const v = findFieldValue(x, document.documentElement); if (v && v.trim()) return v.trim(); } return ''; };
    report('snSeen', { t: { number, short: g('Short description').slice(0, 140), who: g('Caller', 'Requested for').slice(0, 80), state: g('State').slice(0, 40), url: topUrl(), worked: !!worked } });
  }
  let workedSent = '';
  window.addEventListener('input', () => {
    if (!active || !looksLikeServiceNow()) return;
    const n = ticketNumberHere();
    if (n && workedSent !== n) { workedSent = n; noteTicketSeen(true); }
  }, true);

  async function ticketNote(number) {
    try { return (((await chrome.storage.local.get('sh_ticket_notes')).sh_ticket_notes || {})[number] || {}).text || ''; } catch (e) { return ''; }
  }
  async function saveTicketNote(number, text) {
    const all = (await chrome.storage.local.get('sh_ticket_notes')).sh_ticket_notes || {};
    const pushed = (all[number] || {}).pushed;
    if (text.trim()) all[number] = { text, time: Date.now(), ...(pushed != null ? { pushed } : {}) }; else delete all[number];
    await chrome.storage.local.set({ sh_ticket_notes: all });
    if (text.trim() || pushed) noteToTaskHawk(number, text.trim(), pushed || '').catch(() => {});
  }
  async function recentTickets() {
    try { return (await chrome.storage.local.get('sh_recent_tickets')).sh_recent_tickets || []; } catch (e) { return []; }
  }

  /** Today's tickets: the ones you worked on (typed in) today, with their state now. */
  async function endOfDayList(copy = true) {
    const day = new Date().toDateString();
    const list = (await recentTickets()).filter((t) => t.workedAt && new Date(t.workedAt).toDateString() === day);
    if (!list.length) { flashNote('No tickets worked on today yet (SnipHawk counts the ones you typed in).'); return ''; }
    const text = `Tickets I worked on today (${core.formatDate(new Date(), 'ddd, MMM D')}):\n` + list.map((t) => `• ${t.number}${t.short ? ' · ' + t.short : ''}${t.state ? ' · ' + t.state : ''}`).join('\n');
    if (copy) { const ok = await copyText(text); flashNote(ok ? `Copied ${list.length} ticket${list.length === 1 ? '' : 's'} you worked on today.` : 'Couldn\'t copy.'); }
    return text;
  }

  /* --------------------------------------------------- SLA countdown on the bar */

  /** "2 Hours 5 Minutes", "1 Day 3 Hours", "02:05:00", "-1 Days" → minutes. */
  function durationMinutes(t) {
    const s = String(t || '').trim();
    if (!s) return null;
    let m = s.match(/^(-)?(\d+):(\d{2})(?::(\d{2}))?$/);
    if (m) return (m[1] ? -1 : 1) * (+m[2] * 60 + +m[3] + (+m[4] || 0) / 60);
    const neg = /^-/.test(s) || /overdue|breach/i.test(s);
    let total = 0, any = false;
    s.replace(/(\d+(?:\.\d+)?)\s*(d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)\b/gi, (x, n, u) => { any = true; const k = u[0].toLowerCase(); total += +n * (k === 'd' ? 1440 : k === 'h' ? 60 : k === 'm' ? 1 : 1 / 60); return x; });
    return any ? (neg ? -total : total) : null;
  }
  /** Minutes until the ticket's SLA is due (negative when breached), from the SLA list or a due-date field. */
  function slaMinutesLeft() {
    let best = null;
    const take = (v) => { if (v != null && !Number.isNaN(v) && (best == null || v < best)) best = v; };
    walkDeep(document.documentElement, (tb) => {
      if (tb.tagName !== 'TABLE' || !visible(tb)) return;
      const heads = [...tb.querySelectorAll('thead th, tr:first-child th')].map((h) => normLabel(h.textContent));
      const left = heads.findIndex((h) => /^(business )?time left$/.test(h));
      const breach = heads.findIndex((h) => /^has breached$/.test(h));
      const stage = heads.findIndex((h) => /^stage$/.test(h));
      if (left < 0 && breach < 0) return;
      tb.querySelectorAll('tbody tr').forEach((tr) => {
        const cells = [...tr.children];
        const st = stage >= 0 ? normLabel((cells[stage] || {}).textContent) : '';
        if (/completed|cancel|achieved|paused/.test(st)) return;
        if (breach >= 0 && /true|yes/i.test((cells[breach] || {}).textContent || '')) take(-1);
        if (left >= 0) take(durationMinutes((cells[left] || {}).textContent));
      });
    });
    if (best == null) {
      for (const n of ['SLA due', 'Resolve by', 'Resolution due', 'Response due', 'Due date']) {
        const v = findFieldValue(n, document.documentElement);
        const d = v && core.parseFieldDate(v);
        if (d && !Number.isNaN(d.getTime())) { take((d.getTime() - Date.now()) / 60000); break; }
      }
    }
    return best;
  }

  /* ------------------------------------------------ copy ticked rows from a list */

  let listHost = null;
  /** Is this table a list of records (not the form's own layout, which classic ServiceNow builds from tables)? */
  function isListTable(tb) {
    if (/\blist/i.test(tb.className) || tb.getAttribute('role') === 'grid') return true;
    const head = tb.querySelector('thead tr') || null;
    if (!head || head.querySelectorAll('th').length < 2) return false;
    if (tb.querySelector('tbody label, tbody textarea, tbody select')) return false; // form fields: a form, not a list
    const rows = [...tb.querySelectorAll('tbody tr')];
    return rows.length > 0 && rows.every((tr) => { const cb = tr.querySelector('input[type="checkbox"]'); return !cb || [...tr.children].indexOf(cb.closest('td, th')) <= 1; });
  }
  function tickedRows() {
    const out = [];
    walkDeep(document.documentElement, (tb) => {
      if (tb.tagName !== 'TABLE' || !visible(tb) || !isListTable(tb)) return;
      const rows = [...tb.querySelectorAll('tbody tr')].filter((tr) => { const cb = tr.querySelector('td:first-child input[type="checkbox"], td:nth-child(2) input[type="checkbox"]'); return (cb && cb.checked) || tr.getAttribute('aria-selected') === 'true'; });
      if (rows.length) out.push({ tb, rows });
    });
    return out;
  }
  /** On a ticket the SnipHawk bar has it (Ticket tools); the floating button is for list pages. */
  const onTicketForm = () => !!snBar || (looksLikeServiceNow() && !!ticketNumberHere() && !!findControl('Short description', document.documentElement));
  function onListTick() {
    if (!active || settings.snListCopy === false || !looksLikeServiceNow() || onTicketForm()) return;
    setTimeout(() => {
      const t = tickedRows()[0];
      if (!t) { if (listHost) { listHost.remove(); listHost = null; } return; }
      const n = t.rows.length;
      if (!listHost) {
        const c = palette(window);
        listHost = document.createElement('sniphawk-listcopy');
        listHost.style.cssText = 'all: initial; position: fixed; z-index: 2147483646; left: 50%; bottom: 18px; transform: translateX(-50%);';
        const root = listHost.attachShadow({ mode: 'closed' });
        root.innerHTML = `<style>.b{font:600 13px "Segoe UI",system-ui,sans-serif;background:${c.accent};color:#fff;border-radius:999px;padding:8px 16px;cursor:pointer;box-shadow:0 8px 22px rgba(0,0,0,.25)}</style><div class="b"></div>`;
        listHost.__label = root.querySelector('.b');
        listHost.__label.addEventListener('mousedown', (e) => e.preventDefault());
        listHost.__label.addEventListener('click', copyTickedRows);
        (document.body || document.documentElement).appendChild(listHost);
      }
      listHost.__label.textContent = `SnipHawk: copy ${n} row${n === 1 ? '' : 's'} as a table`;
    }, 50);
  }
  function copyTickedRows() {
    const t = tickedRows()[0];
    if (!t) { flashNote('Tick some rows in a list first (like a related list at the bottom of the ticket).', 4500); return; }
    const headCells = [...(t.tb.querySelector('thead tr') || t.tb.querySelector('tr')).children];
    const cleanCell = (x) => (x ? (x.innerText || x.textContent || '').replace(/\s+/g, ' ').trim() : '');
    const keep = headCells.map((h, i) => ({ i, name: cleanCell(h) })).filter((h) => h.name && !h.name.match(/^(select|actions?)$/i));
    const rows = t.rows.map((tr) => keep.map((h) => cleanCell(tr.children[h.i])));
    const text = [keep.map((h) => h.name), ...rows].map((r) => r.join('\t')).join('\n');
    const html = `<table border="1" cellpadding="4" cellspacing="0" style="border-collapse:collapse;font-family:Segoe UI,Arial,sans-serif;font-size:10pt"><tr>${keep.map((h) => `<th style="background:#f3f4f6;text-align:left">${escHtml(h.name)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((v) => `<td>${escHtml(v)}</td>`).join('')}</tr>`).join('')}</table>`;
    const ok = copyRich(text, html);
    flashNote(ok ? `Copied ${rows.length} row${rows.length === 1 ? '' : 's'}: paste into an email, Teams or Excel.` : 'Couldn\'t copy.');
  }
  window.addEventListener('change', (e) => { const el = e.composedPath ? e.composedPath()[0] : e.target; if (el && el.type === 'checkbox') onListTick(); }, true);
  window.addEventListener('click', (e) => { const el = e.composedPath ? e.composedPath()[0] : e.target; if (el && el.closest && el.closest('tr[aria-selected], [role="row"], input[type="checkbox"]')) onListTick(); }, true);

  /* ================================================================ Claude */

  // On claude.ai: a "Save to SnipHawk" button under each of Claude's answers, a button for highlighted
  // text, and the question you started from SnipHawk ("Ask Claude…") typed in for you (you press send).
  const onClaude = /(^|\.)claude\.ai$/i.test(location.hostname);
  const CLAUDE_ANSWER = '.font-claude-response, .font-claude-message, [data-testid="assistant-message"]';

  /** Sends an answer (or part of one) to the snippet editor. */
  function saveToSnipHawk(html, text, template) {
    const clean = rich.sanitize(html || '');
    const formatted = /<(b|strong|i|em|u|ul|ol|li|h[1-6]|pre|code|table|a)\b/i.test(clean);
    report('claudeSave', { body: String(text || '').replace(/\n{3,}/g, '\n\n').trim(), html: formatted ? clean : '', template: !!template });
  }

  function claudeButtons() {
    if (!active || settings.claudeButtons === false) return;
    document.querySelectorAll(CLAUDE_ANSWER).forEach((ans) => {
      if (ans.parentElement && ans.parentElement.closest(CLAUDE_ANSWER)) return; // the outer one only
      const streaming = ans.closest('[data-is-streaming="true"]');
      const next = ans.nextElementSibling;
      if (next && next.tagName === 'SNIPHAWK-SAVE') { if (streaming) next.remove(); return; }
      if (streaming || !(ans.innerText || '').trim()) return;
      const c = palette(window);
      const host = document.createElement('sniphawk-save');
      host.style.cssText = 'all: initial; display: block; margin: 6px 0 2px;';
      const root = host.attachShadow({ mode: 'closed' });
      root.innerHTML = `<style>.r{display:flex;gap:6px;font:12px/1.3 "Segoe UI",system-ui,sans-serif}
        .b{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;border:1px solid ${c.border};background:${c.bg};color:${c.text2};cursor:pointer}
        .b:hover{border-color:${c.accent};color:${c.text}}.d{width:8px;height:8px;border-radius:3px;background:${c.accent}}</style>
        <div class="r"><span class="b" data-a="save" title="Make this answer a SnipHawk snippet"><span class="d"></span>Save to SnipHawk</span><span class="b" data-a="tpl" title="Save it, and swap names, ticket numbers and dates for fill-ins so it works on any ticket">Save as a template</span></div>`;
      root.addEventListener('click', (e) => {
        const b = e.target.closest('.b');
        if (!b) return;
        saveToSnipHawk(ans.innerHTML, ans.innerText, b.dataset.a === 'tpl');
        b.textContent = 'Opening SnipHawk…';
      });
      ans.after(host);
    });
  }

  // Highlight part of an answer: a small "Save as snippet" button next to it.
  let selHost = null;
  function claudeSelection() {
    if (selHost) { selHost.remove(); selHost = null; }
    if (!active || settings.claudeButtons === false) return;
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const node = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
    if (!node || !node.closest || !node.closest(CLAUDE_ANSWER)) return;
    const text = sel.toString();
    if (text.trim().length < 3) return;
    const box = document.createElement('div');
    box.appendChild(range.cloneContents());
    const r = range.getBoundingClientRect();
    const c = palette(window);
    selHost = document.createElement('sniphawk-selsave');
    selHost.style.cssText = `all: initial; position: fixed; z-index: 2147483646; left: ${Math.max(4, Math.min(r.left, innerWidth - 170))}px; top: ${Math.max(4, r.top - 34)}px;`;
    const root = selHost.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>.b{display:inline-flex;align-items:center;gap:6px;font:600 12px "Segoe UI",system-ui,sans-serif;padding:5px 11px;border-radius:999px;background:${c.accent};color:#fff;cursor:pointer;box-shadow:0 6px 16px rgba(0,0,0,.2)}</style><span class="b">Save as snippet</span>`;
    root.addEventListener('mousedown', (e) => e.preventDefault());
    root.addEventListener('click', () => { saveToSnipHawk(box.innerHTML, text, false); if (selHost) { selHost.remove(); selHost = null; } });
    document.body.appendChild(selHost);
  }

  /** A question started from SnipHawk: typed into Claude's message box, not sent. */
  async function claudeFillAsk() {
    let ask;
    try { ask = (await chrome.storage.local.get('sh_claude_ask')).sh_claude_ask; } catch (e) { return; }
    if (!ask || Date.now() - ask.time > 120000) return;
    for (let i = 0; i < 40; i++) {
      const box = document.querySelector('div.ProseMirror[contenteditable="true"], [contenteditable="true"][data-placeholder], fieldset [contenteditable="true"], textarea');
      if (box) {
        await chrome.storage.local.remove('sh_claude_ask');
        box.focus();
        insertText(box, ask.text);
        if (isField(box)) notifyChanged(box);
        flashNote('SnipHawk typed your question. Check it, then press Enter to send.', 4500);
        return;
      }
      await sleep(250);
    }
  }

  if (onClaude) {
    let t = null;
    new MutationObserver(() => { clearTimeout(t); t = setTimeout(claudeButtons, 600); }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-is-streaming'] });
    setTimeout(claudeButtons, 1500);
    document.addEventListener('mouseup', () => setTimeout(claudeSelection, 10), true);
    document.addEventListener('mousedown', (e) => { if (selHost && !e.composedPath().includes(selHost)) { selHost.remove(); selHost = null; } }, true);
    setTimeout(claudeFillAsk, 800);
  }

  /** "Ask Claude…": write a question (with the ticket's details if you like), then claude.ai opens with it typed in. */
  async function askClaude(el) {
    closePicker();
    const doc = document;
    const c = palette(window);
    const sn = looksLikeServiceNow() && ticketNumberHere();
    let details = '';
    if (sn) {
      const get = (n) => { const v = findFieldValue(n, doc.documentElement); return v && v.trim() && !/^-+\s*none\s*-+$/i.test(v.trim()) ? v.trim() : ''; };
      details = [['Ticket', ticketNumberHere()], ['Short description', get('Short description')], ['Description', get('Description')], ['Category', get('Category')], ['Configuration item', get('Configuration item')]]
        .filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n');
      const last = await lastComment('any');
      if (last) details += `\nLatest activity: ${last.slice(0, 1500)}`;
    }
    const host = doc.createElement('sniphawk-ask');
    host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; inset: 0;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>.back{position:fixed;inset:0;background:rgba(5,8,14,.45);display:grid;place-items:start center;padding-top:10vh;font:14px/1.45 "Segoe UI",system-ui,sans-serif;color:${c.text}}
      .dlg{width:min(560px,calc(100vw - 32px));background:${c.bg};border:1px solid ${c.border};border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,.45);padding:16px 18px}
      h3{margin:0 0 8px;font-size:15px}textarea{width:100%;box-sizing:border-box;min-height:110px;padding:9px 10px;border-radius:8px;border:1px solid ${c.border};background:${c.bg2};color:${c.text};font:inherit;resize:vertical}
      textarea:focus{outline:none;border-color:${c.accent}}.det{margin-top:8px;font-size:12.5px;color:${c.text2}}.det pre{white-space:pre-wrap;max-height:120px;overflow:auto;background:${c.bg2};border-radius:8px;padding:8px;margin:6px 0 0;font:12px/1.4 inherit}
      .acts{display:flex;gap:8px;justify-content:flex-end;margin-top:12px;align-items:center}.hint{margin-right:auto;font-size:11.5px;color:${c.text3}}
      button{height:34px;padding:0 16px;border-radius:8px;border:1px solid ${c.border};background:${c.bg2};color:${c.text};font:inherit;font-weight:600;cursor:pointer}button.go{background:${c.accent};border-color:${c.accent};color:#1a1204}</style>
      <div class="back"><div class="dlg"><h3>Ask Claude</h3><textarea placeholder="Your question, like: Write a friendly reply explaining how to reset their VPN password"></textarea>
      ${details ? `<label class="det"><input type="checkbox" checked> Include this ticket's details<pre>${escHtml(details)}</pre></label>` : ''}
      <div class="acts"><span class="hint">Opens claude.ai with this typed in. You press send.</span><button class="no">Cancel</button><button class="go">Open Claude</button></div></div></div>`;
    (doc.body || doc.documentElement).appendChild(host);
    const ta = root.querySelector('textarea');
    const close = () => host.remove();
    root.querySelector('.no').addEventListener('click', close);
    root.querySelector('.back').addEventListener('mousedown', (e) => { if (e.target.classList.contains('back')) close(); });
    root.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') close(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) root.querySelector('.go').click(); });
    ['keyup', 'keypress', 'input'].forEach((t) => root.addEventListener(t, (e) => e.stopPropagation()));
    root.querySelector('.go').addEventListener('click', () => {
      const q = ta.value.trim();
      if (!q) { ta.focus(); return; }
      const inc = root.querySelector('.det input');
      const text = inc && inc.checked ? `${q}\n\n${details}` : q;
      report('claudeAsk', { text });
      close();
    });
    setTimeout(() => ta.focus(), 0);
  }

  /* ------------------------------------------------ draft rescue (lost typing) */

  // Anything long you type in a box is kept on this computer for 24 hours, so a timed-out ServiceNow
  // session or a closed tab doesn't lose it. Get it back from the picker (type !) or right-click.
  const DRAFT_KEY = 'sh_drafts';
  const draftTimers = new WeakMap();
  const boxText = (el) => (isField(el) ? el.value : (el.innerText || '')).replace(/\u00a0/g, ' ');
  function boxKey(el) {
    let path = '';
    try { const u = new URL(topUrl()); path = u.hostname + u.pathname + (u.searchParams.get('sys_id') ? '?' + u.searchParams.get('sys_id') : ''); } catch (e) { path = location.hostname; }
    const name = el.id || el.getAttribute('name') || normLabel(labelFor(el)) || el.getAttribute('aria-label') || (isField(el) ? el.tagName : 'editor');
    return path + '|' + name;
  }
  function draftSoon(el) {
    if (!active || el.type === 'password' || inCodeEditor(el)) return;
    clearTimeout(draftTimers.get(el));
    draftTimers.set(el, setTimeout(() => saveDraft(el), 1500));
  }
  async function saveDraft(el) {
    if (!alive() || !el.isConnected) return;
    const text = boxText(el).trim();
    if (text.length < 40 || text.length > 50000) return;
    const key = boxKey(el);
    let label = '';
    try { label = cleanLabel(labelFor(el)).slice(0, 60); } catch (e) { label = ''; }
    const site = (() => { try { return new URL(topUrl()).hostname; } catch (e) { return location.hostname; } })();
    const number = looksLikeServiceNow() ? ticketNumberHere() : '';
    try {
      const all = ((await chrome.storage.local.get(DRAFT_KEY))[DRAFT_KEY] || []).filter((d) => Date.now() - d.time < 864e5 && d.key !== key);
      all.unshift({ key, text, time: Date.now(), site, label, number, title: (() => { try { return window.top.document.title; } catch (e) { return document.title; } })().slice(0, 80) });
      await chrome.storage.local.set({ [DRAFT_KEY]: all.slice(0, 30) });
    } catch (e) { /* storage gone */ }
  }
  async function loadDrafts() {
    try { return ((await chrome.storage.local.get(DRAFT_KEY))[DRAFT_KEY] || []).filter((d) => Date.now() - d.time < 864e5); } catch (e) { return []; }
  }

  /* --------------------------------------- suggested snippet for a reply box */

  const STOP = new Set('about above after again against also another because been before being below between both cannot could does doing down during each from further have having here hers herself himself into itself just more most myself once only other ought ours over same should some such than that their theirs them themselves then there these they this those through under until very were what when where which while whom with would your yours yourself thanks thank please hello regards best sent from date subject reply forward wrote dear kind will shall like know need want make sure going good great time today'.split(' '));
  const wordsOf = (t) => (String(t).toLowerCase().match(/[a-z][a-z0-9'-]{3,}/g) || []).filter((w) => !STOP.has(w));
  /** The snippets that fit the page best: words they share with what you're replying to. */
  function suggestFor(el) {
    let pageText = '';
    try { pageText = (window.top.document.title || '') + ' ' + (topDocument().body.innerText || '').slice(0, 8000); } catch (e) { pageText = document.title + ' ' + (document.body.innerText || '').slice(0, 8000); }
    const page = new Map();
    for (const w of wordsOf(pageText)) page.set(w, (page.get(w) || 0) + 1);
    if (page.size < 5) return [];
    const docs = activeSnippets.filter((x) => !x.private && x.body.length > 20).map((x) => ({ s: x, words: new Set(wordsOf(x.name + ' ' + (x.tags || []).join(' ') + ' ' + (x.note || '') + ' ' + core.humanize(x.body, lookup).slice(0, 600))) }));
    const df = new Map();
    docs.forEach((d) => d.words.forEach((w) => df.set(w, (df.get(w) || 0) + 1)));
    const N = docs.length || 1;
    return docs.map((d) => {
      let score = 0;
      const hit = [];
      d.words.forEach((w) => { if (page.has(w)) { score += Math.log(1 + N / df.get(w)) * Math.min(3, page.get(w)); hit.push(w); } });
      return { s: d.s, score, hit };
    }).filter((x) => x.score >= 4 && x.hit.length >= 2).sort((a, b) => b.score - a.score).slice(0, 3);
  }
  let suggestHost = null;
  const suggested = new WeakSet();
  function hideSuggest() { if (suggestHost) { suggestHost.remove(); suggestHost = null; } }
  function maybeSuggest(e) {
    if (!active || settings.suggestSnippet === false || settings.privacyMode) return;
    const el = editableOf(e.composedPath ? e.composedPath()[0] : e.target);
    if (!el || suggested.has(el) || (snBar && snBar.contains(el))) return;
    if (isField(el) && el.tagName === 'INPUT') return; // reply boxes: text areas and editors
    if (boxText(el).trim().length > 2) return;
    suggested.add(el);
    setTimeout(() => {
      if (deepActive() !== el && !el.contains(deepActive())) return;
      const best = suggestFor(el);
      if (!best.length) return;
      hideSuggest();
      const doc = el.ownerDocument;
      const c = palette(doc.defaultView);
      const r = el.getBoundingClientRect();
      const host = doc.createElement('sniphawk-suggest');
      host.style.cssText = `all: initial; position: fixed; z-index: 2147483646; left: ${Math.max(4, Math.min(r.right - 300, doc.defaultView.innerWidth - 310))}px; top: ${Math.min(r.bottom + 4, doc.defaultView.innerHeight - 40)}px;`;
      const root = host.attachShadow({ mode: 'closed' });
      root.innerHTML = `<style>.s{display:flex;gap:6px;align-items:center;font:12px/1.3 "Segoe UI",system-ui,sans-serif;background:${c.bg};color:${c.text2};border:1px solid ${c.border};border-radius:999px;padding:4px 6px 4px 10px;box-shadow:0 6px 18px rgba(0,0,0,.18);max-width:300px}
        .d{width:8px;height:8px;border-radius:3px;background:${c.accent};flex:none}.b{font:600 12px ui-monospace,Consolas,monospace;color:${c.accent2};cursor:pointer;padding:2px 6px;border-radius:999px}.b:hover{background:${c.soft}}.x{cursor:pointer;color:${c.text3};padding:0 4px}</style>
        <div class="s"><span class="d"></span>Try ${best.map((b, i) => `<span class="b" data-i="${i}" title="${escHtml(core.humanize(b.s.body, lookup).slice(0, 120))}">${escHtml(b.s.name)}</span>`).join('')}<span class="x" title="Not now">×</span></div>`;
      root.addEventListener('mousedown', (ev) => ev.preventDefault());
      root.addEventListener('click', (ev) => {
        const b = ev.target.closest('.b');
        if (b) { const sn = best[+b.dataset.i].s; hideSuggest(); el.focus(); insertSnippet(el, sn, 0, 'menu'); return; }
        if (ev.target.closest('.x')) hideSuggest();
      });
      (doc.body || doc.documentElement).appendChild(host);
      suggestHost = host;
      const off = () => { hideSuggest(); el.removeEventListener('input', off); el.removeEventListener('blur', blurOff); };
      const blurOff = () => setTimeout(() => { if (deepActive() !== el) off(); }, 200);
      el.addEventListener('input', off);
      el.addEventListener('blur', blurOff);
      setTimeout(off, 20000);
    }, 350);
  }
  window.addEventListener('focusin', maybeSuggest, true);

  /** Paste what you copied without its formatting (picker, right-click, keyboard shortcut). */
  async function pastePlain(el) {
    el = el || editableOf(deepActive());
    if (!el) { flashNote('Click in a text box first.'); return false; }
    const text = await getClipboard();
    if (!text) { flashNote('Nothing on the clipboard.'); return false; }
    el.focus();
    insertText(el, text.replace(/\r\n/g, '\n'));
    if (isField(el)) notifyChanged(el);
    return true;
  }

  /* ------------------------------------------------- messages (menu, popup) */

  try {
    chrome.runtime.onMessage.addListener((msg, sender, reply) => {
      if (msg && msg.type === 'insertSnippet') {
        let el = editableOf(deepActive());
        if (!el) {
          // Focus may be inside an editor frame this page looks after.
          let a = deepActive();
          try {
            while (a && (a.tagName === 'IFRAME' || a.tagName === 'FRAME') && a.contentDocument) {
              a = a.contentDocument.activeElement;
              while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
            }
          } catch (e) { a = null; }
          el = editableOf(a);
        }
        const snip = snippets.find((s) => s.id === msg.id);
        if (!el || !snip) { reply({ ok: false }); return; }
        insertSnippet(el, snip, 0, 'menu').then(() => reply({ ok: true }), () => reply({ ok: false }));
        return true;
      }
      if (msg && msg.type === 'mailTask') {
        if (window === window.top) mailTaskDialog(msg.selection || '', msg.link || '');
        reply({ ok: true });
        return;
      }
      if (msg && msg.type === 'ticketTask') {
        ticketToTask().then((ok) => reply({ ok }), () => reply({ ok: false }));
        return true;
      }
      if (msg && msg.type === 'snCmd') {
        if (!looksLikeServiceNow()) { reply({ ok: false }); return; }
        const m = { save: () => pressButton(['Save']), update: () => pressButton(['Update']), resolve: () => pressButton(['Resolve', 'Resolve Incident', 'Close Task', 'Close']), worknote: () => goToBox('Work notes'), assign: () => assignToMe(), fill: () => fillFromClipboard() }[msg.what];
        if (m && (findControl('Short description', document.documentElement) || window === window.top)) m();
        reply({ ok: !!m });
        return;
      }
      if (msg && msg.type === 'insertText' && typeof msg.text === 'string') {
        const el = editableOf(deepActive());
        if (!el) { reply({ ok: false }); return; }
        el.focus();
        insertText(el, msg.text);
        if (isField(el)) notifyChanged(el);
        reply({ ok: true });
        return;
      }
      if (msg && msg.type === 'askClaude') {
        if (window !== window.top) { reply({ ok: false }); return; }
        askClaude(editableOf(deepActive()) || document.documentElement);
        reply({ ok: true });
        return;
      }
      if (msg && msg.type === 'pastePlain') {
        const el = editableOf(deepActive());
        if (!el && window !== window.top) { reply({ ok: false }); return; }
        pastePlain(el).then((ok) => reply({ ok }), () => reply({ ok: false }));
        return true;
      }
      if (msg && msg.type === 'drafts') {
        const el = editableOf(deepActive());
        if (!el) { if (window === window.top) flashNote('Click in the box you want the text in first.'); reply({ ok: false }); return; }
        openPicker(el, '!');
        reply({ ok: true });
        return;
      }
      if (msg && msg.type === 'copyFields') {
        reply({ ok: openCopyFields() });
        return;
      }
      if (msg && msg.type === 'copyTicket') {
        copyTicketSummary().then((ok) => reply({ ok }), () => reply({ ok: false }));
        return true;
      }
      if (msg && msg.type === 'note' && msg.text) { if (window === window.top) flashNote(msg.text); return; }
      if (msg && msg.type === 'textTools') {
        if (window === window.top || document.hasFocus()) openTextTools();
        reply({ ok: true });
        return;
      }
      if (msg && msg.type === 'captureForm') {
        const body = captureForm();
        if (body) {
          report('formCaptured', { body, title: '' });
          const a = editableOf(deepActive());
          if (a) showBubble(a, 'tip', '<div class="tip"><span class="logo"></span>Saved the form. Finish the new snippet in the tab that opened.</div>', 5000);
        } else {
          const a = editableOf(deepActive());
          if (a) showBubble(a, 'tip', '<div class="tip"><span class="logo"></span>Nothing filled in on this form yet</div>', 4000);
        }
        reply({ ok: !!body });
        return;
      }
      if (msg && msg.type === 'hasEditable') {
        reply({ ok: !!editableOf(deepActive()) });
      }
    });
  } catch (e) { /* context gone */ }
})();
