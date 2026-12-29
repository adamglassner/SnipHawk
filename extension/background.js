/*
 * SnipHawk background: right-click menu, address bar ("sh" keyword), clipboard reading.
 * © Bytehawk Studio
 */
// Chrome/Edge load the libraries here; Firefox lists them in manifest background.scripts.
if (typeof importScripts === 'function') importScripts('lib/extras.js', 'lib/core.js', 'lib/store.js', 'lib/packs.js');

const { core, store, packs } = self.SH;
const MENU_LIMIT = 60;

/* ------------------------------------------------------------- install */

chrome.runtime.onInstalled.addListener(async (details) => {
  await store.load(); // creates the starter snippets on first run
  buildMenus();
  injectIntoOpenTabs();
  setupAlarms();
  updateBadge();
  if (details.reason === 'install') chrome.runtime.openOptionsPage();
});

/**
 * Browsers only add content scripts to pages opened after the extension is installed or
 * updated, so tabs that were already open would have no SnipHawk until reloaded. Add it now.
 */
async function injectIntoOpenTabs() {
  if (!chrome.scripting) return;
  const files = chrome.runtime.getManifest().content_scripts[0].js;
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*', 'file:///*'] });
  await Promise.all(tabs.map((tab) => chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    files,
  }).catch(() => { /* pages the browser protects, like the web store */ })));
}

chrome.runtime.onStartup.addListener(() => { buildMenus(); updateBadge(); setupAlarms(); });
store.onChange(debounce(buildMenus, 400));
store.onChange(debounce(() => { writeDesktop(false).catch(() => {}); }, 3000));
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch.sh_paused_until) { buildMenus(); updateBadge(); }
});

/* ------------------------------------------------------------ clipboard */

let creatingOffscreen = null;

async function ensureOffscreen() {
  if (chrome.runtime.getContexts) {
    const ctx = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    if (ctx.length) return;
  }
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['CLIPBOARD'],
      justification: 'Read the clipboard for the [[%p]] snippet macro.',
    }).catch((e) => { if (!/single offscreen/i.test(String(e))) throw e; })
      .finally(() => { creatingOffscreen = null; });
  }
  await creatingOffscreen;
}

async function readClipboard() {
  // Firefox: background pages can read the clipboard directly (clipboardRead permission).
  if (!chrome.offscreen) {
    try { return await navigator.clipboard.readText(); } catch (e) { return ''; }
  }
  try {
    await ensureOffscreen();
    const res = await chrome.runtime.sendMessage({ type: 'offscreen-read-clipboard' });
    return (res && res.text) || '';
  } catch (e) {
    return '';
  }
}

/* ------------------------------------------- stats and smart suggestions */

// One writer for usage stats and phrase counts, so tabs never overwrite each other.
let statsQueue = Promise.resolve();
const queue = (fn) => { statsQueue = statsQueue.then(fn, fn).catch(() => {}); return statsQueue; };
const dayKey = (d = new Date()) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

function recordUse(id, saved, sn) {
  return queue(async () => {
    const st = await store.stats();
    st.snippets = st.snippets || {};
    st.days = st.days || {};
    const e = st.snippets[id] || { uses: 0, saved: 0, last: 0 };
    e.uses++;
    e.saved += Math.max(0, saved | 0);
    e.last = Date.now();
    st.snippets[id] = e;
    const k = dayKey();
    const day = st.days[k] || { uses: 0, saved: 0 };
    day.uses++;
    day.saved += Math.max(0, saved | 0);
    st.days[k] = day;
    // ServiceNow time saved by ticket type (inc, ritm, sctask…)
    if (sn && /^[a-z]{2,6}$/.test(sn)) {
      st.sn = st.sn || {};
      const t = st.sn[sn] || { uses: 0, saved: 0 };
      t.uses++;
      t.saved += Math.max(0, saved | 0);
      st.sn[sn] = t;
    }
    const keys = Object.keys(st.days).sort();
    keys.slice(0, Math.max(0, keys.length - 400)).forEach((x) => delete st.days[x]);
    await chrome.storage.local.set({ sh_stats: st });
  });
}

function recordTypo() {
  return queue(async () => {
    const st = await store.stats();
    st.typos = (st.typos || 0) + 1;
    const k = dayKey();
    st.days = st.days || {};
    const day = st.days[k] || { uses: 0, saved: 0 };
    day.typos = (day.typos || 0) + 1;
    st.days[k] = day;
    await chrome.storage.local.set({ sh_stats: st });
  });
}

