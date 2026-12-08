/*
 * SnipHawk snippet packs: merge a shared pack into your snippets. Used by the settings page
 * (adding a pack file) and the background (packs you subscribe to by link).
 * A snippet you changed yourself is never overwritten by an update.
 * © Bytehawk Studio
 */
(function (root) {
  'use strict';
  const SH = root.SH || (root.SH = {});
  const { core, store } = SH;

  const packSig = (x) => core.hash(JSON.stringify([x.name, x.body, x.html || '', x.variants || []]));

  /** Is this parsed JSON a pack file? */
  const isPack = (j) => !!(j && j.type === 'sniphawk-pack' && j.pack && Array.isArray(j.snippets));

  /**
   * Merges a pack into data (changed in place). opts: { url, lock }.
   * Returns { folder, added, updated, kept, clashes, isUpdate, sameVersion }.
   */
  function mergePack(data, file, opts = {}) {
    const p = file.pack || {};
    if (!p.id || !Array.isArray(file.snippets)) throw new Error('This pack file is incomplete.');
    let folder = data.folders.find((x) => x.pack && x.pack.id === p.id);
    const isUpdate = !!folder;
    const sameVersion = !!(folder && folder.pack.version >= (p.version || 1));
    if (!folder) {
      folder = { id: 'f_' + store.uid(), name: p.name || 'Snippet pack' };
      data.folders.push(folder);
    }
    const prev = folder.pack || {};
    folder.pack = {
      id: p.id, name: p.name, version: p.version || 1, author: p.author || '', updated: p.updated || '',
      mine: !!prev.mine, url: opts.url || prev.url || '', checked: Date.now(), error: '',
    };
    let added = 0;
    let updated = 0;
    let kept = 0;
    const clashes = [];
    for (const ps of file.snippets) {
      if (!ps || typeof ps.name !== 'string') continue;
      const incoming = store.normalize({ snippets: [ps] }).snippets[0];
      delete incoming.id;
      const sig = packSig(incoming);
      const existing = data.snippets.find((x) => x.pack && x.pack.id === p.id && x.pack.key === ps.key);
      if (!existing) {
        if (data.snippets.some((x) => x.name.toLowerCase() === incoming.name.toLowerCase())) clashes.push(incoming.name);
        const s = { ...incoming, id: store.uid(), folderId: folder.id, updated: Date.now(), pack: { id: p.id, key: ps.key, base: sig } };
        if (opts.lock) s.locked = true;
        data.snippets.push(s);
        added++;
      } else if (packSig(existing) === existing.pack.base) {
        if (existing.pack.base !== sig) {
          Object.assign(existing, { name: incoming.name, body: incoming.body, updated: Date.now() });
          ['html', 'variants', 'activeFrom', 'activeTo', 'activeYearly', 'note', 'tags'].forEach((k) => {
            if (incoming[k] !== undefined) existing[k] = incoming[k]; else delete existing[k];
          });
          existing.pack = { ...existing.pack, base: sig };
          updated++;
        }
      } else {
        kept++;
      }
    }
    return { folder, added, updated, kept, clashes, isUpdate, sameVersion };
  }

  /** A pack file for a folder (and the folders inside it). */
  function buildPack(data, folderId, info) {
    const ids = new Set([folderId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of data.folders) if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) { ids.add(f.id); grew = true; }
    }
    const list = data.snippets.filter((x) => ids.has(x.folderId));
    return {
      app: 'SnipHawk', type: 'sniphawk-pack', pack: info,
      snippets: list.map((x) => {
        const o = { key: x.pack && x.pack.key ? x.pack.key : x.id, name: x.name, body: x.body };
        ['html', 'variants', 'activeFrom', 'activeTo', 'activeYearly', 'note', 'tags'].forEach((k) => { if (x[k] !== undefined) o[k] = x[k]; });
        return o;
      }),
    };
  }

  SH.packs = { mergePack, buildPack, isPack, packSig };
})(typeof globalThis !== 'undefined' ? globalThis : this);
