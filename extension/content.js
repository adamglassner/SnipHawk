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
  let active = false;
  let session = null; // placeholder session: { el, names, from }

  async function refresh() {
    try {
      const data = await store.load();
      settings = data.settings;
      snippets = data.snippets;
      lookup = core.makeLookup(snippets, settings.caseSensitive);
      active = settings.enabled && !core.isBlocked(settings.blocklist, topUrl());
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

  /** Replaces the selection with text, keeping the browser's undo history where possible. */
  function insertText(el, text) {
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

  function expandCtx(el) {
    return {
      getSnippet: (name) => lookup(name),
      getClipboard,
      getField: (label) => findFieldValue(label, el),
      url: topUrl(),
      title: (() => { try { return window.top.document.title; } catch (e) { return document.title; } })(),
    };
  }

  /** Inserts a snippet at the caret (after removing `replaceLength` characters before it). */
  async function insertSnippet(el, snippet, replaceLength = 0) {
    const formatted = !!snippet.html && !isField(el);
    if (formatted) return insertFormatted(el, snippet, replaceLength);

    const { text, caret } = await core.expandBody(snippet.body, expandCtx(el));
    el.focus();
    if (replaceLength) selectAround(el, replaceLength);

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
  }

  /** Formatted snippets keep their fonts, colors and layout in rich editors (Gmail, Outlook, etc.). */
  async function insertFormatted(el, snippet, replaceLength) {
    const ctx = { ...expandCtx(el), html: true };
    const out = await core.expandBody(snippet.html, ctx);
    const html = rich.sanitize(out.text);
    el.focus();
    if (replaceLength) selectAround(el, replaceLength);
    const doc = el.ownerDocument;
    let ok = false;
    try { ok = doc.execCommand('insertHTML', false, html); } catch (e) { ok = false; }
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

    const names = core.placeholderNames(rich.htmlToText(html));
    const hasCaret = html.includes(core.CARET_MARK);
    if (names.length) {
      if (hasCaret) removeMarker(el, false);
      session = { el, names, from: 0 };
      selectNextPlaceholder(el);
    } else {
      session = null;
      if (hasCaret) removeMarker(el, true);
    }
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
      try { ok = doc.execCommand('delete'); } catch (e) { ok = false; }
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
    const code = key === 'Space' ? e.code === 'Space' || e.key === ' ' : e.key === key;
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
    const v = core.evaluateMath(expr);
    if (v === null) return false;
    selectAround(el, back, fwd);
    insertText(el, core.formatNumber(v));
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
    });
  }

  /* -------------------------------------------------------------- picker */

  let picker = null;

  /** Ctrl+Shift+Space: a searchable list of snippets right where you're typing. */
  function openPicker(el) {
    closePicker();
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    // Remember where to put the snippet.
    let saved;
    if (isField(el)) saved = { start: el.selectionStart, end: el.selectionEnd };
    else { const sel = getSel(el); saved = sel.rangeCount ? { range: sel.getRangeAt(0).cloneRange() } : {}; }

    // Place it under the caret (or the box).
    let rect = el.getBoundingClientRect();
    if (!isField(el) && saved.range) {
      const rr = saved.range.getClientRects();
      if (rr.length) rect = rr[rr.length - 1];
    }
    const host = doc.createElement('sniphawk-picker');
    host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; top: 0; left: 0;';
    const root = host.attachShadow({ mode: 'closed' });
    const dark = win.matchMedia && win.matchMedia('(prefers-color-scheme: dark)').matches && settings.theme !== 'light' || settings.theme === 'dark';
    root.innerHTML = `
      <style>
        :host { all: initial; }
        .box { position: fixed; width: 380px; max-height: 360px; display: flex; flex-direction: column; overflow: hidden;
          font: 13.5px/1.4 "Segoe UI", system-ui, -apple-system, sans-serif; border-radius: 12px;
          background: ${dark ? '#161c28' : '#ffffff'}; color: ${dark ? '#e8ecf4' : '#141a26'};
          border: 1px solid ${dark ? '#313d55' : '#d6dce8'}; box-shadow: 0 18px 50px rgba(0,0,0,.35); }
        .top { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid ${dark ? '#263044' : '#e6eaf2'}; }
        .logo { width: 18px; height: 18px; border-radius: 5px; background: #f59e0b; flex: none; }
        input { flex: 1; border: 0; outline: 0; background: transparent; color: inherit; font: inherit; font-size: 14px; }
        .list { overflow: auto; padding: 6px; }
        .it { padding: 7px 10px; border-radius: 8px; cursor: pointer; }
        .it.on { background: ${dark ? 'rgba(245,158,11,.16)' : 'rgba(217,119,6,.12)'}; }
        .ab { font: 600 12.5px ui-monospace, Consolas, monospace; color: ${dark ? '#fbbf24' : '#b45309'}; }
        .tag { font: 600 10px system-ui, sans-serif; margin-left: 6px; padding: 0 5px; border-radius: 4px; background: ${dark ? 'rgba(245,158,11,.16)' : 'rgba(217,119,6,.12)'}; }
        .pv { font-size: 12.5px; color: ${dark ? '#a9b3c6' : '#4d5870'}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .empty { padding: 18px; text-align: center; color: ${dark ? '#707c93' : '#8590a6'}; }
        .foot { padding: 6px 12px; font-size: 11.5px; color: ${dark ? '#707c93' : '#8590a6'}; border-top: 1px solid ${dark ? '#263044' : '#e6eaf2'}; }
      </style>
      <div class="box" role="dialog" aria-label="SnipHawk snippets">
        <div class="top"><span class="logo"></span><input placeholder="Search snippets" aria-label="Search snippets"></div>
        <div class="list" role="listbox"></div>
        <div class="foot">↑↓ choose · Enter insert · Esc close</div>
      </div>`;
    (doc.body || doc.documentElement).appendChild(host);
    const box = root.querySelector('.box');
    const vw = win.innerWidth;
    const vh = win.innerHeight;
    let left = Math.max(8, Math.min(rect.left, vw - 392));
    let top = rect.bottom + 6;
    if (top + 360 > vh && rect.top > 370) top = rect.top - 366;
    box.style.left = left + 'px';
    box.style.top = Math.max(8, top) + 'px';

    const input = root.querySelector('input');
    const list = root.querySelector('.list');
    let items = [];
    let sel = 0;
    const lookupFn = core.makeLookup(snippets, settings.caseSensitive);
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const render = () => {
      const q = input.value.trim().toLowerCase();
      items = snippets
        .filter((s) => !q || s.name.toLowerCase().includes(q) || s.body.toLowerCase().includes(q))
        .map((s) => {
          const n = s.name.toLowerCase();
          return { s, rank: !q ? 0 : n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : 3 };
        })
        .sort((a, b) => a.rank - b.rank || a.s.name.localeCompare(b.s.name))
        .map((x) => x.s)
        .slice(0, 50);
      sel = Math.min(sel, Math.max(0, items.length - 1));
      list.innerHTML = items.length ? items.map((s, i) => `
        <div class="it ${i === sel ? 'on' : ''}" data-i="${i}" role="option">
          <div><span class="ab">${esc(s.name)}</span>${s.html ? '<span class="tag">Formatted</span>' : ''}</div>
          <div class="pv">${esc(core.humanize(s.body, lookupFn).slice(0, 90))}</div>
        </div>`).join('') : '<div class="empty">No matching snippets</div>';
      const on = list.querySelector('.it.on');
      if (on) on.scrollIntoView({ block: 'nearest' });
    };
    const choose = (s) => {
      closePicker();
      el.focus();
      if (isField(el)) el.setSelectionRange(saved.start, saved.end);
      else if (saved.range) { const sl = getSel(el); sl.removeAllRanges(); sl.addRange(saved.range); }
      insertSnippet(el, s, 0);
    };
    input.addEventListener('input', () => { sel = 0; render(); });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); render(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); render(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (items[sel]) choose(items[sel]); }
      else if (e.key === 'Escape') {
        e.preventDefault();
        closePicker();
        el.focus();
        if (isField(el)) el.setSelectionRange(saved.start, saved.end);
        else if (saved.range) { const sl = getSel(el); sl.removeAllRanges(); sl.addRange(saved.range); }
      }
    });
    // Keep the page's own shortcuts out of the search box.
    ['keyup', 'keypress'].forEach((t) => input.addEventListener(t, (e) => e.stopPropagation()));
    list.addEventListener('mousedown', (e) => e.preventDefault());
    list.addEventListener('click', (e) => {
      const it = e.target.closest('.it');
      if (it) choose(items[+it.dataset.i]);
    });
    const outside = (e) => { if (!e.composedPath().includes(host)) closePicker(); };
    doc.addEventListener('mousedown', outside, true);
    picker = { host, cleanup: () => doc.removeEventListener('mousedown', outside, true) };
    render();
    input.focus();
  }

  function closePicker() {
    if (!picker) return;
    picker.cleanup();
    picker.host.remove();
    picker = null;
  }

  /* -------------------------------------------------------------- keyboard */

  function onKeyDown(e) {
    if (!active || e.isComposing || e.defaultPrevented) return;
    if (!alive()) { window.__snipHawk && window.__snipHawk.stop(); return; }
    const el = editableOf(e.composedPath ? e.composedPath()[0] : e.target) || editableOf(deepActive());
    if (!el) return;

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
          insertSnippet(el, hit.snippet, hit.length);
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
    const ctx = caretContext(el);
    if (!ctx) return;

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

  const onMouseDown = () => { session = null; };
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('mousedown', onMouseDown, true);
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
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisible);
      walkDeep(document.documentElement, (node) => {
        if (node.tagName !== 'IFRAME' && node.tagName !== 'FRAME') return;
        try {
          node.contentWindow.removeEventListener('keydown', onKeyDown, true);
          node.contentWindow.removeEventListener('mousedown', onMouseDown, true);
        } catch (e) { /* other origin */ }
      });
    },
  };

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
        insertSnippet(el, snip).then(() => reply({ ok: true }), () => reply({ ok: false }));
        return true;
      }
      if (msg && msg.type === 'hasEditable') {
        reply({ ok: !!editableOf(deepActive()) });
      }
    });
  } catch (e) { /* context gone */ }
})();