/*
 * Smart suggestions: count sentences you type. The first time only a fingerprint is kept;
 * the words are kept from the second time, and on the third it becomes a suggestion.
 * Everything stays in this browser's local storage.
 */
function recordPhrases(list) {
  return queue(async () => {
    const data = await store.load();
    if (!data.settings.suggestions) return;
    const got = await chrome.storage.local.get(['sh_phrases', 'sh_suggestions']);
    const phrases = got.sh_phrases || {};
    const sugg = got.sh_suggestions || [];
    const covered = new Set(data.snippets.map((x) => core.phraseKey(x.body)));
    const now = Date.now();
    let changedSugg = false;
    for (const text of list.slice(0, 40)) {
      const key = core.phraseKey(text);
      if (key.length < 20 || covered.has(key)) continue;
      const h = core.hash(key);
      const e = phrases[h] || { n: 0, last: 0 };
      if (now - e.last < 5 * 1000) continue; // same moment, not a repeat
      e.n++;
      e.last = now;
      if (e.n >= 2) e.text = String(text).trim().slice(0, 300);
      phrases[h] = e;
      if (e.n >= 3) {
        const ex = sugg.find((x) => x.hash === h);
        if (!ex) { sugg.unshift({ hash: h, text: e.text, count: e.n, first: now, last: now, seen: false }); changedSugg = true; }
        else if (!ex.dismissed) { ex.count = e.n; ex.last = now; if (!ex.text) ex.text = e.text; changedSugg = true; }
      }
    }
    const hs = Object.keys(phrases);
    if (hs.length > 3000) hs.sort((a, b) => phrases[a].last - phrases[b].last).slice(0, hs.length - 3000).forEach((x) => delete phrases[x]);
    const out = { sh_phrases: phrases };
    if (changedSugg) out.sh_suggestions = sugg.slice(0, 100);
    await chrome.storage.local.set(out);
    if (changedSugg) updateBadge();
  });
}

async function updateBadge() {
  const list = (await chrome.storage.local.get('sh_suggestions')).sh_suggestions || [];
  const n = list.filter((x) => !x.dismissed && !x.seen).length;
  const paused = await isPaused();
  const timing = !!((await (chrome.storage.session || chrome.storage.local).get('sh_timer')).sh_timer);
  try {
    await chrome.action.setBadgeBackgroundColor({ color: paused ? '#6b7280' : timing ? '#2563eb' : '#d97706' });
    await chrome.action.setBadgeText({ text: paused ? 'off' : timing ? 'call' : n ? String(n) : '' });
    await chrome.action.setTitle({ title: paused ? 'SnipHawk (paused)' : 'SnipHawk' });
  } catch (e) { /* ignore */ }
}

async function markSuggestionsSeen() {
  const list = (await chrome.storage.local.get('sh_suggestions')).sh_suggestions || [];
  list.forEach((x) => { x.seen = true; });
  await chrome.storage.local.set({ sh_suggestions: list });
  updateBadge();
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg) return;
  if (msg.type === 'stat') { recordUse(String(msg.id), msg.saved, msg.sn); return; }
  if (msg.type === 'typo') { recordTypo(); return; }
  if (msg.type === 'phrases' && Array.isArray(msg.list)) { recordPhrases(msg.list); return; }
  if (msg.type === 'suggestionsSeen') { markSuggestionsSeen(); return; }
  if (msg.type === 'copied' && typeof msg.text === 'string') { rememberClip(msg.text); return; }
  if (msg.type === 'snRecord' && Array.isArray(msg.keys) && msg.fields) { rememberRecord(msg.keys, msg.fields); return; }
  if (msg.type === 'timer') { callTimer(msg.what).then((ms) => reply({ ms }), () => reply({ ms: 0 })); return true; }
  if (msg.type === 'remind') { addReminder(msg).then(() => reply({ ok: true }), () => reply({ ok: false })); return true; }
  if (msg.type === 'reminders') { reminders().then((list) => reply({ list }), () => reply({ list: [] })); return true; }
  if (msg.type === 'removeReminder') { removeReminder(msg.id).then(() => reply({ ok: true })); return true; }
  if (msg.type === 'snField') { recordFieldFor(msg).then(reply, () => reply({ value: '', found: false })); return true; }
  if (msg.type === 'clipAt') { clipAt(msg.n).then((text) => reply({ text })); return true; }
  if (msg.type === 'clips') { clipsList().then((list) => reply({ list })); return true; }
  if (msg.type === 'counter') { nextCounter(String(msg.name), msg.start).then((n) => reply({ n })); return true; }
  if (msg.type === 'pause') { setPaused(msg.minutes).then(() => reply({ ok: true })); return true; }
  if (msg.type === 'desktopNow') { writeDesktop(true).then((r) => reply(r), (e) => reply({ error: String(e.message || e) })); return true; }
  if (msg.type === 'backupNow') { autoBackup(true).then((r) => reply(r), (e) => reply({ error: String(e.message || e) })); return true; }
  if (msg.type === 'checkPacks') { checkPacks(msg.folderId).then((r) => reply(r), (e) => reply({ error: String(e.message || e) })); return true; }
  if (msg.type === 'formCaptured') { openNewSnippet(msg.body, msg.title); return; }
  if (msg.type === 'clipboard') {
    readClipboard().then((text) => reply({ text }));
    return true;
  }
  if (msg.type === 'openOptions') {
    const url = chrome.runtime.getURL('options.html' + (msg.hash || ''));
    chrome.tabs.create({ url });
  }
});

