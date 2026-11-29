/*
 * SnipHawk core: snippet expansion, macros, date formatting and the math evaluator.
 * Plain script (no modules) so it loads in content scripts, pages and the service worker.
 * © Bytehawk Studio
 */
(function (root) {
  'use strict';

  const SH = root.SH || (root.SH = {});

  /* ------------------------------------------------------------------ dates */

  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
    'August', 'September', 'October', 'November', 'December'];
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  const pad = (n, w = 2) => String(n).padStart(w, '0');

  function ordinal(n) {
    const s = n % 100;
    if (s >= 11 && s <= 13) return n + 'th';
    return n + ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  }

  const DATE_TOKEN = /\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|Mo|M|Do|DD|D|dddd|ddd|dd|HH|H|hh|h|mm|m|ss|s|A|a|Z/g;

  /** Formats a date with moment-style tokens. Text in [brackets] is kept as is. */
  function formatDate(date, format) {
    return String(format).replace(DATE_TOKEN, (tok, literal) => {
      if (literal !== undefined) return literal;
      const h = date.getHours();
      switch (tok) {
        case 'YYYY': return String(date.getFullYear());
        case 'YY': return pad(date.getFullYear() % 100);
        case 'MMMM': return MONTHS[date.getMonth()];
        case 'MMM': return MONTHS[date.getMonth()].slice(0, 3);
        case 'MM': return pad(date.getMonth() + 1);
        case 'Mo': return ordinal(date.getMonth() + 1);
        case 'M': return String(date.getMonth() + 1);
        case 'Do': return ordinal(date.getDate());
        case 'DD': return pad(date.getDate());
        case 'D': return String(date.getDate());
        case 'dddd': return DAYS[date.getDay()];
        case 'ddd': return DAYS[date.getDay()].slice(0, 3);
        case 'dd': return DAYS[date.getDay()].slice(0, 2);
        case 'HH': return pad(h);
        case 'H': return String(h);
        case 'hh': return pad(h % 12 || 12);
        case 'h': return String(h % 12 || 12);
        case 'mm': return pad(date.getMinutes());
        case 'm': return String(date.getMinutes());
        case 'ss': return pad(date.getSeconds());
        case 's': return String(date.getSeconds());
        case 'A': return h < 12 ? 'AM' : 'PM';
        case 'a': return h < 12 ? 'am' : 'pm';
        case 'Z': {
          const off = -date.getTimezoneOffset();
          const sign = off >= 0 ? '+' : '-';
          return sign + pad(Math.floor(Math.abs(off) / 60)) + ':' + pad(Math.abs(off) % 60);
        }
      }
      return tok;
    });
  }

  /**
   * Applies offsets like "+3d -2h +1w +1M -1y +30m +15s" to a copy of the date.
   * Units: s seconds, m minutes, h hours, d days, w weeks, M months, y years.
   */
  function shiftDate(date, offsets) {
    const d = new Date(date.getTime());
    const re = /([+-])\s*(\d+)\s*([smhdwMy])/g;
    let m;
    while ((m = re.exec(offsets || ''))) {
      const n = (m[1] === '-' ? -1 : 1) * parseInt(m[2], 10);
      switch (m[3]) {
        case 's': d.setSeconds(d.getSeconds() + n); break;
        case 'm': d.setMinutes(d.getMinutes() + n); break;
        case 'h': d.setHours(d.getHours() + n); break;
        case 'd': d.setDate(d.getDate() + n); break;
        case 'w': d.setDate(d.getDate() + 7 * n); break;
        case 'M': {
          const day = d.getDate();
          d.setDate(1);
          d.setMonth(d.getMonth() + n);
          const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
          d.setDate(Math.min(day, last));
          break;
        }
        case 'y': d.setFullYear(d.getFullYear() + n); break;
      }
    }
    return d;
  }

  /* ------------------------------------------------------------------- math */

  /**
   * Safe calculator (no eval). Supports + - * / ^, parentheses, decimals,
   * percentages ("15%" = 0.15, "15% of 600" = 90), × ÷ and "x" between numbers.
   * Returns a number, or null if the text isn't a valid expression.
   */
  function evaluateMath(text) {
    const src = String(text).replace(/,(?=\d{3}\b)/g, '').replace(/×/g, '*').replace(/÷/g, '/');
    const tokens = [];
    const re = /\s*(?:(\d+\.?\d*|\.\d+)|(of)\b|([-+*/^%()x]))/giy;
    let m;
    let pos = 0;
    while (pos < src.length) {
      re.lastIndex = pos;
      m = re.exec(src);
      if (!m) {
        if (/^\s*$/.test(src.slice(pos))) break;
        return null;
      }
      pos = re.lastIndex;
      if (m[1] !== undefined) tokens.push({ t: 'n', v: parseFloat(m[1]) });
      else if (m[2] !== undefined) tokens.push({ t: 'op', v: 'of' });
      else tokens.push({ t: 'op', v: m[3].toLowerCase() === 'x' ? '*' : m[3] });
    }
    if (!tokens.length) return null;
    let i = 0;
    const peek = () => tokens[i];
    const isOp = (v) => tokens[i] && tokens[i].t === 'op' && tokens[i].v === v;

    function expr() {
      let v = term();
      while (isOp('+') || isOp('-')) {
        const op = tokens[i++].v;
        const r = term();
        v = op === '+' ? v + r : v - r;
      }
      return v;
    }
    function term() {
      let v = power();
      while (isOp('*') || isOp('/') || isOp('of')) {
        const op = tokens[i++].v;
        const r = power();
        v = op === '/' ? v / r : v * r;
      }
      return v;
    }
    function power() {
      const base = unary();
      if (isOp('^')) { i++; return Math.pow(base, power()); }
      return base;
    }
    function unary() {
      if (isOp('-')) { i++; return -unary(); }
      if (isOp('+')) { i++; return unary(); }
      return postfix();
    }
    function postfix() {
      let v = primary();
      while (isOp('%')) { i++; v = v / 100; }
      return v;
    }
    function primary() {
      const tk = peek();
      if (!tk) throw new Error('end');
      if (tk.t === 'n') { i++; return tk.v; }
      if (isOp('(')) {
        i++;
        const v = expr();
        if (!isOp(')')) throw new Error('paren');
        i++;
        return v;
      }
      throw new Error('token');
    }
    try {
      const v = expr();
      if (i !== tokens.length || !isFinite(v)) return null;
      return v;
    } catch (e) {
      return null;
    }
  }

  function formatNumber(v) {
    if (Number.isInteger(v)) return String(v);
    return String(parseFloat(v.toFixed(10)));
  }

  /* ------------------------------------------------------------ placeholders */

  const PLACEHOLDER = /%([A-Za-z][\w-]{0,40})%/g;

  function placeholderNames(text) {
    const set = new Set();
    let m;
    PLACEHOLDER.lastIndex = 0;
    while ((m = PLACEHOLDER.exec(text))) set.add(m[0]);
    return [...set];
  }

  /** First placeholder at or after `from` (and before `to`), as {start, end} or null. */
  function findPlaceholder(text, from = 0, to = Infinity) {
    const re = new RegExp(PLACEHOLDER.source, 'g');
    re.lastIndex = from;
    const m = re.exec(text);
    if (!m || m.index + m[0].length > to) return null;
    return { start: m.index, end: m.index + m[0].length, text: m[0] };
  }

  /* ---------------------------------------------------------------- macros */

  function browserVersion() {
    const ua = (root.navigator && root.navigator.userAgent) || '';
    const edge = ua.match(/Edg\/([\d.]+)/);
    if (edge) return 'Microsoft Edge ' + edge[1];
    const chrome = ua.match(/Chrome\/([\d.]+)/);
    if (chrome) return 'Google Chrome ' + chrome[1];
    return ua;
  }

  const CURSOR = '\u0000SH_CURSOR\u0000';

  /**
   * Expands macros in a snippet body.
   * ctx: { getSnippet(name) -> snippet|null, getClipboard() -> Promise<string>,
   *        url, title, now (Date, for tests) }
   * Returns Promise<{ text, caret }> where caret is the index of [[%c]] or -1.
   */
  async function expandBody(body, ctx = {}, depth = 0) {
    const now = ctx.now || new Date();
    let clip = null;
    const getClip = async () => {
      if (clip === null) {
        try { clip = ctx.getClipboard ? String(await ctx.getClipboard()) : ''; } catch (e) { clip = ''; }
      }
      return clip;
    };

    const parts = [];
    const re = /\[\[(.*?)\]\]/gs;
    let last = 0;
    let m;
    while ((m = re.exec(body))) {
      parts.push(body.slice(last, m.index));
      parts.push(await macro(m[1].trim(), m[0]));
      last = re.lastIndex;
    }
    parts.push(body.slice(last));
    let text = parts.join('');

    async function macro(inner, raw) {
      if (/^%p$/i.test(inner)) return getClip();
      if (/^%c$/i.test(inner)) return depth === 0 ? CURSOR : '';
      const embed = inner.match(/^=(.+)$/s) || inner.match(/^%s\((.+)\)$/is);
      if (embed) {
        const name = embed[1].trim();
        const snip = ctx.getSnippet && ctx.getSnippet(name);
        if (!snip || depth >= 5) return raw;
        const sub = await expandBody(snip.body, ctx, depth + 1);
        return sub.text;
      }
      const d = inner.match(/^%d\((.*)\)$/s);
      if (d) {
        const [fmt, offsets] = splitOnce(d[1], '|');
        return formatDate(shiftDate(now, offsets), fmt || 'MMMM D, YYYY');
      }
      const u = inner.match(/^%u(?:\((.*)\))?$/is);
      if (u) return urlPart(ctx.url, (u[1] || '').trim());
      // ProKeys-style math in a body: [[ 2+3 =]]
      const eq = inner.match(/^(.+?)=$/s);
      if (eq) {
        const v = evaluateMath(eq[1]);
        if (v !== null) return formatNumber(v);
      }
      switch (inner.toLowerCase()) {
        case '%date': return now.toLocaleDateString();
        case '%time': return now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        case '%day': return DAYS[now.getDay()];
        case '%month': return MONTHS[now.getMonth()];
        case '%year': return String(now.getFullYear());
        case '%version': return browserVersion();
        case '%url': return ctx.url || '';
        case '%title': return ctx.title || '';
        case '%domain': try { return new URL(ctx.url).hostname; } catch (e) { return ''; }
      }
      // [[1+2]] typed into a snippet body: evaluate it.
      const v = evaluateMath(inner);
      if (v !== null && /\d/.test(inner)) return formatNumber(v);
      return raw;
    }

    const caret = text.indexOf(CURSOR);
    text = text.split(CURSOR).join('');
    return { text, caret };
  }

  /** [[%u]] full URL; [[%u(host)]], (domain), (path), (q) query string, (hash), (protocol), (origin), (param:name). */
  function urlPart(href, part) {
    let url;
    try { url = new URL(href); } catch (e) { return ''; }
    const p = part.toLowerCase();
    if (!p) return url.href;
    if (p.startsWith('param:')) return url.searchParams.get(part.slice(6).trim()) || '';
    switch (p) {
      case 'host': case 'domain': return url.hostname;
      case 'path': return url.pathname;
      case 'q': case 'query': return url.search.replace(/^\?/, '');
      case 'hash': return url.hash.replace(/^#/, '');
      case 'protocol': return url.protocol.replace(/:$/, '');
      case 'origin': return url.origin;
      case 'port': return url.port;
    }
    return url.href;
  }

  function splitOnce(s, sep) {
    const i = s.indexOf(sep);
    return i < 0 ? [s.trim(), ''] : [s.slice(0, i).trim(), s.slice(i + 1).trim()];
  }

  /* --------------------------------------------------------------- matching */

  /**
   * Finds the snippet whose abbreviation ends the text before the caret.
   * Tries the whole last word first, then shorter tails that start after punctuation,
   * so "(brb" still finds "brb".
   */
  function matchAbbreviation(textBefore, lookup) {
    const word = (textBefore.match(/(\S+)$/) || [])[1];
    if (!word) return null;
    for (let i = 0; i < word.length; i++) {
      if (i > 0 && /[\p{L}\p{N}_]/u.test(word[i - 1])) continue;
      const cand = word.slice(i);
      const snip = lookup(cand);
      if (snip) return { snippet: snip, length: cand.length };
    }
    return null;
  }

  function makeLookup(snippets, caseSensitive) {
    const map = new Map();
    for (const s of snippets) {
      const key = caseSensitive ? s.name : s.name.toLowerCase();
      if (key && !map.has(key)) map.set(key, s);
    }
    return (name) => map.get(caseSensitive ? name : String(name).toLowerCase()) || null;
  }

  /** True if the hostname matches a blocklist entry ("example.com", "*.example.com", "mail.google.com/chat"). */
  function isBlocked(blocklist, href) {
    let url;
    try { url = new URL(href); } catch (e) { return false; }
    const host = url.hostname.toLowerCase();
    const full = (host + url.pathname).toLowerCase();
    return (blocklist || []).some((raw) => {
      let e = String(raw).trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/\/+$/, '');
      if (!e) return false;
      if (e.startsWith('*.')) e = e.slice(2);
      if (e.includes('/')) return full.startsWith(e) || full.startsWith('www.' + e);
      return host === e || host.endsWith('.' + e);
    });
  }

  SH.core = {
    formatDate, shiftDate, evaluateMath, formatNumber, expandBody,
    placeholderNames, findPlaceholder, matchAbbreviation, makeLookup, isBlocked,
    browserVersion, MONTHS, DAYS,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
