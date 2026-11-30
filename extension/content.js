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
    const sel = el.ownerDocument.getSelection();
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
    const sel = el.ownerDocument.getSelection();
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
      const sel = el.ownerDocument.getSelection();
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
    const sel = el.ownerDocument.getSelection();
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
          const sel = doc.getSelection();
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

  function expandCtx() {
    return {
      getSnippet: (name) => lookup(name),
      getClipboard,
      url: topUrl(),
      title: (() => { try { return window.top.document.title; } catch (e) { return document.title; } })(),
    };
  }

  /** Inserts a snippet at the caret (after removing `replaceLength` characters before it). */
  async function insertSnippet(el, snippet, replaceLength = 0) {
    const formatted = !!snippet.html && !isField(el);
    if (formatted) return insertFormatted(el, snippet, replaceLength);

    const { text, caret } = await core.expandBody(snippet.body, expandCtx());
    el.focus();
    if (replaceLength) selectAround(el, replaceLength);
    const startIndex = isField(el) ? el.selectionStart : 0;
    insertText(el, text);

    const names = core.placeholderNames(text);
    if (names.length) {
      session = { el, names, from: startIndex };
      selectNextPlaceholder(el);
    } else {
      session = null;
      if (caret >= 0) moveCaret(el, caret - text.length);
    }
  }

  /** Formatted snippets keep their fonts, colors and layout in rich editors (Gmail, Outlook, etc.). */
  async function insertFormatted(el, snippet, replaceLength) {
    const ctx = { ...expandCtx(), html: true };
    const out = await core.expandBody(snippet.html, ctx);
    const html = rich.sanitize(out.text);
    el.focus();
    if (replaceLength) selectAround(el, replaceLength);
    const doc = el.ownerDocument;
    let ok = false;
    try { ok = doc.execCommand('insertHTML', false, html); } catch (e) { ok = false; }
    if (!ok) {
      const sel = doc.getSelection();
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
      const sel = doc.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      let ok = false;
      try { ok = doc.execCommand('delete'); } catch (e) { ok = false; }
      if (!ok) { r.deleteContents(); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); }
      if (!placeCaret) { /* placeholders take the selection next */ }
      return;
    }
  }

  function hotkeyMatches(e) {
    const hk = settings.hotkey || 'Shift+Space';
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
  window.__snipHawk = {
    alive,
    version,
    stop() {
      active = false;
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('visibilitychange', onVisible);
    },
  };

  /* ------------------------------------------------- messages (menu, popup) */

  try {
    chrome.runtime.onMessage.addListener((msg, sender, reply) => {
      if (msg && msg.type === 'insertSnippet') {
        const el = editableOf(deepActive());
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