/* ---------------------------------------------------------- context menu */

let building = Promise.resolve();

function buildMenus() {
  building = building.then(doBuildMenus).catch(() => {});
  return building;
}

async function doBuildMenus() {
  await chrome.contextMenus.removeAll();
  const data = await store.load();
  const { folders, snippets } = data;

  chrome.contextMenus.create({ id: 'root', title: 'SnipHawk: insert a snippet', contexts: ['editable'] });

  const sorted = [...snippets].sort((a, b) => a.name.localeCompare(b.name));
  const lookup = core.makeLookup(snippets, data.settings.caseSensitive);
  let count = 0;
  const add = (s, parentId) => {
    if (count++ >= MENU_LIMIT) return;
    const preview = s.private ? '••••••' : core.humanize(s.body, lookup).slice(0, 40);
    chrome.contextMenus.create({
      id: 'snip:' + s.id,
      parentId,
      title: `${s.name}  —  ${preview}${preview.length >= 40 ? '…' : ''}`.replace(/&/g, '&&'),
      contexts: ['editable'],
    });
  };

  for (const f of folders) {
    const inFolder = sorted.filter((s) => s.folderId === f.id);
    if (!inFolder.length) continue;
    chrome.contextMenus.create({ id: 'folder:' + f.id, parentId: 'root', title: f.name.replace(/&/g, '&&'), contexts: ['editable'] });
    inFolder.forEach((s) => add(s, 'folder:' + f.id));
  }
  sorted.filter((s) => !s.folderId).forEach((s) => add(s, 'root'));
  if (!snippets.length) {
    chrome.contextMenus.create({ id: 'none', parentId: 'root', title: 'No snippets yet', enabled: false, contexts: ['editable'] });
  }
  chrome.contextMenus.create({ id: 'sep', parentId: 'root', type: 'separator', contexts: ['editable'] });
  chrome.contextMenus.create({ id: 'manage', parentId: 'root', title: 'Manage snippets…', contexts: ['editable'] });

  chrome.contextMenus.create({ id: 'add-selection', title: 'SnipHawk: save "%s" as a snippet', contexts: ['selection'] });
  chrome.contextMenus.create({ id: 'text-tools', title: 'SnipHawk: text tools (change case, tidy, bullets…)', contexts: ['selection', 'editable'] });
  chrome.contextMenus.create({ id: 'save-form', title: 'SnipHawk: save this form as a snippet', contexts: ['page', 'editable', 'frame'] });
  chrome.contextMenus.create({ id: 'copy-ticket', title: 'SnipHawk: copy ticket summary', contexts: ['page', 'frame'], documentUrlPatterns: ['*://*.service-now.com/*', '*://*.servicenow.com/*'] });
  chrome.contextMenus.create({ id: 'pause', title: (await isPaused()) ? 'SnipHawk: turn back on' : 'SnipHawk: pause for an hour', contexts: ['page', 'editable', 'frame'] });
  chrome.contextMenus.create({ id: 'block-site', title: 'SnipHawk: turn off on this site', contexts: ['page', 'frame'] });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const id = String(info.menuItemId);
  if (id === 'copy-ticket' && tab) { chrome.tabs.sendMessage(tab.id, { type: 'copyTicket' }, { frameId: 0 }, () => void chrome.runtime.lastError); return; }
  if (id.startsWith('snip:')) {
    if (!tab) return;
    chrome.tabs.sendMessage(tab.id, { type: 'insertSnippet', id: id.slice(5) }, { frameId: info.frameId || 0 }, () => void chrome.runtime.lastError);
    return;
  }
  if (id === 'text-tools' || id === 'save-form') {
    if (!tab) return;
    chrome.tabs.sendMessage(tab.id, { type: id === 'text-tools' ? 'textTools' : 'captureForm' }, { frameId: info.frameId || 0 }, () => void chrome.runtime.lastError);
    return;
  }
  if (id === 'pause') {
    await setPaused((await isPaused()) ? 0 : 60);
    return;
  }
  if (id === 'manage') {
    chrome.runtime.openOptionsPage();
    return;
  }
  if (id === 'add-selection') {
    await chrome.storage.local.set({ sh_pending_new: { body: info.selectionText || '', time: Date.now() } });
    chrome.tabs.create({ url: chrome.runtime.getURL('options.html#new') });
    return;
  }
  if (id === 'block-site') {
    let host = '';
    try { host = new URL(info.pageUrl || (tab && tab.url)).hostname; } catch (e) { return; }
    if (!host) return;
    const data = await store.load();
    if (!data.settings.blocklist.includes(host)) {
      data.settings.blocklist.push(host);
      await store.save(data, { revision: 'Before blocking ' + host });
    }
  }
});

