/* SnipHawk shared UI helpers: icons, dialogs, toasts, theme. © Bytehawk Studio */
(function (root) {
  'use strict';
  const SH = root.SH || (root.SH = {});

  const P = {
    snippets: '<path d="M4 6h16M4 12h10M4 18h7"/><path d="M17 14l3 3-3 3"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    block: '<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>',
    backup: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    folderPlus: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5h5"/>',
    all: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
    trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
    x: '<path d="M18 6L6 18M6 6l12 12"/>',
    alert: '<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M17 8l-5-5-5 5"/><path d="M12 3v12"/>',
    printer: '<path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 3"/>',
    cloud: '<path d="M18 10h-1.3A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/>',
    laptop: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/>',
    braces: '<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5a2 2 0 0 0 2 2h1"/><path d="M16 21h1a2 2 0 0 0 2-2v-5a2 2 0 0 1 2-2 2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    clipboard: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>',
    cursor: '<path d="M12 4v16M9 4h6M9 20h6"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    calc: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M8 6h8M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01M8 19h8"/>',
    layers: '<path d="M12 2l10 6-10 6L2 8z"/><path d="M2 16l10 6 10-6"/>',
    power: '<path d="M18.4 6.6a9 9 0 1 1-12.8 0"/><path d="M12 2v10"/>',
    external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="M10 14L21 3"/>',
    keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
    restore: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  };

  function icon(name, cls = '') {
    return `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${P[name] || ''}</svg>`;
  }

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /**
   * Modern dialog. opts: { title, message, icon, danger, okText, cancelText, input: {label, value, placeholder, validate},
   *   buttons: [{ text, value, primary, danger }] }
   * Resolves with the input value / button value, or null when cancelled.
   */
  function dialog(opts) {
    return new Promise((resolve) => {
      const back = document.createElement('div');
      back.className = 'dlg-backdrop';
      const buttons = opts.buttons || [
        { text: opts.cancelText || 'Cancel', value: null },
        { text: opts.okText || 'OK', value: true, primary: !opts.danger, danger: !!opts.danger },
      ];
      back.innerHTML = `
        <div class="dlg" role="dialog" aria-modal="true" aria-labelledby="dlg-title">
          <div class="dlg-body">
            <div class="dlg-icon ${opts.danger ? 'danger' : ''}">${icon(opts.icon || (opts.danger ? 'alert' : 'info'))}</div>
            <div style="flex:1;min-width:0">
              <h3 id="dlg-title">${esc(opts.title || '')}</h3>
              ${opts.message ? `<p>${opts.html ? opts.message : esc(opts.message)}</p>` : ''}
              ${opts.input ? `<label class="field"><span>${esc(opts.input.label || '')}</span>
                <input class="input" id="dlg-input" placeholder="${esc(opts.input.placeholder || '')}" value="${esc(opts.input.value || '')}">
                <div class="hint" id="dlg-err"></div></label>` : ''}
            </div>
          </div>
          <div class="dlg-actions">
            ${buttons.map((b, i) => `<button class="btn ${b.primary ? 'primary' : ''} ${b.danger ? 'solid-danger' : ''}" data-i="${i}">${esc(b.text)}</button>`).join('')}
          </div>
        </div>`;
      document.body.appendChild(back);
      const input = back.querySelector('#dlg-input');
      const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
      const confirm = (b) => {
        if (input && b.value !== null) {
          const v = input.value.trim();
          const err = opts.input.validate && opts.input.validate(v);
          if (err) {
            back.querySelector('#dlg-err').textContent = err;
            back.querySelector('#dlg-err').style.color = 'var(--danger)';
            input.classList.add('invalid');
            input.focus();
            return;
          }
          close(v);
          return;
        }
        close(b.value);
      };
      back.querySelectorAll('.dlg-actions .btn').forEach((btn) => {
        btn.addEventListener('click', () => confirm(buttons[+btn.dataset.i]));
      });
      back.addEventListener('mousedown', (e) => { if (e.target === back) close(null); });
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); close(null); }
        if (e.key === 'Enter' && (input ? document.activeElement === input : true)) {
          e.preventDefault();
          const primary = buttons.find((b) => b.primary || b.danger) || buttons[buttons.length - 1];
          confirm(primary);
        }
      };
      document.addEventListener('keydown', onKey, true);
      setTimeout(() => {
        if (input) { input.focus(); input.select(); }
        else back.querySelector('.btn.primary, .btn.solid-danger, .btn:last-child').focus();
      }, 0);
    });
  }

  function toast(text, kind = 'ok') {
    let host = document.querySelector('.toasts');
    if (!host) { host = document.createElement('div'); host.className = 'toasts'; document.body.appendChild(host); }
    const t = document.createElement('div');
    t.className = 'toast ' + kind;
    t.innerHTML = icon(kind === 'error' ? 'alert' : 'check') + `<span>${esc(text)}</span>`;
    host.appendChild(t);
    setTimeout(() => { t.style.transition = 'opacity .25s'; t.style.opacity = '0'; }, 2200);
    setTimeout(() => t.remove(), 2500);
  }

  const media = root.matchMedia ? root.matchMedia('(prefers-color-scheme: light)') : null;
  let currentTheme = 'system';
  function applyTheme(theme) {
    currentTheme = theme || 'system';
    const resolved = currentTheme === 'system' ? (media && media.matches ? 'light' : 'dark') : currentTheme;
    document.documentElement.dataset.theme = resolved;
  }
  if (media) media.addEventListener('change', () => applyTheme(currentTheme));

  SH.ui = { icon, esc, dialog, toast, applyTheme };
})(globalThis);
