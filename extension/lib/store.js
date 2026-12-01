/*
 * SnipHawk storage: snippets, folders and settings, kept on this PC (chrome.storage.local)
 * or synced with your browser sign-in (chrome.storage.sync, split into small chunks).
 * Nothing is ever sent to any other server.
 * © Bytehawk Studio
 */
(function (root) {
  'use strict';

  const SH = root.SH || (root.SH = {});
  const local = chrome.storage.local;
  const sync = chrome.storage.sync;

  const MODE_KEY = 'sh_mode';          // 'local' | 'sync'  (always in local)
  const DATA_KEY = 'sh_data';          // local mode blob
  const REV_KEY = 'sh_revisions';      // last 20 revisions (always local)
  const SYNC_META = 'sh_meta';         // { n, updated }
  const SYNC_CHUNK = 'sh_';            // sh_0, sh_1, ...
  const CHUNK_SIZE = 2000;
  const MAX_REVISIONS = 20;
  const AUTO_REVISION_MS = 5 * 60 * 1000;

  const DEFAULT_SETTINGS = {
    enabled: true,
    hotkey: 'Shift+Space',
    pickerHotkey: 'Ctrl+Shift+Space',
    caseSensitive: false,
    math: true,
    autoPairs: true,
    pairs: [['(', ')'], ['[', ']'], ['{', '}'], ['"', '"'], ["'", "'"]],
    tabSpaces: false,
    tabSize: 4,
    blocklist: [],
    theme: 'system',
  };

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  function defaultData() {
    const f1 = 'f_start';
    const f2 = 'f_dates';
    const now = Date.now();
    const s = (name, body, folderId) => ({ id: uid(), name, body, folderId, updated: now });
    return {
      settings: { ...DEFAULT_SETTINGS },
      folders: [
        { id: f1, name: 'Getting started' },
        { id: f2, name: 'Dates & times' },
      ],
      snippets: [
        s('brb', 'Be right back!', f1),
        s('ty', 'Thank you so much, I really appreciate it.', f1),
        s('hello', 'Hi %name%,\n\n[[%c]]\n\nThanks,\n%your-name%', f1),
        s('pasted', 'Here is what I copied: [[%p]]', f1),
        s('brbty', '[[=brb]] [[=ty]]', f1),
        {
          ...s('sig', 'Best regards,\n%your-name%\nBytehawk Studio', f1),
          html: '<div style="font-family: Segoe UI, Arial, sans-serif; font-size: 11pt; color: #1f2937;">Best regards,<br>' +
            '<b style="font-size: 13pt; color: #b45309;">%your-name%</b><br>' +
            '<span style="color: #6b7280;">Bytehawk Studio</span></div>',
        },
        s('today', '[[%d(dddd, MMMM Do, YYYY)]]', f2),
        s('now', '[[%d(h:mm A)]]', f2),
        s('nextweek', '[[%d(dddd, MMM D|+1w)]]', f2),
        s('stamp', '[[%d(YYYY-MM-DD HH:mm)]]', f2),
      ],
    };
  }

  function normalize(data) {
    const d = data && typeof data === 'object' ? data : {};
    const settings = { ...DEFAULT_SETTINGS, ...(d.settings || {}) };
    if (!Array.isArray(settings.pairs)) settings.pairs = DEFAULT_SETTINGS.pairs;
    if (!Array.isArray(settings.blocklist)) settings.blocklist = [];
    const folders = Array.isArray(d.folders) ? d.folders.filter((f) => f && f.id) : [];
    const ids = new Set(folders.map((f) => f.id));
    const snippets = (Array.isArray(d.snippets) ? d.snippets : [])
      .filter((s) => s && typeof s.name === 'string')
      .map((s) => {
        const out = {
          id: s.id || uid(),
          name: s.name,
          body: typeof s.body === 'string' ? s.body : '',
          folderId: ids.has(s.folderId) ? s.folderId : null,
          updated: s.updated || Date.now(),
        };
        // Formatted snippets keep their HTML; body is always the plain-text version.
        if (typeof s.html === 'string' && s.html) out.html = s.html;
        return out;
      });
    return { settings, folders, snippets };
  }

  async function getMode() {
    const r = await local.get(MODE_KEY);
    return r[MODE_KEY] === 'sync' ? 'sync' : 'local';
  }

  async function readSync() {
    const meta = (await sync.get(SYNC_META))[SYNC_META];
    if (!meta || !meta.n) return null;
    const keys = Array.from({ length: meta.n }, (_, i) => SYNC_CHUNK + i);
    const got = await sync.get(keys);
    const json = keys.map((k) => got[k] || '').join('');
    try { return JSON.parse(json); } catch (e) { return null; }
  }

  async function writeSync(data) {
    const json = JSON.stringify(data);
    const n = Math.max(1, Math.ceil(json.length / CHUNK_SIZE));
    const oldMeta = (await sync.get(SYNC_META))[SYNC_META];
    const oldKeys = oldMeta ? Array.from({ length: oldMeta.n }, (_, i) => SYNC_CHUNK + i) : [];
    const old = oldKeys.length ? await sync.get(oldKeys) : {};
    const items = {};
    for (let i = 0; i < n; i++) {
      const piece = json.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      if (old[SYNC_CHUNK + i] !== piece) items[SYNC_CHUNK + i] = piece;
    }
    items[SYNC_META] = { n, updated: Date.now() };
    await sync.set(items);
    const stale = oldKeys.slice(n);
    if (stale.length) await sync.remove(stale);
  }

  async function load() {
    const mode = await getMode();
    let raw = null;
    if (mode === 'sync') raw = await readSync();
    if (!raw) raw = (await local.get(DATA_KEY))[DATA_KEY];
    if (!raw) {
      // First run.
      const fresh = defaultData();
      await local.set({ [DATA_KEY]: fresh });
      return fresh;
    }
    return normalize(raw);
  }

  async function addRevision(data, label, force) {
    const revs = (await local.get(REV_KEY))[REV_KEY] || [];
    const lastRev = revs[0];
    if (!force && lastRev && Date.now() - lastRev.time < AUTO_REVISION_MS) return;
    revs.unshift({ time: Date.now(), label: label || 'Auto-save', data });
    await local.set({ [REV_KEY]: revs.slice(0, MAX_REVISIONS) });
  }

  /**
   * Saves everything. opts.revision: a label to always keep a revision of the data
   * as it was before this save (otherwise one is kept at most every 5 minutes).
   */
  async function save(data, opts = {}) {
    const clean = normalize(data);
    const previous = await load();
    await addRevision(previous, opts.revision, !!opts.revision);
    const mode = await getMode();
    if (mode === 'sync') await writeSync(clean);
    // Local copy is always kept, so switching back to local never loses anything.
    await local.set({ [DATA_KEY]: clean });
    return clean;
  }

  async function setMode(mode) {
    const data = await load();
    if (mode === 'sync') await writeSync(normalize(data));
    await local.set({ [MODE_KEY]: mode === 'sync' ? 'sync' : 'local', [DATA_KEY]: normalize(data) });
  }

  async function revisions() {
    return (await local.get(REV_KEY))[REV_KEY] || [];
  }

  async function restoreRevision(index) {
    const revs = await revisions();
    const rev = revs[index];
    if (!rev) throw new Error('That revision no longer exists.');
    return save(rev.data, { revision: 'Before restoring a revision' });
  }

  async function syncUsage() {
    let used = 0;
    try { used = await sync.getBytesInUse(null); } catch (e) {
      // Firefox has no getBytesInUse for sync: estimate from the stored data.
      const all = await sync.get(null);
      used = Object.entries(all).reduce((n, [k, v]) => n + k.length + JSON.stringify(v).length, 0);
    }
    return { used, quota: sync.QUOTA_BYTES || 102400 };
  }

  /** Calls cb() whenever SnipHawk data changes (from any tab, device or page). */
  function onChange(cb) {
    chrome.storage.onChanged.addListener((changes, area) => {
      const keys = Object.keys(changes);
      if (area === 'local' && keys.some((k) => k === DATA_KEY || k === MODE_KEY)) cb();
      else if (area === 'sync' && keys.includes(SYNC_META)) cb();
    });
  }

  SH.store = {
    DEFAULT_SETTINGS, defaultData, normalize, load, save, getMode, setMode,
    revisions, restoreRevision, syncUsage, onChange, uid,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