/* --------------------------------------------------------------- omnibox */

chrome.omnibox.setDefaultSuggestion({
  description: 'SnipHawk: type text with snippet abbreviations, press Enter to expand and search',
});

const xml = (s) => s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

chrome.omnibox.onInputChanged.addListener(async (text, suggest) => {
  const data = await store.load();
  const word = (text.match(/(\S+)$/) || ['', ''])[1].toLowerCase();
  const hits = data.snippets
    .filter((s) => !word || s.name.toLowerCase().includes(word) || s.body.toLowerCase().includes(word))
    .slice(0, 6);
  suggest(hits.map((s) => ({
    content: text.replace(/(\S+)$/, '') + s.name + ' ',
    description: `<match>${xml(s.name)}</match> <dim>${xml(s.body.replace(/\s+/g, ' ').slice(0, 80))}</dim>`,
  })));
});

chrome.omnibox.onInputEntered.addListener(async (text, disposition) => {
  const data = await store.load();
  const lookup = core.makeLookup(data.snippets, data.settings.caseSensitive);
  const ctx = { getSnippet: lookup, getClipboard: readClipboard, url: '', title: '' };
  const words = text.split(/(\s+)/);
  for (let i = 0; i < words.length; i++) {
    const s = /\S/.test(words[i]) && lookup(words[i]);
    if (s) words[i] = (await core.expandBody(s.body, ctx)).text;
  }
  const result = words.join('').trim();
  if (!result) return;
  const disp = disposition === 'currentTab' ? 'CURRENT_TAB' : disposition === 'newForegroundTab' ? 'NEW_TAB' : 'NEW_WINDOW';
  if (/^https?:\/\/\S+$/i.test(result) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(result)) {
    const url = /^https?:/i.test(result) ? result : 'https://' + result;
    if (disposition === 'currentTab') chrome.tabs.update({ url });
    else chrome.tabs.create({ url, active: disposition === 'newForegroundTab' });
    return;
  }
  if (chrome.search.query) chrome.search.query({ text: result, disposition: disp });
  else chrome.search.search({ query: result, disposition: disp });
});

/* ------------------------------------------ ServiceNow tickets for the email window */

