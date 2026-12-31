// Reading and filling login forms. Runs in the extension's isolated world, which page scripts can't reach.
globalThis.sesamePage ??= (() => {
  const LOGIN = /log-?\s?(in|on)\b|login|logon|sign-?\s?in\b|signin|anmeld|einlogg|connexion|se connecter|iniciar sesi|acceder|entrar|accedi|inlogg|aanmeld|ログイン|登录|登錄|로그인/i;
  const NEXT = /^(next|continue|weiter|suivant|siguiente|avanti|volgende|submit|ok|go|enter|→|›|»)$/i;
  const NOT = /forgot|reset|regist|sign-?\s?up|signup|create|cancel|show|hide|another|different|help|back\b|clear|google|microsoft|facebook|apple|github|passkey|sso\b/i;
  const LOGOUT = /log-?\s?(out|off)\b|logout|logoff|sign-?\s?(out|off)\b|signout|abmeld|déconnexion|cerrar sesi/i;
  const USER = /user|login|account|e-?mail|\bname\b|identifier|\buid\b|benutzer/i;
  const CODE = /otp|2fa|mfa|two.?factor|one.?time|verif\w* ?code|auth\w* ?code|security.?code|passcode|^code$|token/i;
  const FAILED = /(incorrect|invalid|wrong|bad|unknown) (e-?mail|user ?name|password|log-?in|credentials?|pin|code)|(log-?in|sign-?in|authentication|log ?on) (failed|error|incorrect|denied)|(password|user ?name|credentials|code).{0,40}(incorrect|invalid|wrong|not match|not valid)|too many (failed )?(attempts|tries)|(account|login) is locked/i;

  /** Everything matching, also inside web components. */
  const all = (sel) => roots().flatMap((r) => [...r.querySelectorAll(sel)]);
  let found = [], foundAt = -1;
  /** The document and every web component in it. Walked once per look, as pages can be huge. */
  function roots() {
    if (performance.now() - foundAt < 40 && found.length) return found;
    found = [];
    const walk = (root) => {
      found.push(root);
      for (const el of root.querySelectorAll('*')) {
        if (!el.localName.includes('-')) continue;
        try { const inner = chrome.dom.openOrClosedShadowRoot(el); if (inner) walk(inner); } catch { /* not allowed on this element */ }
      }
    };
    walk(document);
    foundAt = performance.now();
    return found;
  }
  const clean = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
  function visible(el) {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.opacity !== '0' && s.display !== 'none';
  }
  const revealed = new WeakSet(); // password boxes you typed in, which a "show password" button may turn into plain text
  const isSecret = (el) => el.type === 'password' || revealed.has(el);
  const usable = (el) => visible(el) && !el.disabled && !el.readOnly;
  const isText = (el) => /^(text|email|tel|number|)$/.test(el.type);
  const hints = (el) => `${el.name} ${el.id} ${el.placeholder ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.labels?.[0]?.innerText ?? ''}`;
  const caption = (b) => clean(b.innerText || b.value || b.getAttribute('aria-label') || b.title || b.alt);
  const parent = (el) => el.parentElement ?? (el.getRootNode() instanceof ShadowRoot ? el.getRootNode().host : null);

  const BUTTONS = 'button,input[type=submit],input[type=button],input[type=image],a,[role=button],[onclick],[class*=btn i],[class*=button i]';

  /** The button that signs in: in the same form, or in the nearest box around the field that has one. */
  function buttonFor(field) {
    const pick = (scope) => {
      const list = [...scope.querySelectorAll(BUTTONS)].filter((b) => visible(b) && !b.contains(field));
      const good = list.filter((b) => { const t = caption(b); return t.length < 40 && !NOT.test(t); });
      const named = (b) => LOGIN.test(caption(b)) || LOGIN.test(b.id);
      const submits = good.filter((b) => b.type === 'submit' || b.type === 'image');
      return submits.find(named) ?? good.find(named) ?? submits[0] ?? good.find((b) => NEXT.test(caption(b))) ?? null;
    };
    if (field.form) { const b = pick(field.form); if (b) return b; if ([...field.form.querySelectorAll('button,input[type=submit]')].some((x) => x.type === 'submit' && visible(x))) return null; }
    for (let e = parent(field), i = 0; e && i < 8; e = parent(e), i++) { const b = pick(e); if (b) return b; }
    return null;
  }

  function usernameFor(pw) {
    const scope = pw.form ?? pw.getRootNode();
    const before = [...scope.querySelectorAll('input,select')].filter((i) => (i instanceof HTMLSelectElement || isText(i)) && visible(i)
      && (i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING));
    return before.find((i) => /username/.test(i.autocomplete)) ?? before.findLast((i) => USER.test(hints(i))) ?? before.findLast((i) => i instanceof HTMLInputElement) ?? null;
  }

  const signedIn = () => all('a,button,[onclick],[role=button],input[type=button],input[type=submit]').some((e) => LOGOUT.test(`${(e.textContent || e.value || '').slice(0, 200)} ${e.getAttribute('aria-label') ?? ''} ${e.title} ${e.id} ${e.getAttribute('href') ?? ''}`) && visible(e));

  /** Something on the page has to call it a login, so a settings page with a password box is left alone. */
  function saysLogin(field, button) {
    const f = field.form;
    if (button && LOGIN.test(`${caption(button)} ${button.id} ${button.getAttribute('onclick') ?? ''} ${button.getAttribute('href') ?? ''}`)) return true;
    if (f && LOGIN.test(`${f.id} ${f.getAttribute('name') ?? ''} ${f.className} ${f.getAttribute('action') ?? ''}`)) return true;
    if (button && !NEXT.test(caption(button))) return false;
    const weak = (x) => LOGIN.test(x) && !/setting|security|profile|preference|change|delete/i.test(x);
    if (weak(`${location.pathname} ${document.title}`) || all('h1,h2,h3,legend').some((h) => visible(h) && weak(h.innerText))) return true;
    // Device pages often have plain text for a heading. On a small page with one box, a line saying "login" will do.
    if (!button || field.type !== 'password' || usernameFor(field)) return false;
    const text = document.body.innerText;
    return text.length < 800 && !/delete|remove|erase|change|new password|re-?type|confirm/i.test(text) && text.split('\n').some((l) => l.trim().length < 40 && weak(l));
  }

  const ADMIN = /\badmin(istrator)?\b/i;
  const besides = (r) => clean(r.labels?.[0]?.innerText || r.getAttribute('aria-label') || r.nextSibling?.textContent || r.nextElementSibling?.innerText || r.closest('td,li')?.innerText || '');
  /** "Public User or Administrator?" before the password page, as on Konica Minolta. */
  function rolePick() {
    const radios = all('input[type=radio]').filter((r) => visible(r) && !r.disabled);
    const admins = radios.filter((r) => ADMIN.test(besides(r)) && besides(r).length < 40);
    if (admins.length !== 1) return null;
    const [admin] = admins, group = radios.filter((r) => r.name === admin.name && r.form === admin.form);
    if (group.length < 2 || group.length > 5 || !group.some((r) => /public|user|guest|general/i.test(besides(r)))) return null;
    const button = buttonFor(admin);
    return button && LOGIN.test(caption(button)) && !signedIn() ? { step: 'role', sure: true, admin, button } : null;
  }

  /**
   * What this page is asking for: {step:'role'|'password'|'username'|'code'|'change'|'', sure, ...elements}.
   * sure=false means it might be a login: offer, but don't act.
   */
  function look() {
    const passwords = all('input').filter((i) => isSecret(i) && usable(i));
    if (passwords.length) {
      const groups = new Map();
      for (const p of passwords) { const k = p.form ?? p.getRootNode(); groups.set(k, [...(groups.get(k) ?? []), p]); }
      for (const [, g] of groups) {
        if (g.length !== 1) continue;
        const [pw] = g;
        const texts = [...(pw.form ?? pw.getRootNode()).querySelectorAll('input,textarea')].filter((i) => (isText(i) || i.type === 'textarea') && visible(i));
        if (texts.length > 2) continue;
        const button = buttonFor(pw);
        // Some login pages, Yealink's among them, say "new password" just to keep browsers from filling. Believe the button.
        if (/new-password/.test(pw.autocomplete) && !(button && LOGIN.test(caption(button)))) continue;
        const says = saysLogin(pw, button);
        if (signedIn() || (!says && texts.length > 1)) continue;
        return { step: 'password', sure: says, pw, user: usernameFor(pw), button };
      }
      return { step: passwords.length > 1 || passwords.some((p) => /new-password/.test(p.autocomplete)) ? 'change' : '', sure: false };
    }
    const role = rolePick();
    if (role) return role;
    const texts = all('input').filter((i) => isText(i) && usable(i));
    const boxes = texts.filter((i) => i.maxLength === 1);
    if (boxes.length >= 6 && boxes.length <= 8) return { step: 'code', sure: true, boxes, button: buttonFor(boxes.at(-1)) };
    const code = texts.find((i) => /one-time-code/.test(i.autocomplete)) ?? (texts.length <= 2 ? texts.find((i) => CODE.test(clean(`${i.name}`)) || CODE.test(i.id)) : null);
    if (code && !signedIn()) return { step: 'code', sure: /one-time-code/.test(code.autocomplete) || ![code.name, code.id].every((x) => !x || /^(code|token)$/i.test(x)), boxes: [code], button: buttonFor(code) };
    const names = texts.filter((i) => i.type !== 'number' && i.type !== 'search' && (/username|email/.test(i.autocomplete) || i.type === 'email' || USER.test(hints(i))));
    if (names.length === 1) {
      const [user] = names;
      const inForm = user.form ? [...user.form.querySelectorAll('input,textarea')].filter((i) => (isText(i) || i.type === 'textarea') && visible(i)).length : texts.length;
      const button = buttonFor(user);
      if (inForm === 1 && button && !signedIn()) {
        if (saysLogin(user, button)) return { step: 'username', sure: true, user, button };
        // "Email or username" and a Next button, and nothing else, is a first login step too.
        if (NEXT.test(caption(button)) && (/username/.test(user.autocomplete) || /user.?name|login|account/i.test(hints(user)))) return { step: 'username', sure: true, user, button };
      }
    }
    return { step: '', sure: false };
  }

  const failed = () => FAILED.test(document.body?.innerText ?? '') || all('[id*=error i],[class*=error i],[role=alert]').some((e) => visible(e) && FAILED.test(e.innerText));

  function setValue(el, value) {
    if (el instanceof HTMLSelectElement) {
      const o = [...el.options].find((x) => x.value === value || clean(x.text).toLowerCase() === value.toLowerCase());
      if (!o) return;
      el.value = o.value;
    } else {
      el.focus({ preventScroll: true });
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
    }
    for (const type of ['keydown', 'input', 'keyup', 'change']) {
      el.dispatchEvent(type.startsWith('key') ? new KeyboardEvent(type, { bubbles: true }) : new Event(type, { bubbles: true, composed: true }));
    }
  }
  const wipe = (el) => { if (el?.isConnected) Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ''); };

  /** Where the form will send, when it is a real form post. */
  function sendsTo(field, button) {
    const raw = button?.getAttribute('formaction') ?? field?.form?.getAttribute('action');
    if (!raw || /^javascript:/i.test(raw)) return location.origin;
    try { return new URL(raw, document.baseURI).origin; } catch { return location.origin; }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function press(field, find) {
    let button = find();
    // Many pages switch the button on only after they have noticed the typing.
    for (let i = 0; button && (button.disabled || button.getAttribute('aria-disabled') === 'true') && i < 60; i++) { await sleep(25); button = find(); }
    if (button && /^javascript:/i.test(button.getAttribute('href') ?? '')) return { main: button };
    if (button) button.click();
    else if (field.form) { try { field.form.requestSubmit(); } catch { field.form.submit(); } } else {
      for (const t of ['keydown', 'keypress', 'keyup']) field.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, composed: true, cancelable: true }));
    }
    return {};
  }

  /** Fills the step the page is on and submits it. Returns {ok} or {error}. */
  async function fill({ step, username, password, code, formTo = [], anywhere = false }) {
    const now = look();
    if (now.step !== step) return { error: 'gone' };
    if (step === 'role') {
      if (!now.admin.checked) now.admin.click();
      await sleep(60);
      // Some pages show the password box as soon as Administrator is picked.
      if (look().step !== 'role') return { ok: true };
      return { ok: true, ...await press(now.admin, () => buttonFor(now.admin)) };
    }
    if (step === 'username') {
      setValue(now.user, username);
      return { ok: true, ...await press(now.user, () => buttonFor(now.user)) };
    }
    if (step === 'code') {
      if (now.boxes.length === 1) setValue(now.boxes[0], code);
      else now.boxes.forEach((b, i) => setValue(b, code[i] ?? ''));
      return { ok: true, ...await press(now.boxes.at(-1), () => (now.boxes[0].isConnected ? buttonFor(now.boxes.at(-1)) : null)) };
    }
    const to = sendsTo(now.pw, now.button);
    if (!anywhere && to !== location.origin && !formTo.includes(to)) return { error: 'elsewhere', to };
    if (now.user && username && now.user.value !== username) setValue(now.user, username);
    setValue(now.pw, password);
    const r = await press(now.pw, () => buttonFor(now.pw));
    setTimeout(() => { if (now.pw.value === password) wipe(now.pw); }, 2500);
    return { ok: true, ...r };
  }

  /** Puts a stored key in a settings field, and in the "retype" field after it. */
  function fillKey(field, username, password) {
    if (field?.type !== 'password' || !field.isConnected) return false;
    const list = all('input[type=password]').filter(usable);
    const next = list[list.indexOf(field) + 1];
    const user = usernameFor(field);
    if (user instanceof HTMLInputElement && !user.value && USER.test(hints(user)) && username) setValue(user, username);
    setValue(field, password);
    if (next && next.form === field.form && /confirm|re-?type|repeat|again|verify|2$/i.test(`${hints(next)} ${clean(next.closest('tr,dl,p,div')?.innerText)}`.trim())) setValue(next, password);
    return true;
  }

  return { all, look, revealed, isSecret, failed, visible, clean, usernameFor, fill, fillKey, wipe, sendsTo, caption, LOGOUT, LOGIN, NOT, signedIn, isText, buttonFor };
})();
