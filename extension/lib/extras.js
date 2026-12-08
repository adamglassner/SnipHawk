/*
 * SnipHawk extras: emoji and symbol shortcuts, common words (to warn about risky abbreviations),
 * units for conversions, and time zone names. Plain data, no logic.
 * © Bytehawk Studio
 */
(function (root) {
  'use strict';
  const SH = root.SH || (root.SH = {});

  // :name: → emoji. Typed with colons on both sides; also searchable in the snippet picker.
  const EMOJI = [
    ['thumbsup', '👍', 'thumbs up yes ok like'], ['thumbsdown', '👎', 'thumbs down no dislike'], ['ok', '👌', 'ok hand'],
    ['wave', '👋', 'wave hello hi bye'], ['clap', '👏', 'clap applause'], ['pray', '🙏', 'thanks please pray'],
    ['muscle', '💪', 'strong flex'], ['handshake', '🤝', 'deal agreement'], ['raised', '🙌', 'hooray celebrate'],
    ['point', '👉', 'point right here'], ['eyes', '👀', 'look watching'], ['smile', '😊', 'smile happy'],
    ['grin', '😁', 'grin happy'], ['laugh', '😂', 'laugh lol joy'], ['rofl', '🤣', 'rolling laughing'],
    ['wink', '😉', 'wink'], ['blush', '😊', 'blush'], ['heart_eyes', '😍', 'love'], ['cool', '😎', 'sunglasses cool'],
    ['thinking', '🤔', 'think hmm'], ['neutral', '😐', 'meh'], ['sweat', '😅', 'phew nervous'],
    ['sad', '😢', 'sad cry'], ['sob', '😭', 'crying'], ['angry', '😠', 'mad'], ['facepalm', '🤦', 'facepalm'],
    ['shrug', '🤷', 'shrug dunno'], ['party', '🥳', 'party celebrate'], ['tada', '🎉', 'congrats celebrate'],
    ['confetti', '🎊', 'celebrate'], ['gift', '🎁', 'present'], ['cake', '🎂', 'birthday'], ['balloon', '🎈', 'party'],
    ['heart', '❤️', 'love red heart'], ['blue_heart', '💙', 'love'], ['green_heart', '💚', 'love'], ['star', '⭐', 'star favorite'],
    ['sparkles', '✨', 'shiny new'], ['fire', '🔥', 'hot lit'], ['100', '💯', 'perfect hundred'], ['rocket', '🚀', 'launch fast ship'],
    ['check', '✅', 'done check yes complete'], ['x', '❌', 'no cross wrong'], ['warning', '⚠️', 'warning caution'],
    ['info', 'ℹ️', 'information'], ['question', '❓', 'question'], ['exclamation', '❗', 'important'], ['bulb', '💡', 'idea tip'],
    ['pin', '📌', 'pinned'], ['memo', '📝', 'note write'], ['calendar', '📅', 'date schedule'], ['clock', '🕒', 'time'],
    ['hourglass', '⏳', 'waiting'], ['phone', '📞', 'call telephone'], ['mobile', '📱', 'cell phone'], ['email', '📧', 'mail'],
    ['inbox', '📥', 'inbox'], ['package', '📦', 'box shipping delivery'], ['truck', '🚚', 'delivery shipping'],
    ['laptop', '💻', 'computer'], ['desktop', '🖥️', 'computer monitor'], ['keyboard', '⌨️', 'keyboard'], ['mouse', '🖱️', 'mouse'],
    ['printer', '🖨️', 'printer'], ['lock', '🔒', 'locked secure'], ['unlock', '🔓', 'unlocked'], ['key', '🔑', 'password key'],
    ['gear', '⚙️', 'settings'], ['wrench', '🔧', 'fix tool'], ['hammer', '🔨', 'build'], ['tools', '🛠️', 'tools repair'],
    ['link', '🔗', 'link'], ['folder', '📁', 'folder'], ['chart', '📈', 'growth up'], ['chart_down', '📉', 'down decline'],
    ['money', '💰', 'money'], ['dollar', '💵', 'cash'], ['coffee', '☕', 'coffee break'], ['pizza', '🍕', 'pizza lunch'],
    ['sun', '☀️', 'sunny weather'], ['rain', '🌧️', 'rain'], ['snow', '❄️', 'snow cold'], ['tree', '🎄', 'christmas holiday'],
    ['pumpkin', '🎃', 'halloween'], ['turkey', '🦃', 'thanksgiving'], ['earth', '🌎', 'world globe'], ['house', '🏠', 'home'],
    ['office', '🏢', 'office building'], ['car', '🚗', 'car drive'], ['plane', '✈️', 'travel flight'], ['bell', '🔔', 'notification'],
    ['mute', '🔕', 'quiet'], ['speech', '💬', 'chat message'], ['wave_hand', '🖐️', 'hand'], ['hug', '🤗', 'hug'],
    ['zzz', '💤', 'sleep'], ['bug', '🐛', 'bug issue'], ['lightning', '⚡', 'fast power'], ['trophy', '🏆', 'win award'],
    ['medal', '🏅', 'medal'], ['target', '🎯', 'goal'], ['books', '📚', 'learn'], ['pencil', '✏️', 'edit'],
    ['arrow_right', '➡️', 'right next'], ['arrow_left', '⬅️', 'left back'], ['arrow_up', '⬆️', 'up'], ['arrow_down', '⬇️', 'down'],
    ['plus', '➕', 'add'], ['minus', '➖', 'subtract'], ['red_circle', '🔴', 'red status'], ['yellow_circle', '🟡', 'yellow status'],
    ['green_circle', '🟢', 'green status ok'], ['white_check', '☑️', 'checkbox'],
  ];

  // Typed text → symbol, replaced when you finish the word (space or punctuation).
  const SYMBOLS = [
    ['->', '→', 'right arrow'], ['<-', '←', 'left arrow'], ['<->', '↔', 'both ways arrow'], ['=>', '⇒', 'implies arrow'],
    ['(c)', '©', 'copyright'], ['(r)', '®', 'registered'], ['(tm)', '™', 'trademark'], ['+-', '±', 'plus or minus'],
    ['!=', '≠', 'not equal'], ['<=', '≤', 'less or equal'], ['>=', '≥', 'greater or equal'], ['~=', '≈', 'about equal'],
    ['1/2', '½', 'half'], ['1/4', '¼', 'quarter'], ['3/4', '¾', 'three quarters'], ['x2', '×2', 'times two'],
  ];
  // Other symbols for the picker (search by name).
  const SYMBOL_PICKS = [
    ['°', 'degree'], ['•', 'bullet'], ['–', 'en dash'], ['—', 'em dash'], ['…', 'ellipsis'], ['×', 'multiply times'], ['÷', 'divide'],
    ['€', 'euro'], ['£', 'pound'], ['¥', 'yen'], ['¢', 'cent'], ['§', 'section'], ['¶', 'paragraph'], ['†', 'dagger'],
    ['✓', 'check mark'], ['✗', 'cross mark'], ['★', 'star'], ['☆', 'star outline'], ['♥', 'heart'], ['→', 'right arrow'],
    ['←', 'left arrow'], ['↑', 'up arrow'], ['↓', 'down arrow'], ['∞', 'infinity'], ['≈', 'approximately'], ['µ', 'micro'],
    ['²', 'squared'], ['³', 'cubed'], ['½', 'half'], ['©', 'copyright'], ['®', 'registered'], ['™', 'trademark'],
    ['“”', 'curly quotes'], ['‘’', 'curly single quotes'], ['¿', 'inverted question'], ['¡', 'inverted exclamation'],
  ];

  // Words people type all the time: abbreviations named like these expand by accident.
  const COMMON_WORDS = new Set(`a about after again all also am an and any are as at be because been before being both but by can
    could did do does doing done down each even every for from get go going good got had has have he her here him his how i if in
    into is it its just know like make me more most my new no not now of off on one only or other our out over please same see
    she should so some such than thank thanks that the their them then there these they this those through to too under up us
    very was way we well were what when where which while who why will with would yes yet you your hi hello hey ok okay sure
    sorry help need want call email mail send sent reply let lets back next last time day week today tomorrow yesterday work
    team user users ticket issue issues fixed fix done check note notes see open close closed update new old name info test
    pc mac app apps laptop phone office home log logon login sign account password reset access`.split(/\s+/).filter(Boolean));

  // Unit conversions: factor to the base unit of each kind.
  const UNITS = {
    data: { b: 1, byte: 1, bytes: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, pb: 1e15, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4,
      bit: 1 / 8, bits: 1 / 8, kbit: 125, mbit: 125e3, gbit: 125e6, kbps: 125, mbps: 125e3, gbps: 125e6 },
    length: { mm: 0.001, cm: 0.01, m: 1, meter: 1, meters: 1, km: 1000, in: 0.0254, inch: 0.0254, inches: 0.0254, ft: 0.3048, foot: 0.3048,
      feet: 0.3048, yd: 0.9144, yard: 0.9144, yards: 0.9144, mi: 1609.344, mile: 1609.344, miles: 1609.344 },
    weight: { mg: 1e-6, g: 0.001, kg: 1, oz: 0.0283495, lb: 0.453592, lbs: 0.453592, pound: 0.453592, pounds: 0.453592, ton: 907.185, tonne: 1000 },
    time: { ms: 0.001, s: 1, sec: 1, secs: 1, second: 1, seconds: 1, min: 60, mins: 60, minute: 60, minutes: 60, h: 3600, hr: 3600, hrs: 3600,
      hour: 3600, hours: 3600, day: 86400, days: 86400, wk: 604800, week: 604800, weeks: 604800, month: 2629800, months: 2629800,
      yr: 31557600, year: 31557600, years: 31557600 },
    volume: { ml: 0.001, l: 1, liter: 1, liters: 1, gal: 3.78541, gallon: 3.78541, gallons: 3.78541, qt: 0.946353, pt: 0.473176,
      cup: 0.24, cups: 0.24, floz: 0.0295735 },
    speed: { mph: 0.44704, kph: 0.277778, 'km/h': 0.277778, 'm/s': 1, knots: 0.514444 },
    temperature: { c: 'c', celsius: 'c', f: 'f', fahrenheit: 'f', k: 'k', kelvin: 'k' },
  };

  const ZONES = [
    ['ET', 'America/New_York', 'Eastern'], ['CT', 'America/Chicago', 'Central'], ['MT', 'America/Denver', 'Mountain'],
    ['AZ', 'America/Phoenix', 'Arizona'], ['PT', 'America/Los_Angeles', 'Pacific'], ['AKT', 'America/Anchorage', 'Alaska'],
    ['HT', 'Pacific/Honolulu', 'Hawaii'], ['UTC', 'UTC', 'UTC'], ['UK', 'Europe/London', 'UK'], ['CET', 'Europe/Berlin', 'Central Europe'],
    ['IST', 'Asia/Kolkata', 'India'], ['JST', 'Asia/Tokyo', 'Japan'], ['AET', 'Australia/Sydney', 'Sydney'],
  ];

  SH.extras = { EMOJI, SYMBOLS, SYMBOL_PICKS, COMMON_WORDS, UNITS, ZONES };
})(typeof globalThis !== 'undefined' ? globalThis : this);
