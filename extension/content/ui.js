// The small card in the corner, and the chip under password fields on settings pages.
// Drawn in a closed shadow root: the page can't read it, and only real clicks count.
globalThis.sesameUI ??= (() => {
  const CSS_TEXT = `
    :host{color-scheme:light dark}
    *{box-sizing:border-box;margin:0;font:14px/1.45 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;letter-spacing:0}
    .card{--bg:#fff;--fg:#17171a;--dim:#62626b;--line:#e3e3e8;--soft:#f3f3f6;--door:#2447ff;--door2:#1733c9;--on:#fff;
      position:relative;width:336px;max-width:calc(100vw - 32px);background:var(--bg);color:var(--fg);border-radius:18px;padding:16px;
      box-shadow:0 0 0 1px rgb(0 0 0/.07),0 2px 6px rgb(0 0 0/.06),0 18px 48px rgb(0 0 0/.2);animation:in .34s cubic-bezier(.2,1.1,.3,1)}
    @media(prefers-color-scheme:dark){.card{--bg:#1b1b1f;--fg:#f4f4f6;--dim:#a5a5b0;--line:#36363d;--soft:#28282e;--door:#5b77ff;--door2:#3f58e0;box-shadow:0 0 0 1px rgb(255 255 255/.1),0 18px 48px rgb(0 0 0/.55)}}
    .card[data-accent=garnet]{--door:#c4123f;--door2:#8f0a2c}.card[data-accent=emerald]{--door:#0c946a;--door2:#087f5b}.card[data-accent=onyx]{--door:#5a5a66;--door2:#33333b}
    @keyframes in{from{opacity:0;transform:translateY(-10px) scale(.97)}}
    .out{animation:out .22s ease-in forwards}@keyframes out{to{opacity:0;transform:translateY(-8px) scale(.98)}}
    .pill{width:auto;min-width:0;padding:9px 18px 9px 10px;border-radius:99px;display:flex;gap:11px;align-items:center}
    .pill b,.head b{font-weight:650;display:block;overflow-wrap:anywhere}
    .pill span{color:var(--dim);font-size:13px;display:block;max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .mark{flex:none;width:34px;height:34px;display:block}
    .arch{clip-path:path("M4 21V11a8 8 0 0 1 16 0v10z") view-box}.g{fill:#ffb98a}.g2{fill:#ffd9bd}.g3{fill:#fff8f0}
    .l,.r{fill:var(--door);transition:transform .6s cubic-bezier(.6,0,.15,1)}.r{fill:var(--door2)}
    .open .l{transform:translateX(-6.2px)}.open .r{transform:translateX(6.2px)}
    .busy .l{animation:bl 1s ease-in-out infinite alternate}.busy .r{animation:br 1s ease-in-out infinite alternate}@keyframes bl{to{transform:translateX(-2px)}}@keyframes br{to{transform:translateX(2px)}}
    .head{display:flex;gap:12px;align-items:center;padding-right:22px}
    .head p{color:var(--dim);font-size:13px}
    .x{position:absolute;top:10px;right:10px;width:28px;height:28px;border:0;border-radius:9px;background:none;color:var(--dim);cursor:pointer;font-size:18px;line-height:1}
    .x:hover{background:var(--soft)}
    .ready{cursor:pointer;width:300px}.ready:hover .l{transform:translateX(-1.8px)}.ready:hover .r{transform:translateX(1.8px)}
    .list{display:grid;gap:6px;margin-top:14px}
    .pick{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;text-align:left;padding:10px 12px;border:0;border-radius:12px;background:var(--soft);color:var(--fg);cursor:pointer}
    .pick span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .pick small{color:var(--dim);font-size:12px;display:block;overflow:hidden;text-overflow:ellipsis}
    .pick i{flex:none;font-style:normal;font-weight:650;color:var(--door);font-size:13px}
    .pick:hover{background:var(--door);color:var(--on)}.pick:hover small,.pick:hover i{color:inherit}
    label{display:block;margin-top:10px;color:var(--dim);font-size:12px}
    input{display:block;width:100%;margin-top:3px;padding:9px 11px;border:1px solid transparent;border-radius:11px;background:var(--soft);color:var(--fg);outline:0}
    input:focus{border-color:var(--door)}
    .row{display:flex;gap:8px;margin-top:14px}
    .btn{flex:1;padding:10px 14px;border:0;border-radius:12px;background:var(--soft);color:var(--fg);font-weight:600;cursor:pointer;white-space:nowrap}
    .btn.main{background:var(--door2);color:#fff;flex:1.6}.btn:hover{filter:brightness(1.08)}
    .never{display:block;margin:10px auto 0;border:0;background:none;color:var(--dim);font-size:12px;cursor:pointer;text-decoration:underline;text-underline-offset:3px}
    .err{margin-top:10px;color:light-dark(#b3261e,#ffb4ab);font-size:13px}
    button:focus-visible{outline:2px solid var(--door);outline-offset:2px}
    .keys{width:auto;min-width:220px;padding:8px;border-radius:14px}.keys .list{margin:0}.keys p{color:var(--dim);font-size:12px;padding:2px 6px 7px}
    @media(prefers-reduced-motion:reduce){*,.mark *{animation:none!important;transition:none!important}}`;

  const MARK = '<svg class="mark" viewBox="0 0 24 24" aria-hidden="true"><g class="arch"><path class="g" d="M4 21V11a8 8 0 0 1 16 0v10z"/><path class="g2" d="M7.6 21v-9.2a4.4 4.4 0 0 1 8.8 0V21z"/><path class="g3" d="M9.9 21v-7.4a2.1 2.1 0 0 1 4.2 0V21z"/><path class="l" d="M4 21V3h8v18z"/><path class="r" d="M20 21V3h-8v18z"/></g></svg>';
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k !== null && k !== undefined)); return e; };
  const mark = (cls) => { const s = el('span', { className: cls }); s.innerHTML = MARK; s.style.cssText = 'display:contents'; return s; };

  function host(style) {
    const h = document.createElement('sesame-ui');
    h.style.cssText = `all:initial!important;position:fixed!important;z-index:2147483647!important;display:block!important;${style}`;
    const root = h.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS_TEXT);
    root.adoptedStyleSheets = [sheet];
    // What is typed or clicked in here is none of the page's business.
    for (const t of ['keydown', 'keyup', 'keypress', 'input', 'change', 'click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'focusin', 'paste']) h.addEventListener(t, (e) => e.stopPropagation());
    document.documentElement.append(h);
    return { h, root };
  }

  let now = null, bye = 0;
  function close(soft) {
    clearTimeout(bye);
    const old = now;
    now = null;
    if (!old) return;
    if (soft) { old.card.classList.add('out'); setTimeout(() => old.h.remove(), 230); } else old.h.remove();
  }
  let accent = 'cobalt';
  function put(card, keep) {
    card.dataset.accent = accent;
    if (keep && now?.h.isConnected) { now.card.replaceWith(card); card.style.animation = 'none'; now.card = card; clearTimeout(bye); return; }
    close();
    const { h, root } = host('top:16px!important;right:16px!important;');
    root.append(card);
    now = { h, card };
  }

  const WORDS = {
    refused: (v) => ['That login didn’t work', `${v.name} turned it down, so Sesame stopped before it locks you out.`],
    before: (v) => ['Last time didn’t work', `Sesame won’t keep trying at ${v.name}, so it can’t lock you out. Is the saved password right?`],
    unsure: (v) => ['Still at the login page', `${v.name} didn’t let you in and didn’t say why. Sesame stopped before it locks you out.`],
    stuck: (v) => ['Nothing happened', `Sesame filled in the login, but ${v.name} never sent it.`],
    loop: (v) => ['Going round in circles', `${v.name} keeps asking again after signing in. Are cookies blocked there?`],
    code: (v) => ['That code didn’t work', `${v.name} turned down the sign-in code. Check the setup key and this PC’s clock.`],
    signed_out: (v) => ['You signed out', `Go back in to ${v.name}?`],
    ready: (v) => ['Sign in with Sesame?', v.name],
    several: (v) => ['Who’s signing in?', `${v.name} has more than one login.`],
    ask: (v) => ['Sign in?', v.name],
    elsewhere: (v) => ['This form sends your login elsewhere', `It goes to ${v.to}. Sign in if that’s right, and it won’t ask again.`],
    similar: (v) => [`Another ${v.name}?`, 'Use a login you already have, and save it here too.'],
  };

  function ask(v, send) {
    if (v.reason === 'ready' && v.choices.length === 1) return ready(v, send);
    const [title, text] = WORDS[v.reason](v);
    const err = el('p', { className: 'err', hidden: true });
    err.setAttribute('role', 'alert');
    const answer = async (e, m) => {
      if (!e.isTrusted) return;
      if (m.action === 'close') close(true);
      const r = await send({ type: 'answer', token: v.token, ...m });
      if (r?.error) { err.textContent = r.error; err.hidden = false; }
    };
    const verb = /^(refused|before|unsure|stuck|code)$/.test(v.reason) ? 'Try again' : 'Sign in';
    const x = el('button', { className: 'x', type: 'button', textContent: '×', onclick: (e) => answer(e, { action: 'close' }) });
    x.setAttribute('aria-label', 'Close');
    const card = el('div', { className: 'card' }, x, el('div', { className: 'head' }, mark(''), el('div', {}, el('b', { textContent: title }), el('p', { textContent: text }))),
      el('div', { className: 'list' }, ...v.choices.map((c) => el('button', { className: 'pick', type: 'button', onclick: (e) => answer(e, { action: 'use', itemId: c.id }) },
        el('span', {}, c.label, c.sub ? el('small', { textContent: c.sub }) : null), el('i', { textContent: verb })))), err);
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', `Sesame: ${title}`);
    put(card);
    describe('dialog', `Sesame: ${title}`);
  }

  /** The shadow root is closed, so the outside says what the card is, for screen readers and for Claude. */
  function describe(role, label) { now.h.setAttribute('role', role); now.h.setAttribute('aria-label', label); }

  /** "Sign in with Sesame?" All of it is the button, except the cross. */
  function ready(v, send) {
    const [c] = v.choices;
    const err = el('p', { className: 'err', hidden: true });
    err.setAttribute('role', 'alert');
    const answer = async (e, m) => {
      if (!e.isTrusted) return;
      e.stopPropagation();
      if (m.action === 'close') close(true);
      const r = await send({ type: 'answer', token: v.token, ...m });
      if (r?.error) { err.textContent = r.error; err.hidden = false; }
    };
    const x = el('button', { className: 'x', type: 'button', textContent: '×', onclick: (e) => answer(e, { action: 'close' }) });
    x.setAttribute('aria-label', 'Close');
    const card = el('div', { className: 'card ready', onclick: (e) => answer(e, { action: 'use', itemId: c.id }) }, x,
      el('div', { className: 'head' }, mark(''), el('div', {}, el('b', { textContent: 'Sign in with Sesame?' }), el('p', { textContent: [c.label, v.name].filter((s, i, all) => s && all.indexOf(s) === i).join(' · ') }))),
      el('div', { className: 'row' }, el('button', { className: 'btn main', type: 'button', textContent: 'Sign in' })), err);
    put(card);
    describe('button', `Sign in with Sesame? ${c.label}, ${v.name}`);
  }

  function save(v, send) {
    const name = el('input', { value: v.name, maxLength: 120, spellcheck: false });
    const user = el('input', { value: v.username, maxLength: 200, spellcheck: false, autocomplete: 'off', placeholder: 'None' });
    const err = el('p', { className: 'err', hidden: true });
    err.setAttribute('role', 'alert');
    const answer = async (e, action) => {
      if (!e.isTrusted) return;
      if (action !== 'save') close(true);
      const r = await send({ type: 'answer', token: v.token, action, name: name.value, username: user.value });
      if (action !== 'save') return;
      if (r?.ok) done(v.update ? 'Password updated' : v.key ? 'Saved as a key' : 'Saved. Sesame has it from now on', v.update ? v.name : name.value || v.name, 3200);
      else { err.textContent = r?.error ?? 'Sesame was restarted. Sign in again to save.'; err.hidden = false; }
    };
    const card = el('div', { className: 'card' },
      el('div', { className: 'head' }, mark(''), el('div', {}, el('b', { textContent: v.update ? 'Update the password?' : v.key ? 'Save this as a key?' : 'Save this login?' }),
        el('p', { textContent: v.update ? (v.shared ? `${v.name}: changes it for all ${v.shared} addresses.` : `The saved one for ${v.name} is different.`) : v.key ? 'Sesame can then fill it in on your other devices.' : v.host }))),
      v.update ? null : el('label', {}, 'Name', name), v.update ? null : el('label', {}, 'Username', user),
      el('div', { className: 'row' }, el('button', { className: 'btn main', type: 'button', textContent: v.update ? 'Update' : 'Save', onclick: (e) => answer(e, 'save') }), el('button', { className: 'btn', type: 'button', textContent: 'Not now', onclick: (e) => answer(e, 'close') })),
      v.update || v.key ? null : el('button', { className: 'never', type: 'button', textContent: 'Never ask on this site', onclick: (e) => answer(e, 'never') }), err);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) answer(e, 'save'); if (e.key === 'Escape') answer(e, 'close'); });
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Sesame: save this login?');
    put(card);
  }

  function pill(cls, title, text, keep) {
    const card = el('div', { className: 'card pill' }, mark(cls), el('div', {}, el('b', { textContent: title }), text ? el('span', { textContent: text }) : null));
    card.setAttribute('role', 'status');
    put(card, keep);
    return card;
  }
  function done(title, text, ms = 1900) {
    const card = pill('shut', title, text, true);
    requestAnimationFrame(() => requestAnimationFrame(() => { card.querySelector('.shut').className = 'open'; }));
    bye = setTimeout(() => close(true), ms);
  }

  // ---- the chip under a password field ------------------------------------------------------------------
  let chip = null;
  const dropChip = () => { chip?.remove(); chip = null; };
  function keys(field, list, use) {
    dropChip();
    const { h, root } = host('');
    chip = h;
    const place = () => {
      if (!field.isConnected) return dropChip();
      const r = field.getBoundingClientRect();
      h.style.setProperty('top', `${Math.min(r.bottom + 6, innerHeight - 60)}px`, 'important');
      h.style.setProperty('left', `${Math.max(8, Math.min(r.left, innerWidth - 260))}px`, 'important');
      return undefined;
    };
    place();
    const card = el('div', { className: 'card keys' }, el('p', { textContent: 'Fill with Sesame' }), el('div', { className: 'list' }, ...list.map((k) => el('button', {
      className: 'pick', type: 'button', onclick: async (e) => { if (e.isTrusted) { await use(k.id); dropChip(); } },
    }, el('span', {}, k.label, k.sub ? el('small', { textContent: k.sub }) : null), el('i', { textContent: 'Fill' })))));
    root.append(card);
    const away = (e) => { if (e.composedPath().includes(h) || e.composedPath()[0] === field) return; dropChip(); removeEventListener('pointerdown', away, true); removeEventListener('scroll', place, true); };
    addEventListener('pointerdown', away, true);
    addEventListener('scroll', place, true);
    field.addEventListener('input', dropChip, { once: true });
  }

  return {
    keys,
    show(v, send) {
      accent = v.accent ?? accent;
      if (v.is === 'none') { if (now?.card.classList.contains('pill') && bye) return true; close(true); }
      if (v.is === 'working') { pill('busy', 'Signing in', v.name); bye = setTimeout(() => close(true), 15000); }
      if (v.is === 'done') done('You’re in', v.name);
      if (v.is === 'note') { pill('', v.title, v.text); bye = setTimeout(() => close(true), 6000); }
      if (v.is === 'ask') ask(v, send);
      if (v.is === 'save') save(v, send);
      return true;
    },
  };
})();