// While you're on a ServiceNow ticket, its fields are kept (only while the browser is open) so that
// "⋯ → Email" can fill in [[%field(Caller|first)]] and friends: the email window doesn't show them.
const SN_KEY = 'sh_sn_records';
async function rememberRecord(keys, fields) {
  const store_ = chrome.storage.session || chrome.storage.local;
  const list = (await store_.get(SN_KEY))[SN_KEY] || [];
  const ks = keys.map((k) => String(k).toLowerCase()).slice(0, 6);
  const i = list.findIndex((r) => r.keys.some((k) => ks.includes(k)));
  const old = i >= 0 ? list.splice(i, 1)[0] : { keys: [], fields: {} };
  const rec = { keys: [...new Set([...ks, ...old.keys])].slice(0, 8), fields: { ...old.fields, ...fields }, time: Date.now() };
  list.unshift(rec);
  await store_.set({ [SN_KEY]: list.slice(0, 40) });
}

async function recordFieldFor(msg) {
  const store_ = chrome.storage.session || chrome.storage.local;
  const list = (await store_.get(SN_KEY))[SN_KEY] || [];
  const ks = (msg.keys || []).map((k) => String(k).toLowerCase());
  let rec = list.find((r) => r.keys.some((k) => ks.includes(k)));
  // An email window with no ticket number or id at all: use the ticket you were just on (last 30 minutes).
  if (!rec && msg.email && !ks.length && list[0] && Date.now() - list[0].time < 30 * 60000) rec = list[0];
  if (!rec) return { value: '', found: false };
  const want = String(msg.label || '');
  const f = rec.fields;
  let value = f[want] || '';
  if (!value) {
    const k = Object.keys(f).find((x) => x.startsWith(want + ' ') || x.endsWith(' ' + want));
    if (k) value = f[k];
  }
  return { value, found: true };
}

/* ---------------------------------------------- call timer and reminders */

// [[%timerstart]] / [[%timer]] / [[%timerstop]]: one timer at a time, kept while the browser is open.
async function callTimer(what) {
  const area = chrome.storage.session || chrome.storage.local;
  const start = (await area.get('sh_timer')).sh_timer || 0;
  if (what === 'start') { await area.set({ sh_timer: Date.now() }); updateBadge(); return 0; }
  const ms = start ? Date.now() - start : 0;
  if (what === 'stop') { await area.remove('sh_timer'); updateBadge(); }
  return ms;
}

// [[%remind(4 hours|Call Dan back)]]: a notification later that opens the ticket again.
async function reminders() {
  return ((await chrome.storage.local.get('sh_reminders')).sh_reminders || []).sort((a, b) => a.at - b.at);
}

async function addReminder(msg) {
  const list = await reminders();
  const id = store.uid();
  const at = Math.max(Date.now() + 60000, +msg.at || 0);
  list.push({ id, at, note: String(msg.note || '').slice(0, 300), url: String(msg.url || ''), number: String(msg.number || ''), title: String(msg.title || '').slice(0, 200) });
  await chrome.storage.local.set({ sh_reminders: list.slice(-100) });
  chrome.alarms.create('remind:' + id, { when: at });
}

async function removeReminder(id) {
  const list = (await reminders()).filter((r) => r.id !== id);
  await chrome.storage.local.set({ sh_reminders: list });
  chrome.alarms.clear('remind:' + id);
}

