/*
 * SnipHawk spreadsheet reading: .xlsx (Excel), .csv and .tsv files, plus text pasted from Excel.
 * The .xlsx reader unzips with the browser's own DecompressionStream; nothing is uploaded.
 * © Bytehawk Studio
 */
(function (root) {
  'use strict';
  const SH = root.SH || (root.SH = {});

  /** Rows (arrays of strings) from CSV or tab-separated text. */
  function parseDelimited(text) {
    const t = String(text).replace(/^﻿/, '');
    const firstLine = t.split(/\r?\n/)[0] || '';
    const delim = (firstLine.match(/\t/g) || []).length > (firstLine.match(/,/g) || []).length ? '\t'
      : (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (quoted) {
        if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
        else cell += ch;
      } else if (ch === '"' && cell === '') quoted = true;
      else if (ch === delim) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && t[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
  }

  /** Files inside a zip (only what's needed for .xlsx). */
  async function unzip(buf) {
    const dv = new DataView(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('That file isn\'t a valid Excel (.xlsx) file.');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const files = {};
    const dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = dec.decode(new Uint8Array(buf, p + 46, nameLen));
      p += 46 + nameLen + extraLen + commentLen;
      if (!/^xl\/(sharedStrings\.xml|worksheets\/sheet1\.xml|workbook\.xml)$/.test(name) && !/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
      const lNameLen = dv.getUint16(local + 26, true);
      const lExtraLen = dv.getUint16(local + 28, true);
      const data = new Uint8Array(buf, local + 30 + lNameLen + lExtraLen, csize);
      if (method === 0) files[name] = dec.decode(data);
      else if (method === 8) {
        const ds = new DecompressionStream('deflate-raw');
        const out = await new Response(new Blob([data]).stream().pipeThrough(ds)).arrayBuffer();
        files[name] = dec.decode(out);
      }
    }
    return files;
  }

  /** Rows from the first sheet of an .xlsx file. */
  async function parseXlsx(buf) {
    const files = await unzip(buf);
    const sheetName = files['xl/worksheets/sheet1.xml'] ? 'xl/worksheets/sheet1.xml' : Object.keys(files).find((k) => /sheet\d+\.xml$/.test(k));
    if (!sheetName) throw new Error('No sheet was found in that Excel file.');
    const parse = (xml) => new DOMParser().parseFromString(xml, 'application/xml');
    const shared = files['xl/sharedStrings.xml']
      ? [...parse(files['xl/sharedStrings.xml']).getElementsByTagName('si')].map((si) => [...si.getElementsByTagName('t')].map((t) => t.textContent).join(''))
      : [];
    const sheet = parse(files[sheetName]);
    const rows = [];
    const colIndex = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
    for (const r of sheet.getElementsByTagName('row')) {
      const row = [];
      for (const c of r.getElementsByTagName('c')) {
        const ref = c.getAttribute('r') || '';
        const i = ref ? colIndex(ref) : row.length;
        const type = c.getAttribute('t');
        const v = c.getElementsByTagName('v')[0];
        let val = '';
        if (type === 's' && v) val = shared[+v.textContent] || '';
        else if (type === 'inlineStr') val = [...c.getElementsByTagName('t')].map((t) => t.textContent).join('');
        else if (v) val = v.textContent;
        while (row.length < i) row.push('');
        row[i] = val;
      }
      rows.push(row);
    }
    return rows.filter((r) => r.some((x) => String(x || '').trim() !== ''));
  }

  /** Reads a picked file into rows. */
  async function readSheetFile(file) {
    if (/\.xlsx$/i.test(file.name)) return parseXlsx(await file.arrayBuffer());
    return parseDelimited(await file.text());
  }

  /**
   * Turns rows into snippets. A header row is recognized (abbreviation/name/shortcut, text/body/expansion,
   * folder/category, tags, note/description); without one, column A is the abbreviation and B the text.
   */
  function rowsToSnippets(rows) {
    if (!rows.length) return [];
    const head = rows[0].map((h) => String(h || '').trim().toLowerCase());
    const find = (...names) => head.findIndex((h) => names.some((n) => h === n || h.startsWith(n)));
    let cols = { name: find('abbreviation', 'abbrev', 'shortcut', 'trigger', 'name', 'keyword', 'snippet name'), body: find('text', 'body', 'expansion', 'content', 'snippet', 'phrase', 'value'),
      folder: find('folder', 'category', 'group'), tags: find('tags', 'tag'), note: find('note', 'notes', 'description', 'comment') };
    let start = 1;
    if (cols.name < 0 || cols.body < 0) { cols = { name: 0, body: 1, folder: -1, tags: -1, note: -1 }; start = 0; }
    const out = [];
    for (const r of rows.slice(start)) {
      const name = String(r[cols.name] || '').trim().replace(/\s+/g, '');
      const body = String(r[cols.body] || '').replace(/\r\n/g, '\n');
      if (!name || !body.trim()) continue;
      out.push({
        name, body,
        folder: cols.folder >= 0 ? String(r[cols.folder] || '').trim() : '',
        tags: cols.tags >= 0 ? String(r[cols.tags] || '').split(/[,;#]/).map((x) => x.trim().toLowerCase()).filter(Boolean) : [],
        note: cols.note >= 0 ? String(r[cols.note] || '').trim() : '',
      });
    }
    return out;
  }

  SH.sheet = { parseDelimited, parseXlsx, readSheetFile, rowsToSnippets };
})(typeof globalThis !== 'undefined' ? globalThis : this);
