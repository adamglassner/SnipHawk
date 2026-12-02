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

  const TOKENS = 'YYYY|YY|MMMM|MMM|MM|Mo|M|Do|DD|D|dddd|ddd|dd|HH|H|hh|h|mm|m|ss|s|A|a|Z';
  const TOKEN_RE = new RegExp(TOKENS, 'g');
  const ALL_TOKENS = new RegExp('^(?:' + TOKENS + ')+$');

  /**
   * Formats a date with moment-style tokens. Text in [brackets] is kept as is, and so is any
   * word that isn't made only of tokens, so "Due D" gives "Due 30" (not "30ue 30").
   */
  function formatDate(date, format) {
    return String(format).replace(/\[([^\]]*)\]|[A-Za-z]+/g, (run, literal) => {
      if (literal !== undefined) return literal;
      if (!ALL_TOKENS.test(run)) return run;
      return run.replace(TOKEN_RE, (tok) => tokenValue(date, tok));
    });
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
  function shiftDate(date, offsets) {
    const d = new Date(date.getTime());
    let text = String(offsets || '').trim();
    if (!text) return d;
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

  /** Changes a form field's text for [[%field(Label|first)]]: first, last (word), upper, lower, title. */
  function applyMods(value, mods) {
    let v = String(value == null ? '' : value).trim();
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

  function testCondition(cond, ctx) {
    if (ctx.previewAll) return true;
    const form = ctx.form || {};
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
    const re = /\[\[(.*?)\]\]/gs;
    let m;
    while ((m = re.exec(String(body || '')))) {
      const inner = macroText(m[1]).trim();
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
        if (label && !acc.has(key)) acc.set(key, { type: mm ? 'input' : 'check', label, key, options: [], def: mm ? '' : false, text: '', fromIf: true });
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
    const re = /\[\[(.*?)\]\]/gs;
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
        if (ctx.getField) { try { value = await ctx.getField(label); } catch (e) { value = ''; } }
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
        return { text: formatDate(shiftDate(now, offsets), fmt || 'MMMM D, YYYY') };
      }
      const u = inner.match(/^%u(?:\((.*)\))?$/is);
      if (u) return { text: urlPart(ctx.url, (u[1] || '').trim()) };
      // ProKeys-style math in a body: [[ 2+3 =]]
      const eq = inner.match(/^(.+?)=$/s);
      if (eq) {
        const r = evaluateMath(eq[1]);
        if (r !== null) return { text: formatNumber(r) };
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
      const r = evaluateMath(inner);
      if (r !== null && /\d/.test(inner)) return { text: formatNumber(r) };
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
    return firstPick.replace(/\[\[(.*?)\]\]/gs, (raw, inner) => {
      const t = inner.trim();
      const d = t.match(/^%d\((.*)\)$/s);
      if (d) { const [fmt, off] = splitOnce(d[1], '|'); return formatDate(shiftDate(new Date(), off), fmt || 'MMMM D, YYYY'); }
      if (/^%date$/i.test(t)) return new Date().toLocaleDateString();
      if (/^%time$/i.test(t)) return new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      if (/^%p$/i.test(t)) return '(clipboard)';
      if (/^%c$/i.test(t)) return '';
      const e = t.match(/^=(.+)$/s) || t.match(/^%s\((.+)\)$/is);
      if (e) { const sn = getSnippet && getSnippet(e[1].trim()); return sn && depth < 5 ? humanize(sn.body, getSnippet, depth + 1) : raw; }
      if (/^%u(\(|$)|^%url$/i.test(t)) return '(page address)';
      const fl = t.match(/^%field\(([^|)]*)/i);
      if (fl) return '(' + fl[1].trim() + ')';
      if (/^%tab$/i.test(t)) return ' → ';
      if (/^%greeting$/i.test(t)) { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; }
      const mm = t.match(/^%me\(([^|)]*)/i);
      if (mm) return '(my ' + mm[1].trim() + ')';
      const fi = t.match(/^%(input|paragraph|choice|check)\(([^|)]*)/i);
      if (fi) return '[' + fi[2].trim() + ']';
      if (/^%(pick|or|endpick|else|endif)$/i.test(t) || /^%if\(/i.test(t)) return '';
      return raw;
    }).replace(/\s+/g, ' ').trim();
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
    parseForm, resolveVariant, isActive, fixTypo, TYPOS, phraseKey, hash, meKey,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