async function fireReminder(id) {
  const r = (await reminders()).find((x) => x.id === id);
  if (!r) return;
  const title = 'Follow up' + (r.number ? ': ' + r.number : '');
  const message = r.note || r.title || 'Time to check back on this ticket.';
  if (chrome.notifications) {
    chrome.notifications.create('remind:' + id, { type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon128.png'), title, message, priority: 2, requireInteraction: true });
  }
}

chrome.notifications && chrome.notifications.onClicked.addListener(async (nid) => {
  if (!nid.startsWith('remind:')) return;
  const id = nid.slice(7);
  const r = (await reminders()).find((x) => x.id === id);
  chrome.notifications.clear(nid);
  if (r && r.url) chrome.tabs.create({ url: r.url });
  removeReminder(id);
});
chrome.notifications && chrome.notifications.onClosed && chrome.notifications.onClosed.addListener((nid, byUser) => {
  if (byUser && nid.startsWith('remind:')) removeReminder(nid.slice(7));
});

/* ------------------------------------------------------- clipboard history */

// Your last 10 copies from web pages, kept only while the browser is open (session storage).
const session = chrome.storage.session || chrome.storage.local;
async function rememberClip(text) {
  const data = await store.load();
  if (!data.settings.clipHistory || !text.trim() || text.length > 20000) return;
  const list = ((await session.get('sh_clips')).sh_clips || []).filter((x) => x !== text);
  list.unshift(text);
  await session.set({ sh_clips: list.slice(0, 10) });
}
async function clipsList() { return (await session.get('sh_clips')).sh_clips || []; }
async function clipAt(n) {
  const i = Math.max(1, parseInt(n, 10) || 1);
  if (i === 1) return readClipboard();
  return (await clipsList())[i - 1] || '';
}

/* ---------------------------------------------------------------- counters */

function nextCounter(name, start) {
  let result = 0;
  return queue(async () => {
    const c = (await chrome.storage.local.get('sh_counters')).sh_counters || {};
    const key = name.toLowerCase();
    const n = c[key] != null ? c[key] : (parseInt(start, 10) || 1);
    c[key] = n + 1;
    result = n;
    await chrome.storage.local.set({ sh_counters: c });
  }).then(() => result);
}

/* ------------------------------------------------------------------- pause */

async function setPaused(minutes) {
  const until = minutes ? Date.now() + minutes * 60000 : 0;
  await chrome.storage.local.set({ sh_paused_until: until });
  updateBadge();
  if (until) chrome.alarms.create('unpause', { when: until });
  else chrome.alarms.clear('unpause');
}
async function isPaused() {
  const u = (await chrome.storage.local.get('sh_paused_until')).sh_paused_until || 0;
  return u > Date.now();
}

chrome.commands && chrome.commands.onCommand.addListener(async (cmd, tab) => {
  if (cmd === 'toggle-pause') {
    const paused = await isPaused();
    await setPaused(paused ? 0 : 60);
    return;
  }
  if (cmd === 'copy-ticket') {
    const [t] = tab ? [tab] : await chrome.tabs.query({ active: true, currentWindow: true });
    if (t) chrome.tabs.sendMessage(t.id, { type: 'copyTicket' }, { frameId: 0 }, () => void chrome.runtime.lastError);
    return;
  }
  if (cmd === 'text-tools') {
    const [t] = tab ? [tab] : await chrome.tabs.query({ active: true, currentWindow: true });
    if (t) chrome.tabs.sendMessage(t.id, { type: 'textTools' }, () => void chrome.runtime.lastError);
  }
});

/* ---------------------------------------------------------------- alarms */

function setupAlarms() {
  chrome.alarms.create('backup', { periodInMinutes: 60 * 6, delayInMinutes: 2 });
  chrome.alarms.create('packs', { periodInMinutes: 60 * 12, delayInMinutes: 3 });
}
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'backup') autoBackup(false);
  if (a.name === 'packs') checkPacks();
  if (a.name === 'unpause') updateBadge();
  if (a.name.startsWith('remind:')) fireReminder(a.name.slice(7));
});

/* ------------------------------------------------------- automatic backups */

function toDataUrl(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return 'data:application/json;base64,' + btoa(bin);
}

/** Saves a backup to Downloads/SnipHawk backups when one is due (or now). Keeps the last 8. */
async function autoBackup(force) {
  const data = await store.load();
  const every = data.settings.autoBackup;
  const info = (await chrome.storage.local.get('sh_backups')).sh_backups || { last: 0, ids: [] };
  const gap = every === 'daily' ? 864e5 : every === 'weekly' ? 7 * 864e5 : Infinity;
  if (!force && (every === 'off' || Date.now() - info.last < gap)) return { skipped: true };
  if (!chrome.downloads) return { error: 'Downloads are not available' };
  const payload = JSON.stringify({ app: 'SnipHawk', version: chrome.runtime.getManifest().version, exported: new Date().toISOString(), ...data }, null, 2);
  const url = typeof URL.createObjectURL === 'function' && typeof Blob === 'function'
    ? URL.createObjectURL(new Blob([payload], { type: 'application/json' }))
    : toDataUrl(payload);
  const stamp = core.formatDate(new Date(), 'YYYY-MM-DD');
  const id = await chrome.downloads.download({ url, filename: `SnipHawk backups/SnipHawk-backup-${stamp}.json`, conflictAction: 'overwrite', saveAs: false });
  info.last = Date.now();
  info.ids = [id, ...info.ids.filter((x) => x !== id)];
  for (const old of info.ids.slice(8)) {
    try { await chrome.downloads.removeFile(old); } catch (e) { /* already gone */ }
    try { await chrome.downloads.erase({ id: old }); } catch (e) { /* ignore */ }
  }
  info.ids = info.ids.slice(0, 8);
  await chrome.storage.local.set({ sh_backups: info });
  return { ok: true, file: `SnipHawk-backup-${stamp}.json` };
}

