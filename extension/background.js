/*
 * SnipHawk background: right-click menu, address bar ("sh" keyword), clipboard reading.
 * © Bytehawk Studio
 */
// Chrome/Edge load the libraries here; Firefox lists them in manifest background.scripts.
if (typeof importScripts === 'function') importScripts('lib/extras.js', 'lib/core.js', 'lib/store.js', 'lib/packs.js');
const MAIL_PAGES = ['https://outlook.office.com/*', 'https://outlook.office365.com/*', 'https://outlook.live.com/*', 'https://outlook.cloud.microsoft/*', 'https://teams.microsoft.com/*', 'https://teams.live.com/*', 'https://teams.cloud.microsoft/*'];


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
  if (msg.type === 'expanded') { logExpansion(msg); return; }
  if (msg.type === 'claudeSave') {
    chrome.storage.local.set({ sh_pending_new: { body: String(msg.body || ''), html: String(msg.html || ''), template: !!msg.template, from: 'Claude', time: Date.now() } })
      .then(() => chrome.tabs.create({ url: chrome.runtime.getURL('options.html#new') }));
    return;
  }
  if (msg.type === 'claudeAsk' && msg.text) {
    chrome.storage.local.set({ sh_claude_ask: { text: String(msg.text).slice(0, 20000), time: Date.now() } }).then(() => chrome.tabs.create({ url: 'https://claude.ai/new' }));
    return;
  }
  if (msg.type === 'snSeen' && msg.t && msg.t.number) { seenTicket(msg.t); return; }
  if (msg.type === 'typo') { recordTypo(); return; }
  if (msg.type === 'phrases' && Array.isArray(msg.list)) { recordPhrases(msg.list); return; }
  if (msg.type === 'suggestionsSeen') { markSuggestionsSeen(); return; }
  if (msg.type === 'copied' && typeof msg.text === 'string') { rememberClip(msg.text); return; }
  if (msg.type === 'snRecord' && Array.isArray(msg.keys) && msg.fields) { rememberRecord(msg.keys, msg.fields, msg.labels, msg.order); return; }
  if (msg.type === 'snFields') { recordFor(msg).then((rec) => reply(rec ? { fields: rec.fields, labels: rec.labels || {}, order: rec.order || [] } : { fields: {} }), () => reply({ fields: {} })); return true; }
  if (msg.type === 'timer') { callTimer(msg.what).then((ms) => reply({ ms }), () => reply({ ms: 0 })); return true; }
  if (msg.type === 'remind') { addReminder(msg).then(() => reply({ ok: true }), () => reply({ ok: false })); return true; }
  if (msg.type === 'reminders') { reminders().then((list) => reply({ list }), () => reply({ list: [] })); return true; }
  if (msg.type === 'removeReminder') { removeReminder(msg.id).then(() => reply({ ok: true })); return true; }
  if (msg.type === 'snField') { recordFieldFor(msg).then(reply, () => reply({ value: '', found: false })); return true; }
  if (msg.type === 'clipAt') { clipAt(msg.n).then((text) => reply({ text })); return true; }
  if (msg.type === 'clips') { clipsList().then((list) => reply({ list })); return true; }
  if (msg.type === 'pinClip' && typeof msg.text === 'string') { pinClip(msg.text).then(() => reply({ ok: true })); return true; }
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
  if (msg.type === 'openUrl' && /^https?:\/\//i.test(String(msg.url || ''))) { chrome.tabs.create({ url: msg.url }); return; }
  if (msg.type === 'thStatus') { thStatus().then(reply, (e) => reply({ state: 'error', message: String(e.message || e) })); return true; }
  if (msg.type === 'thLink') { thLink().then(reply, (e) => reply({ state: 'error', message: String(e.message || e) })); return true; }
  if (msg.type === 'thUnlink') { chrome.storage.local.remove('sh_taskhawk').then(() => reply({ ok: true })); return true; }
  if (msg.type === 'thTask') { thAddTask(msg.task || {}).then(reply, (e) => reply({ error: String(e.message || e) })); return true; }
  if (msg.type === 'thAll') { thAll(msg.query || {}).then(reply, (e) => reply({ error: String(e.message || e), list: [] })); return true; }
  if (msg.type === 'thEdit') { thEdit(String(msg.id || ''), msg.body || {}).then(reply, (e) => reply({ error: String(e.message || e) })); return true; }
  if (msg.type === 'thReport') { thReport(msg.days).then(reply, (e) => reply({ error: String(e.message || e) })); return true; }
  if (msg.type === 'thTemplates') { thTemplates().then(reply, (e) => reply({ error: String(e.message || e), list: [] })); return true; }
  if (msg.type === 'thApply') { thApply(msg.body || {}).then(reply, (e) => reply({ error: String(e.message || e) })); return true; }
  if (msg.type === 'thComplete') { thComplete(String(msg.label || '')).then(reply, (e) => reply({ error: String(e.message || e) })); return true; }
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
  chrome.contextMenus.create({ id: 'pin-selection', title: 'SnipHawk: pin this (keep it handy to paste)', contexts: ['selection'] });
  chrome.contextMenus.create({ id: 'ask-claude', title: 'SnipHawk: ask Claude…', contexts: ['page', 'editable', 'frame', 'selection'] });
  chrome.contextMenus.create({ id: 'paste-plain', title: 'SnipHawk: paste as plain text', contexts: ['editable'] });
  chrome.contextMenus.create({ id: 'drafts', title: 'SnipHawk: get back text I typed…', contexts: ['editable'] });
  if (chrome.sidePanel || (globalThis.browser && browser.sidebarAction)) chrome.contextMenus.create({ id: 'side-panel', title: 'SnipHawk: open the side panel', contexts: ['page', 'editable', 'frame', 'selection'] });
  chrome.contextMenus.create({ id: 'text-tools', title: 'SnipHawk: text tools (change case, tidy, bullets…)', contexts: ['selection', 'editable'] });
  chrome.contextMenus.create({ id: 'save-form', title: 'SnipHawk: save this form as a snippet', contexts: ['page', 'editable', 'frame'] });
  chrome.contextMenus.create({ id: 'ticket-task', title: 'SnipHawk: add this ticket to TaskHawk', contexts: ['page', 'frame'], documentUrlPatterns: ['*://*.service-now.com/*', '*://*.servicenow.com/*'] });
  chrome.contextMenus.create({ id: 'copy-ticket', title: 'SnipHawk: copy ticket summary', contexts: ['page', 'frame'], documentUrlPatterns: ['*://*.service-now.com/*', '*://*.servicenow.com/*'] });
  chrome.contextMenus.create({ id: 'copy-fields', title: 'SnipHawk: copy ticket fields…', contexts: ['page', 'frame'], documentUrlPatterns: ['*://*.service-now.com/*', '*://*.servicenow.com/*'] });
  // 1.9: a TaskHawk task from an email or a Teams message, linking back to it
  chrome.contextMenus.create({ id: 'mail-task', title: 'SnipHawk: make a TaskHawk task from this', contexts: ['page', 'selection', 'link', 'frame'], documentUrlPatterns: MAIL_PAGES });
  chrome.contextMenus.create({ id: 'pause', title: (await isPaused()) ? 'SnipHawk: turn back on' : 'SnipHawk: pause for an hour', contexts: ['page', 'editable', 'frame'] });
  chrome.contextMenus.create({ id: 'block-site', title: 'SnipHawk: turn off on this site', contexts: ['page', 'frame'] });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const id = String(info.menuItemId);
  if (id === 'mail-task' && tab) { chrome.tabs.sendMessage(tab.id, { type: 'mailTask', selection: info.selectionText || '', link: info.linkUrl || '' }, { frameId: 0 }, () => void chrome.runtime.lastError); return; }
  if (id === 'ticket-task' && tab) { chrome.tabs.sendMessage(tab.id, { type: 'ticketTask' }, { frameId: 0 }, () => void chrome.runtime.lastError); return; }
  if (id === 'pin-selection' && info.selectionText) { await pinClip(info.selectionText); if (tab) chrome.tabs.sendMessage(tab.id, { type: 'note', text: 'Pinned. Find it in the picker under # and in the toolbar button.' }, { frameId: 0 }, () => void chrome.runtime.lastError); return; }
  if (id === 'ask-claude' && tab) { chrome.tabs.sendMessage(tab.id, { type: 'askClaude' }, { frameId: 0 }, () => void chrome.runtime.lastError); return; }
  if (id === 'paste-plain' && tab) { chrome.tabs.sendMessage(tab.id, { type: 'pastePlain' }, { frameId: info.frameId || 0 }, () => void chrome.runtime.lastError); return; }
  if (id === 'drafts' && tab) { chrome.tabs.sendMessage(tab.id, { type: 'drafts' }, { frameId: info.frameId || 0 }, () => void chrome.runtime.lastError); return; }
  if (id === 'side-panel' && tab) { openSidePanel(tab); return; }
  if (id === 'copy-fields' && tab) { chrome.tabs.sendMessage(tab.id, { type: 'copyFields' }, { frameId: 0 }, () => void chrome.runtime.lastError); return; }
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

/** "go pto" → the go link's address (Tools → Go links), or null. */
function goLinkFor(text, settings) {
  const m = String(text).trim().match(/^go\s+(\S+)(?:\s+(.*))?$/i);
  if (!m) return null;
  const hit = (settings.goLinks || []).find(([n]) => n.toLowerCase() === m[1].toLowerCase());
  if (!hit) return null;
  // A go link with %s in it takes the rest of the text: "go jira ABC-12" → …/browse/ABC-12
  return hit[1].includes('%s') ? hit[1].split('%s').join(encodeURIComponent(m[2] || '')) : hit[1];
}

chrome.omnibox.onInputChanged.addListener(async (text, suggest) => {
  const data = await store.load();
  const go = String(text).trim().match(/^go(?:\s+(\S*))?$/i);
  if (go) {
    const w = (go[1] || '').toLowerCase();
    const links = (data.settings.goLinks || []).filter(([n]) => !w || n.toLowerCase().startsWith(w)).slice(0, 6);
    suggest(links.map(([n, u]) => ({ content: 'go ' + n, description: `<match>go ${xml(n)}</match> <url>${xml(u)}</url>` })));
    return;
  }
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
  const go = goLinkFor(text, data.settings);
  if (go) {
    if (disposition === 'currentTab') chrome.tabs.update({ url: go });
    else chrome.tabs.create({ url: go, active: disposition === 'newForegroundTab' });
    return;
  }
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

/* --------------------------------------------------- recent ServiceNow tickets */

// Tickets you opened (and when you last typed in them), on this computer: Recent tickets in the toolbar
// button, "same caller" on the SnipHawk bar, and the end-of-day list.
let seenQueue = Promise.resolve();
function seenTicket(t) {
  seenQueue = seenQueue.then(async () => {
    const list = (await chrome.storage.local.get('sh_recent_tickets')).sh_recent_tickets || [];
    const i = list.findIndex((x) => x.number === t.number);
    const old = i >= 0 ? list.splice(i, 1)[0] : {};
    const now = Date.now();
    const rec = { ...old, number: t.number, short: t.short || old.short || '', who: t.who || old.who || '', state: t.state || old.state || '', url: t.url || old.url || '', seenAt: now };
    if (t.worked) rec.workedAt = now;
    list.unshift(rec);
    await chrome.storage.local.set({ sh_recent_tickets: list.filter((x) => now - x.seenAt < 30 * 864e5).slice(0, 80) });
  }).catch(() => {});
}

/* -------------------------------------------------------------- side panel */

// Chrome and Edge: the side panel; Firefox: the sidebar. Both show the toolbar page in panel mode.
function openSidePanel(tab) {
  try {
    if (chrome.sidePanel && chrome.sidePanel.open) return chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
    if (globalThis.browser && browser.sidebarAction) return browser.sidebarAction.open().catch(() => {});
  } catch (e) { /* not available */ }
  return null;
}

/* -------------------------------------------------------- recent expansions */

// The last 20 expansions, on this computer only (Tools → Recent expansions, and the toolbar popup).
let expQueue = Promise.resolve();
function logExpansion(msg) {
  expQueue = expQueue.then(async () => {
    const list = (await chrome.storage.local.get('sh_expansions')).sh_expansions || [];
    list.unshift({ id: String(msg.id || ''), name: String(msg.name || ''), site: String(msg.site || ''), text: String(msg.text || ''), time: Date.now() });
    await chrome.storage.local.set({ sh_expansions: list.slice(0, 20) });
  }).catch(() => {});
}

/* ------------------------------------------ ServiceNow tickets for the email window */

// While you're on a ServiceNow ticket, its fields are kept (only while the browser is open) so that
// "⋯ → Email" can fill in [[%field(Caller|first)]] and friends: the email window doesn't show them.
const SN_KEY = 'sh_sn_records';
async function rememberRecord(keys, fields, labels, order) {
  const store_ = chrome.storage.session || chrome.storage.local;
  const list = (await store_.get(SN_KEY))[SN_KEY] || [];
  const ks = keys.map((k) => String(k).toLowerCase()).slice(0, 6);
  const i = list.findIndex((r) => r.keys.some((k) => ks.includes(k)));
  const old = i >= 0 ? list.splice(i, 1)[0] : { keys: [], fields: {} };
  const rec = { keys: [...new Set([...ks, ...old.keys])].slice(0, 8), fields: { ...old.fields, ...fields }, labels: { ...(old.labels || {}), ...(labels || {}) }, order: Array.isArray(order) && order.length ? order : (old.order || []), time: Date.now() };
  list.unshift(rec);
  await store_.set({ [SN_KEY]: list.slice(0, 40) });
}

/** The saved ticket for these ids/numbers. */
async function recordFor(msg) {
  const store_ = chrome.storage.session || chrome.storage.local;
  const list = (await store_.get(SN_KEY))[SN_KEY] || [];
  const ks = (msg.keys || []).map((k) => String(k).toLowerCase());
  let rec = list.find((r) => r.keys.some((k) => ks.includes(k)));
  // An email window with no ticket number or id at all: use the ticket you were just on (last 30 minutes).
  if (!rec && msg.email && !ks.length && list[0] && Date.now() - list[0].time < 30 * 60000) rec = list[0];
  return rec || null;
}

async function recordFieldFor(msg) {
  const rec = await recordFor(msg);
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

/* --------------------------------------------------------------- TaskHawk */

// TaskHawk (the to-do app) on this PC: its linked-apps server listens on localhost (port 47812 or one of the next
// few). SnipHawk links once (TaskHawk asks you to allow it, and to let SnipHawk see your tasks), then can add tasks,
// read a ticket's tasks and tick them off. Nothing leaves your PC.
const TH_PORTS = [47812, 47813, 47814, 47815, 47816, 47817, 47818, 47819];

async function thSaved() { return (await chrome.storage.local.get('sh_taskhawk')).sh_taskhawk || {}; }

async function thFind(prefer) {
  const ports = prefer ? [prefer, ...TH_PORTS.filter((p) => p !== prefer)] : TH_PORTS;
  const saved = await thSaved();
  for (const port of ports) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 1200);
      const res = await fetch(`http://127.0.0.1:${port}/link/hello`, { signal: ctl.signal, headers: saved.token ? { Authorization: 'Bearer ' + saved.token } : {} });
      clearTimeout(t);
      if (res.ok) {
        const hello = await res.json();
        if (hello.app === 'TaskHawk') return { port, hello };
      }
    } catch (e) { /* next port */ }
  }
  return null;
}

async function thCall(method, path, body) {
  const saved = await thSaved();
  if (!saved.token) throw Object.assign(new Error('SnipHawk isn\'t linked with TaskHawk yet (Settings → TaskHawk).'), { code: 'not-linked' });
  let found = saved.port ? { port: saved.port } : await thFind();
  const go = async (port) => fetch(`http://127.0.0.1:${port}/link/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + saved.token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let res;
  try { res = await go(found.port); } catch (e) {
    found = await thFind();
    if (!found) throw Object.assign(new Error('TaskHawk isn\'t running on this PC.'), { code: 'no-taskhawk' });
    await chrome.storage.local.set({ sh_taskhawk: { ...saved, port: found.port } });
    res = await go(found.port);
  }
  let json = null;
  try { json = await res.json(); } catch (e) { json = null; }
  if (res.status === 401) throw Object.assign(new Error('TaskHawk doesn\'t know SnipHawk any more. Link again in Settings → TaskHawk.'), { code: 'not-linked' });
  return { status: res.status, body: json };
}

async function thStatus() {
  const saved = await thSaved();
  const found = await thFind(saved.port);
  if (!found) return { state: 'no-taskhawk', message: 'TaskHawk isn\'t running on this PC.' };
  if (found.hello.linking === false) return { state: 'off', message: 'Linking is turned off in TaskHawk › Settings › Linked apps.' };
  if (!saved.token || !found.hello.paired) return { state: 'not-linked', version: found.hello.version };
  return { state: 'linked', version: found.hello.version, seeAll: !!found.hello.see_all };
}

async function thLink() {
  const found = await thFind();
  if (!found) return { state: 'no-taskhawk', message: 'Open TaskHawk (1.5 or newer) on this PC, then try again.' };
  if (found.hello.linking === false) return { state: 'off', message: 'Turn on Settings › Linked apps in TaskHawk.' };
  const res = await fetch(`http://127.0.0.1:${found.port}/link/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app: 'SnipHawk', see_all: true }) });
  let json = null;
  try { json = await res.json(); } catch (e) { json = null; }
  if (res.status === 200 && json && json.token) {
    await chrome.storage.local.set({ sh_taskhawk: { port: found.port, token: json.token, linked: Date.now() } });
    return { state: 'linked', version: json.version, seeAll: !!json.see_all };
  }
  return { state: res.status === 403 ? 'refused' : 'error', message: (json && json.error) || 'TaskHawk answered ' + res.status };
}

const thLists = {};
async function thListId(name) {
  const n = String(name || 'SnipHawk').trim() || 'SnipHawk';
  if (thLists[n]) return thLists[n];
  const r = await thCall('POST', 'lists', { name: n });
  if (r.status === 200 && r.body && r.body.id) thLists[n] = r.body.id;
  return thLists[n] || '';
}

/** task: { id?, title, due (ms)?, dueDate ("YYYY-MM-DD")?, time ("HH:mm")?, reminder (ms)?, notes?, label?, url?, list?, completed? } */
async function thAddTask(task) {
  const data = await store.load();
  const id = String(task.id || ('sh:' + store.uid())).slice(0, 100);
  const pad = (n) => String(n).padStart(2, '0');
  const dstr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const body = { title: String(task.title || 'Task').slice(0, 500), completed: !!task.completed, create: true };
  body.list_id = await thListId(task.list || data.settings.thList);
  if (task.label) body.label = String(task.label).slice(0, 200);
  if (task.url && /^https:\/\//i.test(task.url)) body.url = task.url;
  if (task.notes) body.notes = String(task.notes).slice(0, 4000);
  if (task.dueDate) body.due_date = task.dueDate;
  if (task.due) {
    const d = new Date(task.due);
    body.due_date = dstr(d);
    if (task.time !== false && (d.getHours() || d.getMinutes())) body.due_time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  if (task.reminder) { const r = new Date(task.reminder); body.reminder = `${dstr(r)}T${pad(r.getHours())}:${pad(r.getMinutes())}`; }
  const r = await thCall('PUT', 'tasks/' + encodeURIComponent(id), body);
  if (r.status === 200 || r.status === 201) return { ok: true, id, created: r.status === 201, task: r.body };
  return { error: (r.body && r.body.error) || 'TaskHawk answered ' + r.status };
}

async function thAll(query) {
  const qs = new URLSearchParams();
  for (const k of ['label', 'due', 'done']) if (query[k]) qs.set(k, query[k]);
  const r = await thCall('GET', 'all' + (qs.toString() ? '?' + qs : ''));
  if (r.status === 403) return { error: (r.body && r.body.error) || 'SnipHawk can\'t see your tasks. Link again in Settings → TaskHawk.', list: [] };
  return { list: Array.isArray(r.body) ? r.body : [] };
}

async function thComplete(label) {
  if (!label) return { completed: 0 };
  const r = await thCall('POST', 'complete?label=' + encodeURIComponent(label));
  return r.status === 200 ? { completed: (r.body && r.body.completed) || 0 } : { error: (r.body && r.body.error) || 'TaskHawk answered ' + r.status };
}

/** 1.9: notes, ticking off and the timer on any task (TaskHawk 1.7+). body: { notes?, completed?, timer: 'start'|'stop' } */
async function thEdit(id, body) {
  if (!id) return { error: 'No task.' };
  const r = await thCall('PATCH', 'task/' + encodeURIComponent(id), body);
  if (r.status === 200) return { ok: true, task: r.body };
  if (r.status === 404 && !(r.body && r.body.error)) return { error: 'Update TaskHawk to 1.7 or newer for this.' };
  return { error: (r.body && r.body.error) || 'TaskHawk answered ' + r.status };
}

/** The weekly report from TaskHawk (tickets closed, still open, time worked). */
async function thReport(days) {
  const r = await thCall('GET', 'report' + (days ? '?days=' + encodeURIComponent(days) : ''));
  if (r.status === 200 && r.body) return { text: String(r.body.text || '') };
  return { error: r.status === 404 ? 'Update TaskHawk to 1.7 or newer for the weekly report.' : (r.body && r.body.error) || 'TaskHawk answered ' + r.status };
}

/** TaskHawk's checklist templates: [{ name, tasks }]. */
async function thTemplates() {
  const r = await thCall('GET', 'templates');
  return { list: r.status === 200 && Array.isArray(r.body) ? r.body : [] };
}

/** A new list from a TaskHawk template. body: { name, list?, start ("YYYY-MM-DD")?, label?, url? } */
async function thApply(body) {
  const r = await thCall('POST', 'templates/apply', body);
  if (r.status === 200 && r.body) return { ok: true, ...r.body };
  return { error: (r.body && r.body.error) || 'TaskHawk answered ' + r.status };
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
  // Also a TaskHawk task (due then, with a reminder), when SnipHawk is linked with it
  const data = await store.load();
  if (data.settings.thReminders !== false && (await thSaved()).token) {
    thAddTask({ id: 'sh:remind:' + id, title: (msg.number ? msg.number + ': ' : '') + (msg.note || 'Follow up'), due: at, reminder: at, label: msg.number || '', url: msg.url, notes: msg.title || '' }).catch(() => {});
  }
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

/** Pinned clips: kept until you unpin them (on this computer). */
async function pinClip(text) {
  const t = String(text).slice(0, 20000);
  if (!t.trim()) return;
  const pins = ((await chrome.storage.local.get('sh_pins')).sh_pins || []).filter((p) => p.text !== t);
  pins.unshift({ text: t, time: Date.now() });
  await chrome.storage.local.set({ sh_pins: pins.slice(0, 30) });
}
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
  if (cmd === 'ticket-task') {
    const [t] = tab ? [tab] : await chrome.tabs.query({ active: true, currentWindow: true });
    if (t) chrome.tabs.sendMessage(t.id, { type: 'ticketTask' }, { frameId: 0 }, () => void chrome.runtime.lastError);
    return;
  }
  if (/^sn-/.test(cmd)) {
    const [t] = tab ? [tab] : await chrome.tabs.query({ active: true, currentWindow: true });
    if (t) chrome.tabs.sendMessage(t.id, { type: 'snCmd', what: cmd.slice(3) }, { frameId: 0 }, () => void chrome.runtime.lastError);
    return;
  }
  if (cmd === 'paste-plain' || cmd === 'drafts') {
    const [t] = tab ? [tab] : await chrome.tabs.query({ active: true, currentWindow: true });
    if (t) chrome.tabs.sendMessage(t.id, { type: cmd === 'paste-plain' ? 'pastePlain' : 'drafts' }, () => void chrome.runtime.lastError);
    return;
  }
  if (cmd === 'side-panel') { const [t] = tab ? [tab] : await chrome.tabs.query({ active: true, currentWindow: true }); if (t) openSidePanel(t); return; }
  if (cmd === 'copy-fields') {
    const [t] = tab ? [tab] : await chrome.tabs.query({ active: true, currentWindow: true });
    if (t) chrome.tabs.sendMessage(t.id, { type: 'copyFields' }, { frameId: 0 }, () => void chrome.runtime.lastError);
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
