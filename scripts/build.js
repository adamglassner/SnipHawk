#!/usr/bin/env node
/*
 * Builds SnipHawk for each browser from the one source folder (extension/):
 *   dist/SnipHawk-<version>.zip          Chrome and Edge (Manifest V3 service worker)
 *   dist/SnipHawk-<version>-firefox.zip  Firefox (background scripts, options_ui, add-on id)
 * Run: node scripts/build.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const src = path.join(root, 'extension');
const dist = path.join(root, 'dist');
const manifest = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));
const version = manifest.version;

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

function copyTree(from, to, skip = []) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    if (skip.includes(name)) continue;
    const a = path.join(from, name);
    const b = path.join(to, name);
    if (fs.statSync(a).isDirectory()) copyTree(a, b, skip);
    else fs.copyFileSync(a, b);
  }
}

function zip(dir, out) {
  execFileSync('zip', ['-r', '-X', '-q', out, '.'], { cwd: dir });
}

/* Chrome / Edge: the source as is. */
const chromeDir = path.join(dist, 'chrome');
copyTree(src, chromeDir);
zip(chromeDir, path.join(dist, `SnipHawk-${version}.zip`));

/* Firefox */
const ffDir = path.join(dist, 'firefox');
copyTree(src, ffDir, ['offscreen.html', 'offscreen.js']);
const ff = JSON.parse(JSON.stringify(manifest));
ff.background = { scripts: ['lib/extras.js', 'lib/core.js', 'lib/store.js', 'lib/packs.js', 'background.js'] };
ff.permissions = ff.permissions.filter((p) => p !== 'offscreen' && p !== 'downloads.ui' && p !== 'sidePanel');
delete ff.side_panel;
ff.sidebar_action = { default_panel: 'popup.html?panel=1', default_title: 'SnipHawk', default_icon: ff.icons, open_at_install: false };
ff.content_scripts.forEach((cs) => { delete cs.match_origin_as_fallback; }); // Chrome-only key
ff.host_permissions = ['<all_urls>'];
delete ff.options_page;
ff.options_ui = { page: 'options.html', open_in_tab: true };
ff.browser_specific_settings = {
  gecko: {
    id: 'sniphawk@bytehawk.studio',
    strict_min_version: '128.0',
    data_collection_permissions: { required: ['none'] },
  },
};
fs.writeFileSync(path.join(ffDir, 'manifest.json'), JSON.stringify(ff, null, 2) + '\n');
zip(ffDir, path.join(dist, `SnipHawk-${version}-firefox.zip`));

console.log(`Built SnipHawk ${version}:`);
for (const f of fs.readdirSync(dist).filter((f) => f.endsWith('.zip'))) {
  console.log('  dist/' + f, (fs.statSync(path.join(dist, f)).size / 1024).toFixed(1) + ' KB');
}