/* ------------------------------------------------------ SnipHawk Desktop */

/** Waits until a download has finished (or failed), up to 15 seconds. */
function downloadDone(id) {
  return new Promise((resolve) => {
    const stop = setTimeout(() => { chrome.downloads.onChanged.removeListener(on); resolve(false); }, 15000);
    function on(d) {
      if (d.id !== id || !d.state) return;
      if (d.state.current === 'complete' || d.state.current === 'interrupted') {
        clearTimeout(stop);
        chrome.downloads.onChanged.removeListener(on);
        resolve(d.state.current === 'complete');
      }
    }
    chrome.downloads.onChanged.addListener(on);
  });
}

let desktopBusy = null;

/**
 * Keeps Downloads/SnipHawk backups/SnipHawk-desktop.json up to date for SnipHawk Desktop (the Windows app),
 * quietly: the download bubble is hidden while it saves and the file is left out of the downloads list.
 */
async function writeDesktop(force) {
  while (desktopBusy) { try { await desktopBusy; } catch (e) { /* ignore */ } }
  const data = await store.load();
  if (!force && !data.settings.desktopSync) return { skipped: true };
  if (!chrome.downloads) return { error: 'Downloads are not available' };
  desktopBusy = (async () => {
    const payload = JSON.stringify({ app: 'SnipHawk', version: chrome.runtime.getManifest().version, exported: new Date().toISOString(), forDesktop: true, ...data });
    const url = typeof URL.createObjectURL === 'function' && typeof Blob === 'function'
      ? URL.createObjectURL(new Blob([payload], { type: 'application/json' }))
      : toDataUrl(payload);
    const quiet = !!chrome.downloads.setUiOptions;
    try { if (quiet) await chrome.downloads.setUiOptions({ enabled: false }); } catch (e) { /* not allowed here */ }
    try {
      const id = await chrome.downloads.download({ url, filename: 'SnipHawk backups/SnipHawk-desktop.json', conflictAction: 'overwrite', saveAs: false });
      const ok = await downloadDone(id);
      try { await chrome.downloads.erase({ id }); } catch (e) { /* ignore */ }
      if (!ok) return { error: 'The file couldn\'t be saved' };
      await chrome.storage.local.set({ sh_desktop_last: Date.now() });
      return { ok: true };
    } finally {
      try { if (quiet) await chrome.downloads.setUiOptions({ enabled: true }); } catch (e) { /* ignore */ }
    }
  })();
  try { return await desktopBusy; } finally { desktopBusy = null; }
}

/* --------------------------------------------------- packs you subscribe to */

/** Checks packs added by link for updates (all, or one folder). */
async function checkPacks(folderId) {
  const data = await store.load();
  const subs = data.folders.filter((f) => f.pack && f.pack.url && (!folderId || f.id === folderId));
  const results = [];
  for (const f of subs) {
    try {
      const res = await fetch(f.pack.url, { credentials: 'include', cache: 'no-store' });
      if (!res.ok) throw new Error('The link answered ' + res.status);
      const file = await res.json();
      if (!packs.isPack(file)) throw new Error('That link is not a SnipHawk pack');
      if (file.pack.id !== f.pack.id) throw new Error('That link now has a different pack');
      const r = packs.mergePack(data, file, { url: f.pack.url });
      results.push({ name: f.name, added: r.added, updated: r.updated, kept: r.kept });
    } catch (e) {
      f.pack = { ...f.pack, checked: Date.now(), error: String(e.message || e) };
      results.push({ name: f.name, error: f.pack.error });
    }
  }
  if (subs.length) await store.save(data, { revision: 'Before updating subscribed packs' });
  return { results };
}

/* ------------------------------------------------------ save a form as snippet */

async function openNewSnippet(body, title) {
  await chrome.storage.local.set({ sh_pending_new: { body: body || '', name: title || '', time: Date.now() } });
  chrome.tabs.create({ url: chrome.runtime.getURL('options.html#new') });
}

/* --------------------------------------------------------------- helpers */

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
