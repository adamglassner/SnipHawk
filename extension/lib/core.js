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

  const TOKENS = 'YYYY|YY|MMMM|MMM|MM|Mo|M|Do|DD|D|dddd|ddd|dd|HH|H|hh|h|mm|m|ss|s|A|a|Z|z';
  const TOKEN_RE = new RegExp(TOKENS, 'g');
  const ALL_TOKENS = new RegExp('^(?:' + TOKENS + ')+$');

  /**
   * Formats a date with moment-style tokens. Text in [brackets] is kept as is, and so is any
   * word that isn't made only of tokens, so "Due D" gives "Due 30" (not "30ue 30").
   */
  function formatDate(date, format, opts = {}) {
    return String(format).replace(/\[([^\]]*)\]|[A-Za-z]+/g, (run, literal) => {
      if (literal !== undefined) return literal;
      if (!ALL_TOKENS.test(run)) return run;
      return run.replace(TOKEN_RE, (tok) => (tok === 'z' ? opts.zoneAbbr || zoneAbbr(date) : tok === 'Z' && opts.offset ? opts.offset : tokenValue(date, tok)));
    });
  }

  /* ---------------------------------------------------------- time zones */

  function zoneId(z) {
    const t = String(z || '').trim();
    if (!t) return null;
    const zones = (SH.extras && SH.extras.ZONES) || [];
    const hit = zones.find(([abbr, id, name]) => abbr.toLowerCase() === t.toLowerCase() || name.toLowerCase() === t.toLowerCase() || id.toLowerCase() === t.toLowerCase());
    if (hit) return hit[1];
    try { new Intl.DateTimeFormat('en-US', { timeZone: t }); return t; } catch (e) { return null; }
  }

  /** The wall-clock time in another zone, as a local Date (for formatting only). */
  function zonedWall(date, tz) {
    try {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
        timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
      }).formatToParts(date).map((p) => [p.type, p.value]));
      return new Date(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
    } catch (e) { return null; }
  }

  function zoneAbbr(date, tz) {
    try {
      const p = new Intl.DateTimeFormat('en-US', { timeZone: tz || undefined, timeZoneName: 'short' }).formatToParts(date).find((x) => x.type === 'timeZoneName');
      return p ? p.value : '';
    } catch (e) { return ''; }
  }

  function zoneOffset(date, tz) {
    const wall = zonedWall(date, tz);
    if (!wall) return '';
    const off = Math.round((wall.getTime() - date.getTime() + date.getMilliseconds()) / 60000);
    const sign = off >= 0 ? '+' : '-';
    return sign + pad(Math.floor(Math.abs(off) / 60)) + ':' + pad(Math.abs(off) % 60);
  }

  /** A date answer from a fill-in form ("2026-12-14") as a local date, keeping the current time. */
  function parseDateAnswer(v, now = new Date()) {
    const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    return new Date(+m[1], +m[2] - 1, +m[3], now.getHours(), now.getMinutes(), now.getSeconds());
  }

  /** A date as a page shows it: 2026-12-29, 2026-12-29 10:15:00, 12/29/2026, 12-29-2026 3:00 PM, Dec 29, 2026… */
  function parseFieldDate(v, now = new Date()) {
    const t = String(v || '').trim();
    if (!t) return null;
    let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?/);
    let y, mo, d, h = null, mi = 0, sec = 0, ap = '';
    if (m) { [y, mo, d] = [+m[1], +m[2], +m[3]]; if (m[4] != null) { h = +m[4]; mi = +m[5]; sec = +(m[6] || 0); ap = m[7] || ''; } }
    else if ((m = t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?/))) {
      [mo, d, y] = [+m[1], +m[2], +m[3] < 100 ? 2000 + +m[3] : +m[3]];
      if (m[4] != null) { h = +m[4]; mi = +m[5]; sec = +(m[6] || 0); ap = m[7] || ''; }
    } else {
      const p = Date.parse(t);
      if (isNaN(p)) return null;
      return new Date(p);
    }
    if (ap) { if (/p/i.test(ap) && h < 12) h += 12; if (/a/i.test(ap) && h === 12) h = 0; }
    const out = h == null ? new Date(y, mo - 1, d, now.getHours(), now.getMinutes(), now.getSeconds()) : new Date(y, mo - 1, d, h, mi, sec);
    return isNaN(out) ? null : out;
  }

  /**
   * The date for a [[%d(format|when)]] macro. "when" can hold offsets and words (see shiftDate),
   * "from Start date" (a fill-in date answer), business days, and "@PT" (show it in another time zone).
   */
  function resolveDate(now, when, ctx = {}) {
    let text = String(when || '');
    let zone = null;
    text = text.replace(/@\s*([A-Za-z_\/+-]+)/, (m, z) => { zone = z; return ' '; });
    let base = now;
    text = text.replace(/\bfrom\s+(.+?)(?=\s*(?:[+-]\s*\d|\bin\s+\d|\d+\s*[A-Za-z]+\s+ago|\bnext\b|\blast\b|$))/i, (m, label) => {
      const fm = label.trim().match(/^field\s+(.+)$/i);
      const d = fm
        ? parseFieldDate(ctx.fieldValues && ctx.fieldValues[fm[1].trim().toLowerCase()], now)
        : parseDateAnswer(ctx.form && ctx.form[label.trim().toLowerCase()], now);
      if (d) base = d;
      return ' ';
    });
    const shifted = shiftDate(base, text, ctx.holidays);
    const tz = zone && zoneId(zone);
    if (tz) {
      const wall = zonedWall(shifted, tz);
      if (wall) return { date: wall, opts: { zoneAbbr: zoneAbbr(shifted, tz), offset: zoneOffset(shifted, tz) } };
    }
    return { date: shifted, opts: {} };
  }

  function tokenValue(date, tok) {
    {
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
    }
  }

  const UNIT_WORDS = [
    [/^(s|secs?|seconds?)$/, 's'], [/^(m|mins?|minutes?)$/, 'm'], [/^(h|hrs?|hours?)$/, 'h'],
    [/^(d|days?)$/i, 'd'], [/^(w|wks?|weeks?)$/i, 'w'], [/^(M|mos?|months?)$/, 'M'], [/^(y|yrs?|years?)$/i, 'y'],
  ];
  const unitOf = (u) => { for (const [re, k] of UNIT_WORDS) if (re.test(u)) return k; const l = u.toLowerCase(); for (const [re, k] of UNIT_WORDS) if (k !== 'm' && k !== 'M' && re.test(l)) return k; return /^(mo|mos|months?)$/i.test(u) ? 'M' : /^(min|mins|minutes?)$/i.test(u) ? 'm' : null; };

  function addUnits(d, n, unit) {
    switch (unit) {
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

  /**
   * Moves a copy of the date. Understands short offsets ("+3d -2h", units s m h d w M y) and words:
   * "tomorrow", "yesterday", "in 3 days", "2 weeks ago", "+1 month", "next week", "last month",
   * "next monday", "this friday", "monday" (the next one, today if it is that day).
   */
  function shiftDate(date, offsets, holidays) {
    const d = new Date(date.getTime());
    let text = String(offsets || '').trim();
    if (!text) return d;
    // Business days skip weekends and your holidays: "in 3 business days", "next business day".
    const off = new Set(holidays || []);
    const isWorkday = (x) => x.getDay() !== 0 && x.getDay() !== 6 && !off.has(x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate()));
    const addWorkdays = (n) => { const step = n < 0 ? -1 : 1; let left = Math.abs(n); while (left > 0) { d.setDate(d.getDate() + step); if (isWorkday(d)) left--; } };
    text = text.replace(/\bnext\s+(?:business|work(?:ing)?)\s*day\b/gi, () => { addWorkdays(1); return ' '; });
    text = text.replace(/\blast\s+(?:business|work(?:ing)?)\s*day\b/gi, () => { addWorkdays(-1); return ' '; });
    text = text.replace(/(in\s+)?([+-])?\s*(\d+)\s*(?:business|work(?:ing)?)\s*days?(\s+ago\b)?/gi, (m, i, sign, n, ago) => {
      addWorkdays(parseInt(n, 10) * (sign === '-' || ago ? -1 : 1));
      return ' ';
    });
    text = text.replace(/\btomorrow\b/gi, '+1d').replace(/\byesterday\b/gi, '-1d').replace(/\btoday\b|\bnow\b/gi, '');
    text = text.replace(/\b(next|last)\s+(week|month|year)\b/gi, (m, w, u) => (w.toLowerCase() === 'next' ? '+1 ' : '-1 ') + u);
    // Weekdays: "next monday", "this friday", "last tuesday", "monday".
    text = text.replace(/\b(?:(next|this|last|coming)\s+)?(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)\b/gi, (m, w, day) => {
      const target = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(day.slice(0, 3).toLowerCase());
      const cur = d.getDay();
      let diff;
      if (w && w.toLowerCase() === 'last') diff = -(((cur - target) + 7) % 7 || 7);
      else if (w && w.toLowerCase() === 'next') diff = ((target - cur) + 7) % 7 || 7;
      else diff = ((target - cur) + 7) % 7;
      d.setDate(d.getDate() + diff);
      return '';
    });
    // "in 3 days", "3 days ago", "+3 days", "-2h", "+1M"
    const re = /(in\s+)?([+-])?\s*(\d+)\s*([A-Za-z]+)(\s+ago\b)?/g;
    let m;
    while ((m = re.exec(text))) {
      const unit = unitOf(m[4]);
      if (!unit) continue;
      const n = parseInt(m[3], 10) * (m[2] === '-' || m[5] ? -1 : 1);
      addUnits(d, n, unit);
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
  /** In formatted (HTML) expansions the cursor spot is marked with this text, found and removed after inserting. */
  const CARET_MARK = '\u2063\u2063SHCARET\u2063\u2063';
  /** [[%tab]]: where the text continues in the next text box. */
  const TAB_MARK = '\u2063\u2063SHTAB\u2063\u2063';

  /**
   * A person's name from an email address box: "Dan Smith <dan.smith@x.com>; …" → "Dan Smith",
   * "dan.smith@x.com" → "Dan Smith". Anything without an @ comes back as it is.
   */
  function nameFromAddress(value) {
    const all = String(value == null ? '' : value).trim();
    if (!all.includes('@')) return all;
    const first = all.split(/[;,\n]/).map((x) => x.trim()).filter(Boolean)[0] || '';
    const named = first.match(/^"?([^"<@]+?)"?\s*</);
    if (named) return named[1].trim();
    const mail = first.match(/([A-Za-z0-9._%+'-]+)@/);
    if (!mail) return first;
    return mail[1].split(/[._+-]+/).map((w) => w.replace(/\d+/g, '')).filter((w) => w.length > 1)
      .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
  }

  /** Changes a form field's text for [[%field(Label|first)]]: first, last (word), upper, lower, title, name. */
  function applyMods(value, mods) {
    let v = String(value == null ? '' : value).trim();
    // An email address (the To box): use the person's name, so [[%field(To|first)]] gives "Dan".
    if (v.includes('@') && (mods.includes('first') || mods.includes('last') || mods.includes('name'))) v = nameFromAddress(v);
    for (const m of mods) {
      switch (m) {
        case 'first': v = v.split(/\s+/)[0] || ''; break;
        case 'last': { const w = v.split(/\s+/); v = w[w.length - 1] || ''; break; }
        case 'upper': v = v.toUpperCase(); break;
        case 'lower': v = v.toLowerCase(); break;
        case 'title': v = v.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (a, b, c) => b + c.toUpperCase()); break;
      }
    }
    return v;
  }

  const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#160': ' ' };
  /** Macro text written inside formatted snippets: drop tags, decode entities. */
  const macroText = (s) => s.replace(/<[^>]*>/g, '').replace(/&(#?\w+);/g, (m, e) => (e in ENTITIES ? ENTITIES[e] : m));

  /** Marks actions inside an expansion: [[%set(Field)]], [[%click(Button)]], [[%wait(1)]]. */
  const ACTION = '\u2063\u2063SHACT\u2063';

  /** Splits expanded text into steps: { type: 'text'|'set'|'click'|'wait', value }. */
  function actionSteps(text) {
    const out = [];
    const parts = String(text).split(ACTION);
    parts.forEach((p, i) => {
      if (i % 2 === 0) { if (p) out.push({ type: 'text', value: p }); return; }
      const c = p.indexOf(':');
      out.push({ type: p.slice(0, c), value: p.slice(c + 1) });
    });
    return out;
  }

  /* ----------------------------------------------------- tracking numbers */

  const CARRIERS = [
    { name: 'UPS', re: /^1Z[0-9A-Z]{16}$/i, url: (n) => 'https://www.ups.com/track?tracknum=' + n },
    { name: 'USPS', re: /^(9[2-5]\d{18,20}|[A-Z]{2}\d{9}US)$/i, url: (n) => 'https://tools.usps.com/go/TrackConfirmAction?tLabels=' + n },
    { name: 'FedEx', re: /^(\d{12}|\d{15}|\d{20}|\d{22})$/, url: (n) => 'https://www.fedex.com/fedextrack/?trknbr=' + n },
    { name: 'DHL', re: /^\d{10}$/, url: (n) => 'https://www.dhl.com/us-en/home/tracking/tracking-express.html?tracking-id=' + n },
  ];

  /** The tracking page for a UPS, USPS, FedEx or DHL number, or null. carrier forces one. */
  function trackingLink(number, carrier) {
    const n = String(number || '').replace(/\s+/g, '').toUpperCase();
    if (!n) return null;
    const forced = carrier && CARRIERS.find((c) => c.name.toLowerCase() === String(carrier).toLowerCase());
    const c = forced || CARRIERS.find((x) => x.re.test(n));
    return c ? { carrier: c.name, url: c.url(encodeURIComponent(n)) } : null;
  }

  /* ------------------------------------------------- ServiceNow ticket links */

  const TICKET_RE = /^(INC|RITM|REQ|CHG|PRB|TASK|SCTASK|KB|PTASK|CTASK|IMS|CS|HR|STRY|DMND|PRJ)\d{7,10}$/i;
  function ticketUrl(num, base) {
    const n = String(num || '').trim().toUpperCase();
    if (!TICKET_RE.test(n) || !base) return null;
    const b = String(base).trim().replace(/\/+$/, '');
    const origin = /^https?:\/\//i.test(b) ? b : 'https://' + b;
    return origin + '/text_search_exact_match.do?sysparm_search=' + encodeURIComponent(n);
  }

  /** Your ServiceNow address (Settings → ServiceNow, or the page you're on). */
  function snOrigin(ctx) {
    const b = String(ctx.snBase || ctx.snOrigin || '').trim().replace(/\/+$/, '');
    if (!b) return '';
    return /^https?:\/\//i.test(b) ? b : 'https://' + b;
  }

  /** The service portal page for a ticket (sys_id and table from the page), or a portal search for its number. */
  function portalUrl(ctx, rec, num) {
    const base = snOrigin(ctx);
    if (!base) return null;
    const portal = String(ctx.snPortal || 'sp').replace(/^\/+|\/+$/g, '') || 'sp';
    const n = String(num || '').trim().toUpperCase();
    if (/^KB\d{5,}$/.test(n)) return `${base}/${portal}?id=kb_article&sysparm_article=${encodeURIComponent(n)}`;
    if (rec && rec.sysId && rec.table && (!n || !rec.number || rec.number.toUpperCase() === n)) {
      return `${base}/${portal}?id=ticket&table=${encodeURIComponent(rec.table)}&sys_id=${encodeURIComponent(rec.sysId)}`;
    }
    if (!TICKET_RE.test(n)) return null;
    return `${base}/${portal}?id=search&q=${encodeURIComponent(n)}`;
  }

  /** 6 minutes, 1 hour 5 minutes, 45 seconds. "mm:ss" gives 06:12. */
  function humanDuration(ms, fmt) {
    const total = Math.max(0, Math.round((ms || 0) / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = total % 60;
    if (/^mm:ss$/i.test(fmt)) return String(h * 60 + m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
    if (/^h:mm:ss$/i.test(fmt)) return h + ':' + String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
    if (/^minutes$/i.test(fmt)) return String(Math.max(1, Math.round(total / 60)));
    const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
    if (total < 60) return plural(sec, 'second');
    const parts = [];
    if (h) parts.push(plural(h, 'hour'));
    const mins = m + (sec >= 30 && !h ? 1 : 0);
    if (mins || !h) parts.push(plural(mins, 'minute'));
    return parts.join(' ');
  }

  /* --------------------------------------------------- passwords and IDs */

  function randInt(n) {
    if (n <= 0) return 0;
    const c = (root.crypto || {}).getRandomValues ? root.crypto : null;
    if (!c) return Math.floor(Math.random() * n);
    const buf = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / n) * n;
    do { c.getRandomValues(buf); } while (buf[0] >= limit);
    return buf[0] % n;
  }

  const WORDS = ('apple amber arrow atlas basil beacon birch blaze bloom breeze brick canyon cedar chalk cider cliff cloud comet coral ' +
    'crane creek crown dawn delta dune eagle ember falcon fern field flint forest frost garnet glacier grove harbor hawk hazel ' +
    'heron hollow island ivory jade jasper kestrel lagoon lantern laurel lemon lilac maple marble meadow mesa mint monarch ' +
    'moss nectar north oak ocean olive onyx orchid otter pebble pepper pine planet plaza prairie quartz rain raven reef ridge ' +
    'river robin rocket saddle sage salmon sierra slate spruce star stone summit thunder tiger timber topaz trail tulip valley ' +
    'velvet violet walnut willow winter zephyr').split(' ');

  /**
   * A strong random password. opts: 'simple' (letters and numbers), 'words' (Word-Word-Word-42).
   * Leaves out look-alike characters (0/O, 1/l/I).
   */
  function makePassword(length = 16, opts = []) {
    if (opts.includes('words')) {
      const n = Math.max(3, Math.min(6, Math.round(length / 5) || 3));
      const w = Array.from({ length: n }, () => { const x = WORDS[randInt(WORDS.length)]; return x[0].toUpperCase() + x.slice(1); });
      return w.join('-') + '-' + (10 + randInt(90));
    }
    const len = Math.max(8, Math.min(64, length));
    const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789'];
    if (!opts.includes('simple')) sets.push('!@#$%^&*-_=+?');
    const all = sets.join('');
    const chars = sets.map((set) => set[randInt(set.length)]);
    while (chars.length < len) chars.push(all[randInt(all.length)]);
    for (let i = chars.length - 1; i > 0; i--) { const j = randInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
    return chars.join('');
  }

  function uuid() {
    if (root.crypto && root.crypto.randomUUID) return root.crypto.randomUUID();
    const h = () => randInt(16).toString(16);
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => (c === 'x' ? h() : (8 + randInt(4)).toString(16)));
  }

  /* ---------------------------------------------------------- unit maths */

  /** "5 GB in MB", "72 F to C", "3 hours in minutes": the converted value, or null. */
  function convertUnits(text) {
    const m = String(text).trim().match(/^(-?[\d.,]+(?:\s*[-+*/^]\s*[\d.]+)*)\s*([a-zA-Z°/]+)\s+(?:in|to|as)\s+([a-zA-Z°/]+)$/);
    if (!m) return null;
    const value = evaluateMath(m[1]);
    if (value === null) return null;
    const norm = (u) => u.toLowerCase().replace(/^°/, '').replace(/^degrees?/, '');
    const from = norm(m[2]);
    const to = norm(m[3]);
    const units = (SH.extras && SH.extras.UNITS) || {};
    for (const [kind, table] of Object.entries(units)) {
      if (!(from in table) || !(to in table)) continue;
      if (kind === 'temperature') {
        const f = table[from];
        const t = table[to];
        const c = f === 'c' ? value : f === 'f' ? (value - 32) * 5 / 9 : value - 273.15;
        const out = t === 'c' ? c : t === 'f' ? c * 9 / 5 + 32 : c + 273.15;
        return formatNumber(Math.round(out * 100) / 100) + (t === 'k' ? ' K' : t === 'c' ? ' °C' : ' °F');
      }
      const out = value * table[from] / table[to];
      const rounded = Math.abs(out) >= 1 ? Math.round(out * 100) / 100 : parseFloat(out.toPrecision(3));
      return formatNumber(rounded) + ' ' + m[3];
    }
    return null;
  }

  /** Math or a unit conversion, as text; null if it's neither. */
  function calc(text) {
    const u = convertUnits(text);
    if (u !== null) return u;
    const v = evaluateMath(text);
    return v === null ? null : formatNumber(v);
  }

  /* ------------------------------------------------------------ markdown */

  /** Simple Markdown (bold, italic, code, links, headings, lists) to safe HTML. */
  function markdownToHtml(md) {
    const inline = (t) => escHtml(t)
      .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (m, a, b) => '<b>' + (a || b) + '</b>')
      .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)|(^|[^_\w])_(?!\s)(.+?)_(?!\w)/g, (m, p1, a, p2, b) => (p1 || p2 || '') + '<i>' + (a || b) + '</i>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, (m, t, u) => `<a href="${u.replace(/"/g, '&quot;')}">${t}</a>`);
    const lines = String(md).split(/\r?\n/);
    let out = '';
    let list = null;
    const closeList = () => { if (list) { out += `</${list}>`; list = null; } };
    lines.forEach((line, i) => {
      let m;
      if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) {
        if (list !== 'ul') { closeList(); out += '<ul>'; list = 'ul'; }
        out += '<li>' + inline(m[1]) + '</li>';
      } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
        if (list !== 'ol') { closeList(); out += '<ol>'; list = 'ol'; }
        out += '<li>' + inline(m[1]) + '</li>';
      } else if ((m = line.match(/^(#{1,3})\s+(.*)$/))) {
        closeList();
        out += `<h${m[1].length + 2}>${inline(m[2])}</h${m[1].length + 2}>`;
      } else {
        closeList();
        out += inline(line) + (i < lines.length - 1 ? '<br>' : '');
      }
    });
    closeList();
    return out;
  }

  /* --------------------------------------------- abbreviation suggestions */

  const STOP = new Set('a an the and or of to in on for with at by from is are be it this that your you we our i my me please'.split(' '));

  /** Short, unused abbreviation ideas for a snippet's text. taken: names already used (lowercase). */
  function suggestNames(body, taken = new Set()) {
    const words = humanize(String(body || '')).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
    const sig = words.filter((w) => !STOP.has(w));
    const ideas = [];
    const add = (x) => { if (x && x.length >= 2 && x.length <= 8 && !ideas.includes(x)) ideas.push(x); };
    if (sig.length >= 2) add(sig.slice(0, 4).map((w) => w[0]).join(''));
    if (sig.length >= 3) add(sig.slice(0, 3).map((w) => w[0]).join(''));
    if (sig[0]) add(sig[0].slice(0, 4));
    if (sig[0] && sig[1]) add(sig[0].slice(0, 2) + sig[1].slice(0, 2));
    if (sig[0]) add(sig[0].replace(/(?!^)[aeiou]/g, '').slice(0, 5));
    if (sig.length >= 2) add(sig[0][0] + sig[sig.length - 1].slice(0, 3));
    const common = (SH.extras && SH.extras.COMMON_WORDS) || new Set();
    const out = [];
    for (const x of ideas) {
      for (const cand of [x, ';' + x, x + '1']) {
        if (!taken.has(cand) && !common.has(cand)) { out.push(cand); break; }
      }
      if (out.length >= 5) break;
    }
    return out;
  }

  /** Keys for "My info": "Phone number" and "phone" both find phone. */
  function meKey(k) {
    const x = String(k || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return ({ fullname: 'name', firstname: 'first', lastname: 'last', jobtitle: 'title', mail: 'email', phonenumber: 'phone', mobile: 'phone', department: 'team' })[x] || x;
  }

  /*
   * Blocks:
   *   [[%pick]]One way[[%or]]Another way[[%endpick]]       picks one at random (mix it up)
   *   [[%if(Label)]]...[[%else]]...[[%endif]]               shown when a fill-in checkbox is ticked
   *   [[%if(Priority=High)]]...[[%endif]]                    or when a fill-in answer matches
   */
  const BLOCK_PICK = /\[\[\s*%pick\s*\]\]([\s\S]*?)\[\[\s*%endpick\s*\]\]/gi;
  const BLOCK_IF = /\[\[\s*%if\(([\s\S]*?)\)\s*\]\]([\s\S]*?)\[\[\s*%endif\s*\]\]/gi;

  function processBlocks(body, ctx, html) {
    let out = String(body).replace(BLOCK_PICK, (m, inner) => {
      const opts = inner.split(/\[\[\s*%or\s*\]\]/i);
      if (ctx.previewAll) return opts[0];
      const r = ctx.random ? ctx.random() : Math.random();
      return opts[Math.min(opts.length - 1, Math.floor(r * opts.length))];
    });
    // Innermost-first so simple nesting works.
    for (let i = 0; i < 10 && BLOCK_IF.test(out); i++) {
      BLOCK_IF.lastIndex = 0;
      out = out.replace(/\[\[\s*%if\(([^\]]*?)\)\s*\]\]((?:(?!\[\[\s*%if\()[\s\S])*?)\[\[\s*%endif\s*\]\]/gi, (m, cond, inner) => {
        const [yes, no = ''] = inner.split(/\[\[\s*%else\s*\]\]/i);
        return testCondition(html ? macroText(cond) : cond, ctx) ? yes : no;
      });
    }
    BLOCK_IF.lastIndex = 0;
    return out;
  }

  const DAY_WORDS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const BUILT_IN_CONDITIONS = new Set(['day', 'time', 'month', 'weekday', 'weekend', 'morning', 'afternoon', 'evening', ...DAY_WORDS]);

  /** [[%if(day=Friday)]], [[%if(weekend)]], [[%if(time=morning)]], [[%if(month=December)]] */
  function builtInCondition(label, want, now) {
    const day = DAY_WORDS[now.getDay()];
    const h = now.getHours();
    const period = h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
    const same = (a, b) => a === b || (b.length >= 3 && a.startsWith(b));
    const w = (want || '').trim().toLowerCase();
    switch (label) {
      case 'day': return w === 'weekday' ? now.getDay() % 6 !== 0 : w === 'weekend' ? now.getDay() % 6 === 0 : same(day, w);
      case 'time': {
        if (w === period) return true;
        const at = (t) => { const m = String(t).trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/i); if (!m) return null; let hh = +m[1] % (m[3] ? 12 : 24); if (m[3] && /^p/i.test(m[3])) hh += 12; return hh * 60 + (+m[2] || 0); };
        const mins = h * 60 + now.getMinutes();
        let m;
        if ((m = w.match(/^after\s+(.+)$/)) && at(m[1]) != null) return mins >= at(m[1]);
        if ((m = w.match(/^before\s+(.+)$/)) && at(m[1]) != null) return mins < at(m[1]);
        if ((m = w.match(/^(?:between\s+)?(.+?)\s*(?:and|-|to)\s*(.+)$/)) && at(m[1]) != null && at(m[2]) != null) {
          const a = at(m[1]), b = at(m[2]);
          return a <= b ? mins >= a && mins < b : mins >= a || mins < b;
        }
        return false;
      }
      case 'month': return same(MONTHS[now.getMonth()].toLowerCase(), w) || w === String(now.getMonth() + 1);
      case 'weekday': return now.getDay() % 6 !== 0;
      case 'weekend': return now.getDay() % 6 === 0;
      case 'morning': case 'afternoon': case 'evening': return period === label;
    }
    return day === label;
  }

  /** Words for ticket types in [[%if(ticket=…)]] → the number's letters. */
  const TICKET_TYPES = {
    incident: 'inc', inc: 'inc', ritm: 'ritm', 'requested item': 'ritm', 'request item': 'ritm', req: 'req', request: 'req',
    sctask: 'sctask', 'catalog task': 'sctask', task: 'task', change: 'chg', chg: 'chg', problem: 'prb', prb: 'prb',
    case: 'cs', cs: 'cs', kb: 'kb', ctask: 'ctask', ptask: 'ptask',
  };

  /** The letters of a ticket number: INC0012345 → "inc". */
  const ticketTypeOf = (num) => (String(num || '').trim().match(/^([A-Za-z]+)\d{5,}$/) || [, ''])[1].toLowerCase();

  /** Page fields a snippet's conditions and dates need, fetched up front: { "priority": "1 - Critical", " ticket": "ritm" }. */
  async function prefetchFields(body, ctx) {
    if (!ctx.getField || ctx.fieldValues) return ctx;
    const labels = new Set();
    for (const m of String(body).matchAll(/%if\(\s*field\s*:\s*([^=!~)\]]+)/gi)) labels.add(m[1].trim());
    for (const m of String(body).matchAll(/\bfrom\s+field\s+(.+?)(?=\s*(?:[+-]\s*\d|\bin\s+\d|\d+\s*[A-Za-z]+\s+ago|\bnext\b|\blast\b|@|\)|$))/gi)) labels.add(m[1].trim());
    const wantTicket = /%if\(\s*ticket\b/i.test(body);
    if (!labels.size && !wantTicket) return ctx;
    const fv = {};
    for (const l of labels) {
      let v = '';
      for (const part of [l, ...(l.includes('/') ? l.split('/').map((x) => x.trim()).filter(Boolean) : [])]) {
        try { v = String(await ctx.getField(part) || ''); } catch (e) { v = ''; }
        if (v.trim()) break;
      }
      fv[l.toLowerCase()] = v;
    }
    if (wantTicket) {
      let num = ctx.ticketNumber || '';
      if (!num) { try { num = await ctx.getField('Number'); } catch (e) { num = ''; } }
      fv[' ticket'] = ticketTypeOf(num);
    }
    return { ...ctx, fieldValues: fv };
  }

  function testCondition(cond, ctx) {
    if (ctx.previewAll) return true;
    const form = ctx.form || {};
    const now = ctx.now || new Date();
    const bm = cond.match(/^(.*?)(?:(!=|=)(.*))?$/s);
    const bl = (bm[1] || '').trim().toLowerCase();
    if (BUILT_IN_CONDITIONS.has(bl) && !(bl in form)) {
      const r = builtInCondition(bl, bm[3], now);
      return bm[2] === '!=' ? !r : r;
    }
    // [[%if(field:Priority=1)]], [[%if(field:Assignment group~Service Desk)]], [[%if(ticket=RITM)]]
    const fieldCond = cond.match(/^\s*(field\s*:\s*([^=!~]+?)|ticket)\s*(?:(!=|=|~)(.*))?$/is);
    if (fieldCond) {
      const fv = ctx.fieldValues || {};
      const isTicket = !fieldCond[2];
      let v = String((isTicket ? fv[' ticket'] : fv[fieldCond[2].trim().toLowerCase()]) ?? '').trim().toLowerCase();
      const op = fieldCond[3];
      if (!op) return v !== '';
      let want = String(fieldCond[4] || '').trim().toLowerCase();
      if (isTicket) want = TICKET_TYPES[want] || want.toUpperCase().replace(/\d+$/, '').toLowerCase();
      const hit = op === '~' ? v.includes(want) : (v === want || v.startsWith(want + ' ') || v.startsWith(want + '-'));
      return op === '!=' ? !hit : hit;
    }
    const get = (label) => form[label.trim().toLowerCase()];
    const m = cond.match(/^(.*?)(!=|=)(.*)$/s);
    if (m) {
      const v = String(get(m[1]) ?? '').trim().toLowerCase();
      const want = m[3].trim().toLowerCase();
      return m[2] === '=' ? v === want : v !== want;
    }
    const v = get(cond);
    return v === true || (typeof v === 'string' && v.trim() !== '');
  }

  /**
   * The questions a snippet asks before inserting (fill-in forms), in order, including those in
   * embedded snippets. Each: { type: input|paragraph|choice|check, label, key, options, def }.
   */
  function parseForm(body, getSnippet, depth = 0, acc = new Map()) {
    const re = /\[\[((?:\[\[(?:(?!\]\]).)*?\]\]|(?!\]\]).)*?)\]\]/gs; // one level of [[…]] inside, for [[%task(…)]] and [[%remind(…)]]
    let m;
    while ((m = re.exec(String(body || '')))) {
      const inner = macroText(m[1]).trim();
      const dfm = inner.match(/^%datefield\((.*)\)$/is);
      if (dfm) {
        const label = dfm[1].split('|')[0].trim();
        const key = label.toLowerCase();
        if (label && (!acc.has(key) || acc.get(key).fromIf)) acc.set(key, { type: 'date', label, key, options: [], def: '', text: '' });
        continue;
      }
      const kbm = inner.match(/^%kb\((.*)\)$/is);
      if (kbm) {
        const label = kbm[1].split('|')[0].trim();
        if (label && !/\d/.test(label) && !acc.has(label.toLowerCase())) acc.set(label.toLowerCase(), { type: 'input', label, key: label.toLowerCase(), options: [], def: '', text: '' });
        continue;
      }
      const trm = inner.match(/^%track\((.*)\)$/is);
      if (trm) {
        const label = trm[1].split('|')[0].trim();
        if (label && !/\d/.test(label) && !acc.has(label.toLowerCase())) acc.set(label.toLowerCase(), { type: 'input', label, key: label.toLowerCase(), options: [], def: '', text: '' });
        continue;
      }
      let f = inner.match(/^%(input|paragraph|choice|check)\((.*)\)$/is);
      if (f) {
        const type = f[1].toLowerCase();
        const args = f[2].split('|').map((x) => x.trim());
        const label = args[0];
        if (!label) continue;
        const key = label.toLowerCase();
        const prev = acc.get(key);
        if (prev && !prev.fromIf) continue;
        acc.set(key, {
          type, label, key,
          options: type === 'choice' ? args.slice(1).filter(Boolean) : [],
          def: type === 'check' ? false : (args[1] || ''),
          text: type === 'check' ? (args[1] || '') : '',
        });
        continue;
      }
      f = inner.match(/^%if\((.*)\)$/is);
      if (f) {
        const mm = f[1].match(/^(.*?)(!=|=)/s);
        const label = (mm ? mm[1] : f[1]).trim();
        const key = label.toLowerCase();
        if (BUILT_IN_CONDITIONS.has(key) || /^field\s*:/i.test(label) || key === 'ticket' || /^field\s*:|^ticket\s*~/i.test(f[1])) continue;
        if (label && !acc.has(key)) acc.set(key, { type: mm ? 'input' : 'check', label, key, options: [], def: mm ? '' : false, text: '', fromIf: true });
        continue;
      }
      const dm = inner.match(/^%d\((.*)\)$/is);
      if (dm) {
        const from = dm[1].match(/\|.*?\bfrom\s+(.+?)(?=\s*(?:[+-]\s*\d|\bin\s+\d|\d+\s*[A-Za-z]+\s+ago|\bnext\b|\blast\b|@|$))/i);
        if (from && !/^field\s/i.test(from[1].trim())) {
          const label = from[1].trim();
          const key = label.toLowerCase();
          if (label && (!acc.has(key) || acc.get(key).fromIf)) acc.set(key, { type: 'date', label, key, options: [], def: '', text: '' });
        }
        continue;
      }
      f = inner.match(/^=(.+)$/s) || inner.match(/^%s\((.+)\)$/is);
      if (f && getSnippet && depth < 5) {
        const sn = getSnippet(f[1].trim());
        if (sn) parseForm(sn.html || sn.body, getSnippet, depth + 1, acc);
      }
    }
    return [...acc.values()];
  }

  /** The version of a snippet for this page: a site version when one matches, else the main text. */
  function resolveVariant(s, url) {
    if (!s || !Array.isArray(s.variants) || !url) return s;
    for (const v of s.variants) {
      const sites = String(v.sites || '').split(/[,\s]+/).filter(Boolean);
      if (sites.length && isBlocked(sites, url)) {
        const r = { ...s, body: v.body || '', variantId: v.id };
        if (v.html) r.html = v.html; else delete r.html;
        return r;
      }
    }
    return s;
  }

  /** Seasonal snippets: only expand between their dates (optionally every year). */
  function isActive(s, now = new Date()) {
    if (!s || (!s.activeFrom && !s.activeTo)) return true;
    const today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
    if (s.activeYearly) {
      const md = today.slice(5);
      const f = (s.activeFrom || '').slice(5) || '01-01';
      const t = (s.activeTo || '').slice(5) || '12-31';
      return f <= t ? md >= f && md <= t : md >= f || md <= t;
    }
    if (s.activeFrom && today < s.activeFrom) return false;
    if (s.activeTo && today > s.activeTo) return false;
    return true;
  }


  /* ------------------------------------------- turn a saved answer into a template */

  const MONTH_RE = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
  /**
   * Things in a text that change from ticket to ticket, with the code to put there instead:
   * [{ find, replace, why }]. me: My info, to spot your own name and phone.
   */
  function templateIdeas(text, me = {}) {
    const t = String(text || '');
    const out = [];
    const seen = new Set();
    const add = (find, replace, why) => { if (!find || seen.has(find) || !t.includes(find)) return; seen.add(find); out.push({ find, replace, why }); };
    const myName = String(me.name || '').trim();
    const myFirst = myName.split(/\s+/)[0] || '';
    // The person you're writing to: "Hi Dan," "Hello Jane Doe,"
    const g = t.match(/^\s*(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))\s+([A-Z][a-z'’-]+(?:\s+[A-Z][a-z'’-]+)?)\s*[,!\n]/im);
    if (g && g[1] !== myFirst && g[1] !== myName) add(g[1], '[[%field(Caller/Requested for|first)]]', 'the name of the person on the ticket');
    // Your own name and phone in a sign-off
    if (myName && t.includes(myName)) add(myName, '[[%me(name)]]', 'your name from My info');
    if (me.phone && t.includes(me.phone)) add(me.phone, '[[%me(phone)]]', 'your phone from My info');
    // Ticket numbers
    const nums = [...new Set(t.match(/\b(?:INC|RITM|REQ|SCTASK|CHG|PRB|TASK|CS)\d{5,10}\b/g) || [])];
    if (nums.length === 1) add(nums[0], '[[%field(Number)]]', 'the ticket number');
    else nums.forEach((n) => add(n, '[[%input(Ticket number)]]', 'a ticket number'));
    // Email addresses, phone numbers, dates
    (t.match(/[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []).forEach((e) => add(e, '[[%input(Email)]]', 'an email address'));
    (t.match(/(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/g) || []).forEach((ph) => add(ph.trim(), '[[%input(Phone)]]', 'a phone number'));
    const dateRe = new RegExp(`\\b(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,?\\s+)?${MONTH_RE}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b|\\b\\d{1,2}/\\d{1,2}/(?:\\d{4}|\\d{2})\\b`, 'g');
    (t.match(dateRe) || []).forEach((d) => add(d, '[[%datefield(Date)]]', 'a date: asked when it expands'));
    return out;
  }

  /* --------------------------------------------------------------- typos */

  const TYPOS = Object.fromEntries(`abotu about|abscence absence|accomodate accommodate|acheive achieve|acknowlege acknowledge|acording according|adress address|agian again|allready already|anual annual|apparantly apparently|appearence appearance|arguement argument|assistence assistance|assitance assistance|attatch attach|attatched attached|attachement attachment|attachemnt attachment|availible available|avaliable available|acess access|accesss access|basicly basically|becasue because|becuase because|beggining beginning|beleive believe|belive believe|buisness business|calender calendar|catagory category|cemetary cemetery|collegue colleague|comming coming|commitee committee|completly completely|concious conscious|copmuter computer|curiousity curiosity|cusomer customer|custoemr customer|definately definitely|definatly definitely|desicion decision|diffrent different|dissapoint disappoint|doesnt doesn't|dont don't|didnt didn't|isnt isn't|wasnt wasn't|couldnt couldn't|shouldnt shouldn't|wouldnt wouldn't|havent haven't|hasnt hasn't|arent aren't|werent weren't|thats that's|theyre they're|youve you've|embarass embarrass|emial email|eamil email|enviroment environment|equipement equipment|existance existence|experiance experience|familar familiar|finaly finally|foriegn foreign|foward forward|freind friend|futher further|gaurantee guarantee|goverment government|grammer grammar|happend happened|harrass harass|hte the|immediatly immediately|independant independent|infomation information|insatll install|intsall install|interupt interrupt|isssue issue|isue issue|jsut just|knowlege knowledge|knwo know|konw know|liason liaison|libary library|lisence license|maintainance maintenance|managment management|millenium millennium|mispell misspell|neccessary necessary|necesary necessary|noticable noticeable|occassion occasion|occured occurred|occurence occurrence|occuring occurring|oppurtunity opportunity|paralell parallel|pasword password|passowrd password|peice piece|perfomance performance|persue pursue|posession possession|possibilty possibility|prefered preferred|priviledge privilege|probaly probably|problme problem|proffesional professional|publically publicly|recieve receive|recieved received|recived received|reciept receipt|recomend recommend|recommed recommend|refered referred|relevent relevant|remeber remember|reslove resolve|resloved resolved|resovled resolved|responsability responsibility|resturant restaurant|rythm rhythm|schedual schedule|seperate separate|seperated separated|seperately separately|similiar similar|sincerly sincerely|speach speech|succes success|sucess success|succesful successful|sucessful successful|suprise surprise|taht that|teh the|tehy they|thier their|thnaks thanks|thansk thanks|threshhold threshold|ticekt ticket|tikcet ticket|tommorow tomorrow|tommorrow tomorrow|tounge tongue|truely truly|udpate update|upadte update|untill until|usualy usually|waht what|whta what|wich which|whcih which|wierd weird|wnat want|writting writing|yeild yield`.split('|').map((p) => { const i = p.indexOf(' '); return [p.slice(0, i), p.slice(i + 1)]; }));

  /** The correction for a typed word, keeping its capitals, or null. custom: [[wrong, right], ...]. */
  function fixTypo(word, custom, useBuiltIn = true) {
    const lower = String(word).toLowerCase();
    let fix = null;
    for (const [w, r] of custom || []) if (String(w).toLowerCase() === lower) { fix = r; break; }
    if (fix == null && useBuiltIn && Object.prototype.hasOwnProperty.call(TYPOS, lower)) fix = TYPOS[lower];
    if (fix == null || fix === word) return null;
    if (word.length > 1 && word === word.toUpperCase() && /\p{L}/u.test(word)) return fix.toUpperCase();
    if (/^\p{Lu}/u.test(word)) return fix.charAt(0).toUpperCase() + fix.slice(1);
    return fix;
  }

  /** Phrases for smart suggestions: compared without case, spacing or end punctuation. */
  function phraseKey(text) {
    return String(text).toLowerCase().replace(/\s+/g, ' ').replace(/[\s.!?,;:]+$/, '').trim();
  }
  function hash(text) {
    let h1 = 0x811c9dc5, h2 = 0x1000193;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619);
      h2 = Math.imul(h2 ^ c, 2246822519);
    }
    return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + text.length.toString(36);
  }

  /**
   * Expands macros in a snippet body.
   * ctx: { getSnippet(name) -> snippet|null, getClipboard() -> Promise<string>,
   *        url, title, now (Date, for tests) }
   *        html (true when body is HTML: macro results are escaped, [[%c]] becomes CARET_MARK) }
   * Returns Promise<{ text, caret }> where caret is the index of [[%c]] or -1.
   */
  async function expandBody(body, ctx = {}, depth = 0) {
    ctx = await prefetchFields(body, ctx);
    const now = ctx.now || new Date();
    const html = !!ctx.html;
    const out = (v) => (html ? escHtml(v).replace(/\r?\n/g, '<br>') : v);
    let clip = null;
    const getClip = async () => {
      if (clip === null) {
        try { clip = ctx.getClipboard ? String(await ctx.getClipboard()) : ''; } catch (e) { clip = ''; }
      }
      return clip;
    };

    body = processBlocks(body, ctx, html);
    const parts = [];
    const re = /\[\[((?:\[\[(?:(?!\]\]).)*?\]\]|(?!\]\]).)*?)\]\]/gs; // one level of [[…]] inside, for [[%task(…)]] and [[%remind(…)]]
    let last = 0;
    let m;
    while ((m = re.exec(body))) {
      parts.push(body.slice(last, m.index));
      parts.push(await macro((html ? macroText(m[1]) : m[1]).trim(), m[0]));
      last = re.lastIndex;
    }
    parts.push(body.slice(last));
    let text = parts.join('');

    async function macro(inner, raw) {
      const v = await macroValue(inner);
      return v === null ? raw : 'html' in v ? v.html : out(v.text);
    }

    async function macroValue(inner) {
      if (/^%p$/i.test(inner)) return { text: await getClip() };
      const pn = inner.match(/^%p(\d{1,2})$/i);
      if (pn) {
        const n = parseInt(pn[1], 10);
        if (n <= 1) return { text: await getClip() };
        let v = '';
        if (ctx.getClipboardAt) { try { v = String(await ctx.getClipboardAt(n)); } catch (e) { v = ''; } }
        else if (ctx.formPreview) return { html: ctx.formPreview('copy #' + n, 'clip', []), text: '' };
        return { text: v };
      }
      if (/^%c$/i.test(inner)) return { html: depth === 0 ? (html ? CARET_MARK : CURSOR) : '', text: '' };
      if (/^%tab$/i.test(inner)) return { html: html ? '' : TAB_MARK, text: '' };
      if (/^%greeting$/i.test(inner)) {
        const h = now.getHours();
        return { text: h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening' };
      }
      const me = inner.match(/^%me\((.*)\)$/is);
      if (me) {
        const parts = me[1].split('|').map((x) => x.trim());
        const key = meKey(parts.shift());
        const value = (ctx.me && ctx.me[key]) || '';
        if (!value && ctx.mePreview) return { html: ctx.mePreview(key), text: '' };
        return { text: applyMods(value, parts.map((x) => x.toLowerCase())) };
      }
      const df = inner.match(/^%datefield\((.*)\)$/is);
      if (df) {
        const args = df[1].split('|');
        const label = args[0].trim();
        const fmt = (args[1] || '').trim() || 'MMMM D, YYYY';
        const key = label.toLowerCase();
        if (ctx.form && key in ctx.form) {
          const d = parseDateAnswer(ctx.form[key], now);
          return { text: d ? formatDate(d, fmt) : '' };
        }
        if (ctx.formPreview) return { html: ctx.formPreview(label, 'date', []), text: '' };
        return { text: formatDate(now, fmt) };
      }
      const tr = inner.match(/^%track\((.*)\)$/is);
      if (tr) {
        const args = tr[1].split('|').map((x) => x.trim());
        const key = args[0].toLowerCase();
        const num = ctx.form && key in ctx.form ? String(ctx.form[key]).trim() : args[0];
        if (!ctx.form && ctx.formPreview && !/\d/.test(args[0])) return { html: ctx.formPreview(args[0] + ' (tracking link)', 'input', []), text: '' };
        const t = trackingLink(num, args[1]);
        if (!t) return { text: num };
        // 1.9: inside a ticket, a "Confirm delivery" task in TaskHawk (Settings → TaskHawk)
        if (ctx.trackTask && !ctx.previewAll) { try { await ctx.trackTask(num.replace(/\s+/g, '').toUpperCase(), t); } catch (e) { /* ignore */ } }
        return html ? { html: `<a href="${escHtml(t.url)}">${escHtml(num)}</a>`, text: '' } : { text: t.url };
      }
      const pw = inner.match(/^%password(?:\((.*)\))?$/is);
      if (pw) {
        const args = (pw[1] || '').split('|').map((x) => x.trim().toLowerCase());
        return { text: makePassword(parseInt(args[0], 10) || 16, args.slice(1)) };
      }
      if (/^%guid$/i.test(inner)) return { text: uuid() };
      const rnd = inner.match(/^%random\((.*)\)$/is);
      if (rnd) {
        const a = rnd[1];
        const range = a.match(/^\s*(-?\d+)\s*-\s*(-?\d+)\s*$/);
        if (range) { const lo = +range[1]; const hi = +range[2]; return { text: String(lo + randInt(hi - lo + 1)) }; }
        const opts = a.split('|');
        return { text: opts[randInt(opts.length)].trim() };
      }
      const ctr = inner.match(/^%counter\((.*)\)$/is);
      if (ctr) {
        const args = ctr[1].split('|').map((x) => x.trim());
        const name = args[0] || 'counter';
        const width = parseInt(args[1], 10) || 0;
        let n;
        if (ctx.nextCounter) n = await ctx.nextCounter(name, parseInt(args[2], 10) || 1);
        else if (ctx.formPreview) return { html: ctx.formPreview('next ' + name + ' number', 'counter', []), text: '' };
        else n = parseInt(args[2], 10) || 1;
        return { text: String(n).padStart(width, '0') };
      }
      const st = inner.match(/^%set\((.*)\)$/is);
      if (st) return { html: html ? '' : ACTION + 'set:' + st[1].trim() + ACTION, text: '' };
      const ck = inner.match(/^%click\((.*)\)$/is);
      if (ck) return { html: html ? '' : ACTION + 'click:' + ck[1].trim() + ACTION, text: '' };
      const wt = inner.match(/^%wait\((.*)\)$/is);
      if (wt) {
        const ms = /ms$/i.test(wt[1]) ? parseFloat(wt[1]) : parseFloat(wt[1]) * 1000;
        return { html: html ? '' : ACTION + 'wait:' + Math.min(10000, Math.max(0, ms || 0)) + ACTION, text: '' };
      }
      // The latest reply in the ticket's activity: [[%lastcomment]] (from someone else, customer-visible),
      // [[%lastcomment(any)]], [[%lastcomment(work notes)]]. Add |quote to start each line with "> ".
      const lc = inner.match(/^%lastcomment(?:\((.*?)\))?(?:\|(.*))?$/is);
      if (lc) {
        const args = ((lc[1] || '') + '|' + (lc[2] || '')).split('|').map((x) => x.trim().toLowerCase()).filter(Boolean);
        const kind = args.find((a) => a !== 'quote') || 'reply';
        let v = '';
        if (ctx.getLastComment) { try { v = String(await ctx.getLastComment(kind) || ''); } catch (e) { v = ''; } }
        else if (ctx.formPreview) return { html: ctx.formPreview('Last reply', 'input', []), text: '' };
        v = v.trim();
        if (args.includes('quote')) v = v.split(/\r?\n/).map((l) => '> ' + l).join('\n');
        return { text: v };
      }
      // A link the customer can open in the service portal: [[%portallink]] (this ticket), [[%portallink(KB0012345)]].
      const pl = inner.match(/^%portallink(?:\((.*)\))?$/is);
      if (pl) {
        const rec = ctx.getRecord ? await ctx.getRecord() : null;
        const num = (pl[1] || '').trim() || (rec && rec.number) || '';
        const url = portalUrl(ctx, rec, num);
        if (!url) return { text: num };
        return html ? { html: `<a href="${escHtml(url)}">${escHtml(num || 'your request')}</a>`, text: '' } : { text: url };
      }
      // A knowledge article link: [[%kb(KB0012345)]], [[%kb(KB0012345|portal)]], or ask: [[%kb(Article number)]].
      const kb = inner.match(/^%kb\((.*)\)$/is);
      if (kb) {
        const args = kb[1].split('|').map((x) => x.trim());
        const key = args[0].toLowerCase();
        if (!ctx.form && ctx.formPreview && !/\d/.test(args[0])) return { html: ctx.formPreview(args[0] + ' (article link)', 'input', []), text: '' };
        const num = (ctx.form && key in ctx.form ? String(ctx.form[key]) : args[0]).trim().toUpperCase();
        const base = snOrigin(ctx);
        if (!/^KB\d{5,}$/.test(num) || !base) return { text: num };
        const url = /^portal$/i.test(args[1] || '')
          ? `${base}/${ctx.snPortal || 'sp'}?id=kb_article&sysparm_article=${encodeURIComponent(num)}`
          : `${base}/kb_view.do?sysparm_article=${encodeURIComponent(num)}`;
        return html ? { html: `<a href="${escHtml(url)}">${escHtml(num)}</a>`, text: '' } : { text: url };
      }
      // Call timer: [[%timerstart]] starts it, [[%timer]] says how long so far, [[%timerstop]] says how long and stops it.
      const tm = inner.match(/^%timer(start|stop)?(?:\((.*)\))?$/is);
      if (tm) {
        const what = (tm[1] || 'show').toLowerCase();
        let ms = 0;
        if (ctx.timer) { try { ms = await ctx.timer(what); } catch (e) { ms = 0; } }
        if (what === 'start') return { text: '' };
        return { text: humanDuration(ms, (tm[2] || '').trim()) };
      }
      // Follow-up reminder: [[%remind(4 hours)]], [[%remind(3 business days|Call Dan back)]]. Puts nothing in the text.
      const rm = inner.match(/^%remind\((.*)\)$/is);
      if (rm) {
        const [when, ...noteParts] = splitTop(rm[1], '|');
        const note0 = noteParts.join('|');
        const note = String(note0 || '').includes('[[') ? (await expandBody(note0, { ...ctx, html: false }, depth + 1)).text : note0;
        const at = resolveDate(now, /^\s*(in\s|[+-])/i.test(when) ? when : 'in ' + when, ctx).date;
        if (ctx.remind && !ctx.previewAll) { try { await ctx.remind(at.getTime(), (note || '').trim()); } catch (e) { /* ignore */ } }
        return { text: '' };
      }
      // [[%qr(https://…)]] a QR code picture in formatted boxes (plain boxes get the text itself).
      // [[%qr(wifi:Network name:password)]] joins Wi-Fi; [[%qr(me)]] is your contact card from My info. |200 sets the size.
      const qrm = inner.match(/^%qr\((.*)\)(?:\|\s*(\d+)\s*)?$/is);
      if (qrm) {
        let what = html ? macroText(qrm[1]) : qrm[1];
        if (what.includes('[[')) what = (await expandBody(what, { ...ctx, html: false }, depth + 1)).text;
        what = what.trim();
        if (!what) return { text: '' };
        const wifi = what.match(/^wifi:(.+?)(?::(.*))?$/i);
        if (wifi) what = `WIFI:T:${wifi[2] ? 'WPA' : 'nopass'};S:${wifi[1].replace(/([\\;,:"])/g, '\\$1')};${wifi[2] ? 'P:' + wifi[2].replace(/([\\;,:"])/g, '\\$1') + ';' : ''};`;
        else if (/^me$/i.test(what)) {
          const me = ctx.me || {};
          const f = (k) => String(me[k] || '').replace(/([\\;,:])/g, '\\$1');
          what = `MECARD:N:${f('name') || [f('first'), f('last')].filter(Boolean).join(' ')};${me.phone ? 'TEL:' + f('phone') + ';' : ''}${me.email ? 'EMAIL:' + f('email') + ';' : ''}${me.company ? 'ORG:' + f('company') + ';' : ''};`;
        }
        const px = Math.min(600, Math.max(60, +(qrm[2] || 0) || 160));
        if (html && ctx.qrImage && !ctx.previewAll) {
          try {
            const src = await ctx.qrImage(what);
            if (src) return { html: `<img src="${src}" alt="QR code" width="${px}" height="${px}">`, text: '' };
          } catch (e) { /* too long: the text instead */ }
        }
        return { text: wifi || /^MECARD:/.test(what) ? '' : what };
      }
      // 1.9: [[%timespent]] time on this ticket's TaskHawk timer; [[%weekreport]] TaskHawk's weekly report;
      // [[%strike]] which of the three follow-up tries this is; [[%strikedone]] ticks off the current one.
      const ts = inner.match(/^%timespent(?:\((.*)\))?$/is);
      if (ts) {
        let ms = 0;
        if (ctx.timeSpent) { try { ms = await ctx.timeSpent() || 0; } catch (e) { ms = 0; } }
        else if (ctx.formPreview) return { text: '45 minutes' };
        return { text: ms > 0 ? humanDuration(ms, (ts[1] || '').trim()) : '' };
      }
      const wr = inner.match(/^%weekreport(?:\((\d+)\))?$/is);
      if (wr) {
        if (!ctx.weekReport) return { text: ctx.formPreview ? '(this week\'s report)' : '' };
        try { return { text: await ctx.weekReport(+(wr[1] || 7)) || '' }; } catch (e) { return { text: '' }; }
      }
      if (/^%strike$/i.test(inner)) {
        let n = 0;
        if (ctx.strike) { try { n = (await ctx.strike()) || 0; } catch (e) { n = 0; } }
        else if (ctx.formPreview) n = 1;
        return { text: n ? String(n) : '' };
      }
      if (/^%strikedone$/i.test(inner)) { if (ctx.strikeDone && !ctx.previewAll) { try { await ctx.strikeDone(); } catch (e) { /* ignore */ } } return { text: '' }; }
      // TaskHawk: [[%task(Call Dan back|tomorrow 9am|List)]] adds a task (puts nothing in the text).
      const tk = inner.match(/^%task\((.*)\)$/is);
      if (tk) {
        const sub = async (x) => (String(x).includes('[[') ? (await expandBody(x, { ...ctx, html: false }, depth + 1)).text : x);
        const [title0, when = '', list = ''] = splitTop(tk[1], '|');
        const title = await sub(title0);
        const at = when && when.trim() ? resolveDate(now, /^\s*(in\s|[+-]|from\s)/i.test(when) || /\b(today|tomorrow|next|last|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(when) ? when : 'in ' + when, ctx).date.getTime() : null;
        if (ctx.addTask && !ctx.previewAll) { try { await ctx.addTask({ title: title.trim(), due: at, list: (list || '').trim() }); } catch (e) { /* ignore */ } }
        return { text: '' };
      }
      // [[%tasks]] this ticket's TaskHawk tasks (✓ done, ☐ open); (done), (open); |inline for one line.
      const tks = inner.match(/^%tasks(?:\((.*?)\))?(?:\|(.*))?$/is);
      if (tks) {
        const opts = ((tks[1] || '') + '|' + (tks[2] || '')).split('|').map((x) => x.trim().toLowerCase()).filter(Boolean);
        const which = opts.find((o) => o === 'done' || o === 'open') || 'all';
        let list = [];
        if (ctx.ticketTasks) { try { list = await ctx.ticketTasks() || []; } catch (e) { list = []; } }
        else if (ctx.formPreview) return { html: ctx.formPreview('TaskHawk tasks', 'input', []), text: '' };
        list = list.filter((t) => which === 'all' || (which === 'done' ? t.completed : !t.completed));
        const strip = (t) => String(t.title || '').replace(/^[A-Z]{2,6}\d{5,}\s*[:·-]\s*/, '');
        const lines = list.map((t) => (which === 'all' ? (t.completed ? '✓ ' : '☐ ') : '') + strip(t));
        return { text: opts.includes('inline') ? lines.join(', ') : lines.join('\n') };
      }
      // [[%donetoday]] what you ticked off in TaskHawk today; [[%donetoday(ServiceNow)]] from one list.
      const dt = inner.match(/^%donetoday(?:\((.*?)\))?(?:\|(.*))?$/is);
      if (dt) {
        let list = [];
        if (ctx.doneToday) { try { list = await ctx.doneToday() || []; } catch (e) { list = []; } }
        else if (ctx.formPreview) return { html: ctx.formPreview('Done today', 'input', []), text: '' };
        const only = (dt[1] || '').trim().toLowerCase();
        if (only) list = list.filter((t) => String(t.list || '').toLowerCase() === only);
        const inline = /inline/i.test(dt[2] || '');
        const lines = list.map((t) => (inline ? '' : '- ') + t.title);
        return { text: inline ? lines.join(', ') : lines.join('\n') };
      }
      // [[%taskdone]] ticks off this ticket's TaskHawk tasks. [[%checklist(Onboarding)]] adds your checklist's tasks.
      if (/^%taskdone$/i.test(inner)) { if (ctx.taskDone && !ctx.previewAll) { try { await ctx.taskDone(); } catch (e) { /* ignore */ } } return { text: '' }; }
      const cl = inner.match(/^%checklist(?:\((.*)\))?$/is);
      if (cl) { if (ctx.checklist && !ctx.previewAll) { try { await ctx.checklist((cl[1] || '').trim()); } catch (e) { /* ignore */ } } return { text: '' }; }
      const tl = inner.match(/^%ticketlink\((.*)\)$/is);
      if (tl) {
        const key = tl[1].trim().toLowerCase();
        const num = ctx.form && key in ctx.form ? String(ctx.form[key]) : (ctx.getField ? await ctx.getField(tl[1].trim()) : tl[1].trim());
        const url = ticketUrl(num, ctx.snBase);
        if (!url) return { text: num || '' };
        return html ? { html: `<a href="${escHtml(url)}">${escHtml(num)}</a>`, text: '' } : { text: url };
      }
      const fm = inner.match(/^%(input|paragraph|choice|check)\((.*)\)$/is);
      if (fm) {
        const type = fm[1].toLowerCase();
        const args = fm[2].split('|');
        const label = args[0].trim();
        const key = label.toLowerCase();
        if (ctx.form && key in ctx.form) {
          const v = ctx.form[key];
          if (type === 'check') return { text: v ? (args[1] || '') : '' };
          return { text: String(v) };
        }
        if (ctx.formPreview) return { html: ctx.formPreview(label, type, args.slice(1)), text: '' };
        if (type === 'check') return { text: '' };
        return { text: args[1] || '' };
      }
      const fld = inner.match(/^%field\((.*)\)$/is);
      if (fld) {
        const parts = fld[1].split('|').map((x) => x.trim());
        const label = parts.shift();
        const mods = parts.map((x) => x.toLowerCase());
        let value = '';
        if (ctx.getField) {
          // "Caller/Requested for" tries each field in turn, so one snippet works on incidents, RITMs and SCTASKs.
          const tries = [label, ...(label.includes('/') ? label.split('/').map((x) => x.trim()).filter(Boolean) : [])];
          for (const l of tries) {
            try { value = await ctx.getField(l); } catch (e) { value = ''; }
            if (value && String(value).trim()) break;
          }
        }
        else if (ctx.fieldPreview) return { html: ctx.fieldPreview(label, mods), text: '' };
        return { text: applyMods(value, mods) };
      }
      const embed = inner.match(/^=(.+)$/s) || inner.match(/^%s\((.+)\)$/is);
      if (embed) {
        const name = embed[1].trim();
        const snip = ctx.getSnippet && ctx.getSnippet(name);
        if (!snip || depth >= 5) return null;
        if (html) {
          const src = snip.html || escHtml(snip.body).replace(/\r?\n/g, '<br>');
          return { html: (await expandBody(src, ctx, depth + 1)).text };
        }
        return { text: (await expandBody(snip.body, ctx, depth + 1)).text };
      }
      const d = inner.match(/^%d\((.*)\)$/s);
      if (d) {
        const [fmt, offsets] = splitOnce(d[1], '|');
        const r = resolveDate(now, offsets, ctx);
        return { text: formatDate(r.date, fmt || 'MMMM D, YYYY', r.opts) };
      }
      const u = inner.match(/^%u(?:\((.*)\))?$/is);
      if (u) return { text: urlPart(ctx.url, (u[1] || '').trim()) };
      // ProKeys-style math in a body: [[ 2+3 =]]
      const eq = inner.match(/^(.+?)=$/s);
      if (eq) {
        const r = calc(eq[1]);
        if (r !== null) return { text: r };
      }
      const t = (() => {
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
        return null;
      })();
      if (t !== null) return { text: t };
      // [[1+2]] typed into a snippet body: evaluate it.
      const r = calc(inner);
      if (r !== null && /\d/.test(inner)) return { text: r };
      return null;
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

  /** Snippet text for lists and menus: dates shown as they'd come out now, other macros in plain words. */
  function humanize(body, getSnippet, depth = 0) {
    const firstPick = String(body).replace(BLOCK_PICK, (m, inner) => inner.split(/\[\[\s*%or\s*\]\]/i)[0]);
    return firstPick.replace(/\[\[((?:\[\[(?:(?!\]\]).)*?\]\]|(?!\]\]).)*?)\]\]/gs, (raw, inner) => {
      const t = inner.trim();
      const d = t.match(/^%d\((.*)\)$/s);
      if (d) { const [fmt, off] = splitOnce(d[1], '|'); const r = resolveDate(new Date(), off, {}); return formatDate(r.date, fmt || 'MMMM D, YYYY', r.opts); }
      const dfh = t.match(/^%datefield\(([^|)]*)/i);
      if (dfh) return '[' + dfh[1].trim() + ']';
      if (/^%password/i.test(t)) return '(new password)';
      if (/^%guid$/i.test(t)) return '(new ID)';
      if (/^%random\(/i.test(t)) return '(random)';
      const ch = t.match(/^%counter\(([^|)]*)/i);
      if (ch) return '(next ' + ch[1].trim() + ' number)';
      const th = t.match(/^%track\(([^|)]*)/i);
      if (th) return '(tracking link)';
      if (/^%ticketlink\(/i.test(t)) return '(ticket link)';
      if (/^%lastcomment/i.test(t)) return '(last reply)';
      if (/^%task\(|^%taskdone$|^%checklist|^%strikedone$/i.test(t)) return '';
      if (/^%timespent/i.test(t)) return '(time on the ticket)';
      if (/^%weekreport/i.test(t)) return '(this week\'s report)';
      if (/^%strike$/i.test(t)) return '(strike number)';
      if (/^%tasks/i.test(t)) return '(TaskHawk tasks)';
      if (/^%donetoday/i.test(t)) return '(done today)';
      if (/^%portallink/i.test(t)) return '(portal link)';
      if (/^%kb\(/i.test(t)) return '(article link)';
      if (/^%timerstart/i.test(t) || /^%remind\(/i.test(t)) return '';
      if (/^%timer/i.test(t)) return '(call length)';
      const sh = t.match(/^%set\((.*)\)$/i);
      if (sh) return ' [' + sh[1].trim() + ':] ';
      const ckh = t.match(/^%click\((.*)\)$/i);
      if (ckh) return ' [click ' + ckh[1].trim() + '] ';
      if (/^%wait\(/i.test(t)) return ' ';
      if (/^%date$/i.test(t)) return new Date().toLocaleDateString();
      if (/^%time$/i.test(t)) return new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      if (/^%p$/i.test(t)) return '(clipboard)';
      const pnh = t.match(/^%p(\d{1,2})$/i);
      if (pnh) return '(copy #' + pnh[1] + ')';
      if (/^%c$/i.test(t)) return '';
      const e = t.match(/^=(.+)$/s) || t.match(/^%s\((.+)\)$/is);
      if (e) { const sn = getSnippet && getSnippet(e[1].trim()); return sn && depth < 5 ? humanize(sn.body, getSnippet, depth + 1) : raw; }
      if (/^%u(\(|$)|^%url$/i.test(t)) return '(page address)';
      const fl = t.match(/^%field\(([^|)]*)/i);
      if (fl) return '(' + fl[1].split('/').map((x) => x.trim()).filter(Boolean).join(' or ') + ')';
      if (/^%tab$/i.test(t)) return ' → ';
      const qh = t.match(/^%qr\((.*?)\)/i);
      if (qh) return '(QR code: ' + qh[1] + ')';
      if (/^%greeting$/i.test(t)) { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; }
      const mm = t.match(/^%me\(([^|)]*)/i);
      if (mm) return '(my ' + mm[1].trim() + ')';
      const fi = t.match(/^%(input|paragraph|choice|check)\(([^|)]*)/i);
      if (fi) return '[' + fi[2].trim() + ']';
      if (/^%(pick|or|endpick|else|endif)$/i.test(t) || /^%if\(/i.test(t)) return '';
      return raw;
    }).replace(/\s+/g, ' ').trim();
  }

  /** Splits on sep, but not inside [[…]] codes: "a [[%field(X|first)]]|b" → ["a [[%field(X|first)]]", "b"]. */
  function splitTop(s, sep) {
    const out = [];
    let depth = 0;
    let cur = '';
    const t = String(s);
    for (let i = 0; i < t.length; i++) {
      if (t.startsWith('[[', i)) { depth++; cur += '[['; i++; continue; }
      if (t.startsWith(']]', i) && depth > 0) { depth--; cur += ']]'; i++; continue; }
      if (t[i] === sep && depth === 0) { out.push(cur); cur = ''; continue; }
      cur += t[i];
    }
    out.push(cur);
    return out;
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
    const now = new Date();
    for (const s of snippets) {
      if (!isActive(s, now)) continue;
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
    browserVersion, MONTHS, DAYS, CARET_MARK, TAB_MARK, humanize, applyMods,
    parseForm, resolveVariant, isActive, fixTypo, TYPOS, templateIdeas, phraseKey, hash, meKey,
    resolveDate, nameFromAddress, parseFieldDate, humanDuration, portalUrl, ticketTypeOf, TICKET_TYPES, zoneId, zoneAbbr, trackingLink, ticketUrl, TICKET_RE, makePassword, uuid, convertUnits, calc,
    markdownToHtml, suggestNames, actionSteps, ACTION, parseDateAnswer, BUILT_IN_CONDITIONS,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
