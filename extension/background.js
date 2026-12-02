/*
 * SnipHawk background: right-click menu, address bar ("sh" keyword), clipboard reading.
 * © Bytehawk Studio
 */
// Chrome/Edge load the libraries here; Firefox lists them in manifest background.scripts.
if (typeof importScripts === 'function') importScripts('lib/core.js', 'lib/store.js');

const { core, store } = self.SH;
const MENU_LIMIT = 60;

/* ------------------------------------------------------------- install */

chrome.runtime.onInstalled.addListener(async (details) => {
  await store.load(); // creates the starter snippets on first run
  buildMenus();
  injectIntoOpenTabs();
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

chrome.runtime.onStartup.addListener(() => { buildMenus(); updateBadge(); });
store.onChange(debounce(buildMenus, 400));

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

function recordUse(id, saved) {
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
  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
    await chrome.action.setBadgeText({ text: n ? String(n) : '' });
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
  if (msg.type === 'stat') { recordUse(String(msg.id), msg.saved); return; }
  if (msg.type === 'typo') { recordTypo(); return; }
  if (msg.type === 'phrases' && Array.isArray(msg.list)) { recordPhrases(msg.list); return; }
  if (msg.type === 'suggestionsSeen') { markSuggestionsSeen(); return; }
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
    const preview = core.humanize(s.body, lookup).slice(0, 40);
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
  chrome.contextMenus.create({ id: 'block-site', title: 'SnipHawk: turn off on this site', contexts: ['page', 'frame'] });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const id = String(info.menuItemId);
  if (id.startsWith('snip:')) {
    if (!tab) return;
    chrome.tabs.sendMessage(tab.id, { type: 'insertSnippet', id: id.slice(5) }, { frameId: info.frameId || 0 }, () => void chrome.runtime.lastError);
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

/* --------------------------------------------------------------- helpers */

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
