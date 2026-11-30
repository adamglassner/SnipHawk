/*
 * SnipHawk rich text: cleans snippet HTML (keeps fonts, sizes, colors, bold, links, images,
 * tables and layout; removes scripts and anything unsafe) and converts between HTML and text.
 * Needs DOMParser, so it loads in pages and content scripts (not the Chrome service worker).
 * © Bytehawk Studio
 */
(function (root) {
  'use strict';
  const SH = root.SH || (root.SH = {});

  const KEEP = new Set(('a b strong i em u s strike del ins sub sup span font div p br hr ul ol li blockquote ' +
    'h1 h2 h3 h4 h5 h6 pre code table thead tbody tfoot tr td th caption colgroup col img center small big mark abbr cite q tt kbd')
    .split(' '));
  const DROP = new Set(('script style iframe frame frameset object embed applet link meta base title head svg math ' +
    'form input button textarea select option noscript template audio video source track canvas dialog').split(' '));
  const ATTRS = new Set(['style', 'href', 'src', 'alt', 'title', 'width', 'height', 'align', 'valign', 'color', 'face',
    'size', 'colspan', 'rowspan', 'cellpadding', 'cellspacing', 'border', 'bgcolor', 'target', 'dir', 'start', 'type']);

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function safeUrl(url, forImage) {
    const u = String(url).trim();
    if (/^(https?:|mailto:|tel:)/i.test(u)) return u;
    if (forImage && /^data:image\/(png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/=\s]+$/i.test(u)) return u;
    if (!forImage && /^#/.test(u)) return u;
    return null;
  }

  function cleanStyle(style) {
    return String(style)
      .split(';')
      .map((d) => d.trim())
      .filter((d) => d && !/expression\s*\(|javascript:|behavior\s*:|-moz-binding|url\s*\(/i.test(d))
      .filter((d) => !/^mso-/i.test(d))
      .join('; ');
  }

  /** Returns safe HTML: allowed tags and attributes only, no scripts, events or javascript: links. */
  function sanitize(html) {
    if (!html) return '';
    const doc = new DOMParser().parseFromString('<body>' + html + '</body>', 'text/html');
    const body = doc.body;

    const walk = (node) => {
      for (const child of [...node.childNodes]) {
        if (child.nodeType === 8) { child.remove(); continue; }           // comments (Office conditionals)
        if (child.nodeType !== 1) continue;
        const tag = child.tagName.toLowerCase().replace(/^o:/, 'o-');
        if (DROP.has(tag) || tag.includes(':') || tag.startsWith('o-')) {
          // Office tags like <o:p> carry nothing visible.
          if (tag.startsWith('o-') || tag.includes(':')) child.replaceWith(...child.childNodes);
          else child.remove();
          continue;
        }
        walk(child);
        if (!KEEP.has(tag)) { child.replaceWith(...child.childNodes); continue; }
        for (const a of [...child.attributes]) {
          const name = a.name.toLowerCase();
          if (!ATTRS.has(name)) { child.removeAttribute(a.name); continue; }
          if (name === 'href') {
            const ok = safeUrl(a.value, false);
            if (ok) child.setAttribute('href', ok); else child.removeAttribute('href');
          } else if (name === 'src') {
            const ok = tag === 'img' ? safeUrl(a.value, true) : null;
            if (ok) child.setAttribute('src', ok); else child.removeAttribute('src');
          } else if (name === 'style') {
            const st = cleanStyle(a.value);
            if (st) child.setAttribute('style', st); else child.removeAttribute('style');
          } else if (name === 'target') {
            child.setAttribute('target', '_blank');
          }
        }
        if (tag === 'a' && child.hasAttribute('href')) child.setAttribute('rel', 'noopener noreferrer');
        if (tag === 'img' && !child.hasAttribute('src')) child.remove();
      }
    };
    walk(body);
    return body.innerHTML.trim();
  }

  const BLOCKS = new Set(['P', 'DIV', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'TABLE', 'UL', 'OL', 'HR', 'CENTER']);

  /** Plain-text version of HTML, with line breaks where the HTML has them. */
  function htmlToText(html) {
    if (!html) return '';
    const doc = new DOMParser().parseFromString('<body>' + html + '</body>', 'text/html');
    let out = '';
    const walk = (node) => {
      for (const c of node.childNodes) {
        if (c.nodeType === 3) { out += c.data.replace(/[ \t\r\n]+/g, ' '); continue; }
        if (c.nodeType !== 1) continue;
        const t = c.tagName;
        if (t === 'BR') { out += '\n'; continue; }
        if (t === 'IMG') { const alt = c.getAttribute('alt'); if (alt) out += alt; continue; }
        const block = BLOCKS.has(t);
        if (block && out && !out.endsWith('\n')) out += '\n';
        if (t === 'LI') out += '• ';
        if (t === 'TD' || t === 'TH') { if (out && !/[\n\t]$/.test(out)) out += '\t'; }
        walk(c);
        if (block && !out.endsWith('\n')) out += '\n';
      }
    };
    walk(doc.body);
    return out.replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  /** HTML for plain text (escaped, line breaks kept). */
  function textToHtml(text) {
    return esc(text).replace(/\r?\n/g, '<br>');
  }

  /** True if the HTML has formatting that plain text would lose. */
  function hasFormatting(html) {
    return /<(?!br\b|\/?div\b|\/?p\b)[a-z]/i.test(html || '') || /style=/i.test(html || '');
  }

  SH.rich = { sanitize, htmlToText, textToHtml, hasFormatting, escape: esc };
})(typeof globalThis !== 'undefined' ? globalThis : this);
