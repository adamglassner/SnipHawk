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
      getField: (label) => findFieldValue(label, el),
      me: settings.me || {},
      url: topUrl(),
      title: (() => { try { return window.top.document.title; } catch (e) { return document.title; } })(),
    };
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
    const sn = resolve(snippet);
    const ctx = expandCtx(el);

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
    if (sn.html && !isField(el)) {
      const r = await insertFormatted(el, sn, replaceLength, ctx);
      insertedLength = r.length;
      simple = !r.placeholders;
    } else {
      const r = await insertPlain(el, sn, replaceLength, ctx);
      insertedLength = r.length;
      simple = !r.placeholders && !r.split;
    }

    report('stat', { id: snippet.id, saved: insertedLength - replaceLength - (via === 'hotkey' ? 1 : 0) });
    lastExp = (replaceLength && simple && settings.undoExpand && (via === 'hotkey' || via === 'hint')) ? {
      el, abbr, before, time: Date.now(),
      end: isField(el) ? el.selectionEnd : null,
    } : null;
  }

  async function insertPlain(el, sn, replaceLength, ctx) {
    const { text, caret } = await core.expandBody(sn.body, ctx);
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
    return { length: parts.join('').length, placeholders: names.length > 0 || caretInLast >= 0, split: parts.length > 1 };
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
    return { length: plain.length, placeholders: names.length > 0 || hasCaret };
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
      w.addEventListener('input', onInput, true);
      w.addEventListener('focusout', onFocusOut, true);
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
      items = activeSnippets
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
      insertSnippet(el, s, 0, 'picker');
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
        .sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name))
        .slice(0, 3);
      if (items.length) return { word: w, items };
    }
    return null;
  }

  function showHint(el, m) {
    const lookupFn = (n) => lookup(n);
    const rows = m.items.map((x, i) => `<div class="row ${i === 0 ? 'on' : ''}"><span class="ab">${escHtml(x.name)}</span>
      <span class="pv">${escHtml(core.humanize(x.body, lookupFn).slice(0, 70))}</span>${i === 0 ? '<span class="k">Tab</span>' : ''}</div>`).join('');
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
  function openForm(el, sn, fields) {
    return new Promise((resolve) => {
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
          return `<label class="chk"><input type="checkbox" id="${id}" data-k="${escHtml(f.key)}"><span>${escHtml(f.label)}</span></label>`;
        }
        let ctl;
        if (f.type === 'choice') ctl = `<select id="${id}" data-k="${escHtml(f.key)}">${f.options.map((o) => `<option>${escHtml(o)}</option>`).join('')}</select>`;
        else if (f.type === 'paragraph') ctl = `<textarea id="${id}" data-k="${escHtml(f.key)}" rows="3">${escHtml(f.def)}</textarea>`;
        else ctl = `<input id="${id}" data-k="${escHtml(f.key)}" value="${escHtml(f.def)}" autocomplete="off">`;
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
      setTimeout(() => (ctls[0] || root.querySelector('.go')).focus(), 0);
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
      if (msg && msg.type === 'hasEditable') {
        reply({ ok: !!editableOf(deepActive()) });
      }
    });
  } catch (e) { /* context gone */ }
})();
