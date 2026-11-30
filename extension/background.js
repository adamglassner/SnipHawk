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

chrome.runtime.onStartup.addListener(buildMenus);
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

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg) return;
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
