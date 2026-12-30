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
    me: {},                 // "My info": name, first, last, title, email, phone, team, company, custom keys
    undoExpand: true,       // Backspace right after expanding brings the abbreviation back
    inlineHints: true,      // suggestions while typing an abbreviation, Tab to accept
    autocorrect: true,      // typo fixer
    builtInTypos: true,
    typos: [],              // your own corrections: [[wrong, right], ...]
    suggestions: true,      // smart suggestions (on this computer only)
    clipHistory: true,      // remember your last 10 copies in this browser session for [[%p2]]…
    autoBackup: 'weekly',   // 'off' | 'daily' | 'weekly': a backup file in Downloads/SnipHawk backups
    holidays: [],           // 'YYYY-MM-DD' days skipped by "business days"
    snBase: '',             // your ServiceNow address, for ticket links
    ticketLinks: true,      // INC0012345 becomes a link in emails (needs snBase)
    symbols: true,          // -> becomes →, (c) becomes ©
    emoji: true,            // :thumbsup: becomes 👍
    blankWarning: true,     // warn before sending with a %placeholder% left in
    siteFirst: true,        // the picker and suggestions show snippets for this site first
    pinHash: '',            // private snippets: a PIN (stored as a salted hash)
    pinSalt: '',
    desktopSync: false,     // keep a copy for SnipHawk Desktop in Downloads/SnipHawk backups
    snPortal: 'sp',         // ServiceNow service portal path, for [[%portallink]]
    snSubject: true,        // fill ServiceNow's empty email subject from the ticket
    snSubjectFormat: '[[%field(Number)]] – [[%field(Short description)]]',
    snSummary: '[[%field(Number)]] · [[%field(Short description)]] · [[%field(Caller/Requested for)]]',
    snBar: true,            // the SnipHawk bar on ServiceNow tickets
    thList: 'SnipHawk',     // TaskHawk list for tasks SnipHawk adds
    thReminders: true,      // [[%remind]] also adds a TaskHawk task
    thCalls: true,          // [[%timerstop]] logs the call as a done TaskHawk task
    thAutoDone: true,       // resolving a ticket with SnipHawk ticks off its TaskHawk tasks
    thPicker: true,         // TaskHawk tasks due today in the picker
    thNotes: true,          // 1.9: private ticket notes also go on the ticket's TaskHawk task
    thTrack: true,          // 1.9: [[%track]] in a ticket adds a "Confirm delivery" TaskHawk task
    thTrackDays: 3,         // ...due this many business days later
    snSaveResolution: true, // 1.9: offer to save resolution notes you typed as a snippet
    claudeButtons: true,    // "Save to SnipHawk" under Claude's answers on claude.ai
    rememberAnswers: true,  // fill-in forms start with what you typed last time
    suggestSnippet: true,   // a suggested snippet when you click into a reply box
    expansionLog: true,     // keep your last 20 expansions (Recent expansions)
    privacyMode: false,     // screen-share mode: hide previews and My info
    goLinks: [],            // go links: [[name, url], ...] — "sh go name" in the address bar
    snBoxGuard: true,       // warn when something internal goes in a customer-visible comment
    snNoButtons: false,     // 1.10.2: never press ServiceNow buttons (Save, Update, Resolve, Post, [[%click]]): only fill fields
    snResolveCheck: true,   // when State becomes Resolved/Closed, list what's still missing
    snToneCheck: true,      // spelling and tone check on customer-visible comments
    snSla: true,            // the SnipHawk bar turns orange/red as the SLA gets close
    snListCopy: true,       // copy ticked rows from ServiceNow lists
    snTimeWorked: true,     // [[%timerstop]] also fills the ticket's Time worked
    snRecent: true,         // remember tickets you open (Recent tickets, same caller, end of day)
    thChecklist: 'Order laptop | -10 business days\nImage laptop | -5 business days\nShip laptop | -3 business days\nCreate accounts | -2 business days\nSend welcome email | -1 business day\nFirst-day check-in | 0',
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
          ...s('sig', 'Best regards,\n[[%me(name)]]\n[[%me(title)]]\n[[%me(company)]]', f1),
          html: '<div style="font-family: Segoe UI, Arial, sans-serif; font-size: 11pt; color: #1f2937;">Best regards,<br>' +
            '<b style="font-size: 13pt; color: #b45309;">[[%me(name)]]</b><br>' +
            '<span style="color: #6b7280;">[[%me(title)]] · [[%me(company)]]</span></div>',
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
    if (!settings.me || typeof settings.me !== 'object' || Array.isArray(settings.me)) settings.me = {};
    if (!Array.isArray(settings.typos)) settings.typos = [];
    if (!Array.isArray(settings.holidays)) settings.holidays = [];
    if (!Array.isArray(settings.goLinks)) settings.goLinks = [];
    const folderIds = new Set((Array.isArray(d.folders) ? d.folders : []).filter((f) => f && f.id).map((f) => f.id));
    const folders = (Array.isArray(d.folders) ? d.folders.filter((f) => f && f.id) : []).map((f) => {
      const o = { id: f.id, name: String(f.name || 'Folder') };
      if (f.pack && typeof f.pack === 'object') o.pack = f.pack;
      if (f.parentId && folderIds.has(f.parentId) && f.parentId !== f.id) o.parentId = f.parentId;   // folders inside folders
      if (f.collapsed) o.collapsed = true;
      if (f.sites) o.sites = String(f.sites);   // show this folder's snippets first on these sites
      return o;
    });
    // No loops in the folder tree.
    const byId = new Map(folders.map((f) => [f.id, f]));
    for (const f of folders) {
      const seen = new Set([f.id]);
      let p = f.parentId;
      while (p) { if (seen.has(p)) { delete f.parentId; break; } seen.add(p); p = (byId.get(p) || {}).parentId; }
    }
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
        // Versions for certain sites.
        if (Array.isArray(s.variants) && s.variants.length) {
          out.variants = s.variants.filter((v) => v && typeof v === 'object').map((v) => {
            const o = { id: v.id || uid(), sites: String(v.sites || ''), body: typeof v.body === 'string' ? v.body : '' };
            if (typeof v.html === 'string' && v.html) o.html = v.html;
            return o;
          });
        }
        // Seasonal: only active between dates.
        if (s.activeFrom) out.activeFrom = String(s.activeFrom);
        if (s.activeTo) out.activeTo = String(s.activeTo);
        if (s.activeYearly) out.activeYearly = true;
        // From a shared pack.
        if (s.pack && typeof s.pack === 'object') out.pack = s.pack;
        // Organizing and behavior.
        if (s.note) out.note = String(s.note);
        if (Array.isArray(s.tags) && s.tags.length) out.tags = s.tags.map(String).filter(Boolean);
        if (s.color) out.color = String(s.color);
        if (s.favorite) out.favorite = true;
        if (s.locked) out.locked = true;
        if (s.private) out.private = true;
        if (s.autoExpand) out.autoExpand = true;
        if (s.shortcut) out.shortcut = String(s.shortcut);
        if (s.limit) out.limit = Math.max(0, parseInt(s.limit, 10) || 0) || undefined;
        if (!out.limit) delete out.limit;
        if (s.markdown) out.markdown = true;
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
  const HIST_KEY = 'sh_snip_history';
  const HIST_PER_SNIPPET = 15;
  const HIST_GAP_MS = 2 * 60 * 1000;
  const snippetSig = (x) => JSON.stringify([x.name, x.body, x.html || '', x.variants || []]);

  /** Keeps earlier versions of each snippet (one per couple of minutes of editing). */
  async function recordSnippetHistory(prev, next) {
    const hist = (await local.get(HIST_KEY))[HIST_KEY] || {};
    const now = Date.now();
    const nextById = new Map(next.snippets.map((x) => [x.id, x]));
    let changed = false;
    for (const p of prev.snippets) {
      const n = nextById.get(p.id);
      if (n && snippetSig(n) === snippetSig(p)) continue;
      const list = hist[p.id] || [];
      if (n && list[0] && now - list[0].time < HIST_GAP_MS) continue;
      list.unshift({ time: now, name: p.name, body: p.body, html: p.html || '', variants: p.variants || [], deleted: !n });
      hist[p.id] = list.slice(0, HIST_PER_SNIPPET);
      changed = true;
    }
    if (changed) {
      const ids = Object.keys(hist);
      if (ids.length > 1500) ids.sort((a, b) => hist[a][0].time - hist[b][0].time).slice(0, ids.length - 1500).forEach((id) => delete hist[id]);
      await local.set({ [HIST_KEY]: hist });
    }
  }

  async function snippetHistory(id) {
    return ((await local.get(HIST_KEY))[HIST_KEY] || {})[id] || [];
  }

  /* Usage stats and smart suggestions live on this computer only (never synced). */
  const STATS_KEY = 'sh_stats';
  const SUGG_KEY = 'sh_suggestions';
  async function stats() {
    const st = (await local.get(STATS_KEY))[STATS_KEY];
    return st && typeof st === 'object' ? st : { snippets: {}, days: {}, typos: 0, since: Date.now() };
  }
  async function resetStats() { await local.remove(STATS_KEY); }
  async function suggestions() {
    return ((await local.get(SUGG_KEY))[SUGG_KEY] || []).filter((x) => !x.dismissed);
  }
  async function dismissSuggestion(h) {
    const list = (await local.get(SUGG_KEY))[SUGG_KEY] || [];
    const it = list.find((x) => x.hash === h);
    if (it) { it.dismissed = true; it.text = ''; }
    await local.set({ [SUGG_KEY]: list });
  }
  async function clearNoticed() { await local.remove(['sh_phrases', SUGG_KEY]); }

  async function save(data, opts = {}) {
    const clean = normalize(data);
    const previous = await load();
    await addRevision(previous, opts.revision, !!opts.revision);
    try { await recordSnippetHistory(previous, clean); } catch (e) { /* history is best-effort */ }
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
    snippetHistory, stats, resetStats, suggestions, dismissSuggestion, clearNoticed,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
