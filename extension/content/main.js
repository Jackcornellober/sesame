// Watches one frame: tells the worker when it asks for a login, fills when told to, and notices when you type one yourself.
(() => {
  if (globalThis.sesameMain?.alive()) return;
  const page = globalThis.sesamePage, ui = globalThis.sesameUI, kinds = globalThis.sesameKinds;
  const born = Date.now();
  const isTop = window === top;
  const alive = () => !!chrome.runtime?.id;
  globalThis.sesameMain = { alive };
  const send = async (m) => { if (!alive()) { stop(); return null; } try { return await chrome.runtime.sendMessage(m); } catch { return null; } };

  // ---- what is this page asking for? --------------------------------------------------------------------
  let told = null, had = false, timer = 0, busy = false, filledAt = 0, cost = 0;

  function scan() {
    clearTimeout(timer);
    timer = 0;
    if (!alive()) return stop();
    if (!document.body || busy) return;
    const t0 = performance.now();
    const now = page.look();
    cost = performance.now() - t0;
    const el = now.pw ?? now.user ?? now.boxes?.[0] ?? now.admin ?? null;
    const complete = document.readyState === 'complete' || performance.now() > 4000;
    // The same form is reported once. After a fill, it is reported again only when it says no.
    const no = !!filledAt && !had && page.failed();
    if (told && told.step === now.step && told.el === el && told.no === no && told.complete === complete) return;
    if (now.step && now.step !== 'change') {
      if (filledAt && told?.el === el && !no) return;
      told = { step: now.step, el, no, complete };
      if (no) page.wipe(now.pw);
      send({ type: 'login', step: now.step, sure: now.sure, refused: !!no, title: document.title, kind: kinds.detect(document.title, document.body.innerText), born });
    } else if (complete) {
      told = { step: now.step, el, no, complete };
      send({ type: 'clear', step: now.step, born, failed: page.failed() && !page.signedIn(), in: page.signedIn(), title: document.title, kind: kinds.detect(document.title, document.body.innerText) });
    }
  }
  const soon = (ms = 120) => { if (!timer) timer = setTimeout(scan, Math.max(ms, cost * 15)); }; // heavy pages are looked at less often
  const watcher = new MutationObserver(() => soon());
  function start() {
    watcher.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'disabled', 'type'] });
    soon(30);
    setTimeout(soon, 4100);
  }
  function stop() { watcher.disconnect(); clearTimeout(timer); }
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start, { once: true }); else start();
  addEventListener('load', () => soon(150));
  let leaving = false;
  addEventListener('beforeunload', () => { leaving = true; setTimeout(() => { leaving = false; }, 60000); });
  addEventListener('pageshow', (e) => { if (e.persisted) { told = null; filledAt = 0; soon(); } });

  // ---- orders from the worker ---------------------------------------------------------------------------
  async function fill(m) {
    busy = true;
    had = page.failed();
    let r;
    try { r = await page.fill(m); } finally { busy = false; }
    if (r.main) {
      r.main.setAttribute('data-sesame-press', '');
      await send({ type: 'press' });
      delete r.main;
    }
    if (r.ok) {
      filledAt = Date.now();
      const mine = filledAt, step = m.step;
      // Still the same form a good while later, without a word: count it as not working.
      setTimeout(() => { if (alive() && !leaving && filledAt === mine && page.look().step === step) { filledAt = 0; send({ type: 'login', step, sure: true, refused: true, stuck: true, title: document.title, kind: '', born }); } }, 12000);
    }
    soon(300);
    return r;
  }
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return undefined;
    if (m.type === 'fill') { fill(m).then(reply, () => reply({ error: 'gone' })); return true; }
    if (m.type === 'state') { reply({ step: page.look().step, failed: page.failed() }); return undefined; }
    if (m.type === 'rescan') { told = null; filledAt = 0; soon(10); return undefined; }
    if (m.type === 'ui') { reply(document.body?.localName === 'frameset' || !document.documentElement ? false : ui.show(m.view, send)); return undefined; }
    return undefined;
  });

  // ---- noticing a login you type yourself ---------------------------------------------------------------
  // Only real key presses and clicks count, never events a page makes up, nor our own.
  let touchedAt = 0;
  const touch = () => { if (Date.now() - touchedAt > 500) { touchedAt = Date.now(); send({ type: 'touched' }); } };
  let gesture = 0, sentKey = '', keyed = '';
  function capture(from) {
    const near = from?.closest?.('form') ?? from?.form ?? null;
    let boxes = page.all('input').filter((i) => page.isSecret(i) && i.value && page.visible(i));
    if (near && boxes.some((b) => b.form === near)) boxes = boxes.filter((b) => b.form === near);
    if (!boxes.length) {
      const now = page.look();
      if (now.step === 'username' && now.user.value) send({ type: 'typed_user', username: now.user.value.trim() });
      return;
    }
    if (boxes.length > 3 || (keyed && boxes.some((b) => b.value === keyed))) return;
    let pw = boxes[0], kind = 'login';
    if (boxes.length > 1) {
      kind = 'change';
      const [a, b, c] = boxes;
      if (c && b.value === c.value && a.value !== b.value) pw = b;
      else if (!c && a.value === b.value) {
        pw = a;
        // Two equal boxes are a new password for this site only if the page is about its password.
        // Otherwise it is a password for something else, like the account a scanner saves to a folder with: a key.
        kind = /pass|security|sign-?up|regist|account/i.test(`${location.pathname} ${document.title} ${page.all('h1,h2,h3,legend').filter(page.visible).map((h) => h.innerText).join(' ')}`) ? 'new' : 'key';
      } else return;
    } else {
      const scope = pw.form ?? document;
      if (page.look().step !== 'password') kind = 'key';
      else if ([...scope.querySelectorAll('input,textarea')].filter((i) => (page.isText(i) || i.type === 'textarea') && page.visible(i)).length > 3) return;
    }
    const button = from !== pw && from instanceof Element && from.localName !== 'form';
    if (button && kind !== 'change' && kind !== 'new' && page.NOT.test(page.caption(from))) return;
    // A key counts only when you typed it yourself and sent the form it is in.
    if (kind === 'key' && (!page.revealed.has(pw) || (pw.form && from instanceof Element && from.closest('form') !== pw.form))) return;
    const username = (page.usernameFor(pw)?.value ?? '').trim();
    const key = `${username}\n${pw.value}\n${Math.floor(Date.now() / 1500)}`;
    if (key === sentKey) return;
    sentKey = key;
    send({ type: 'typed', kind, username, password: pw.value, formTo: page.sendsTo(pw, page.buttonFor(pw)), title: document.title, device: kinds.detect(document.title, document.body?.innerText), born });
    had = page.failed();
    filledAt = Date.now();
    setTimeout(soon, 400);
  }
  addEventListener('input', (e) => { const t = e.composedPath()[0]; if (e.isTrusted && t instanceof HTMLInputElement && t.type === 'password') page.revealed.add(t); }, true);
  addEventListener('keydown', (e) => {
    if (!e.isTrusted) return;
    const t = e.composedPath()[0];
    if (t instanceof Element && t.closest('sesame-ui')) return;
    gesture = Date.now();
    if (e.key === 'Enter') touch();
    if (e.key === 'Enter' && t instanceof HTMLInputElement) capture(t);
  }, true);
  addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    const t = e.composedPath()[0];
    // A click on our own card is not you typing a login: what follows it is our own sending.
    if (!(t instanceof Element) || t.closest('sesame-ui')) return;
    gesture = Date.now();
    touch();
    const b = t.closest('button,input[type=submit],input[type=button],input[type=image],a,[role=button],[onclick],[class*=btn i],[class*=button i]');
    if (!b) {
      // Menus are often plain list items.
      const text = page.clean(t.textContent);
      if (text.length < 20 && page.LOGOUT.test(text)) send({ type: 'signed_out', plainly: true });
      return;
    }
    const says = page.caption(b).slice(0, 60);
    if (page.LOGOUT.test(says)) return void send({ type: 'signed_out', plainly: true });
    // "To Login Screen" is the way in, even where the device calls it a logout behind the scenes.
    if (page.LOGIN.test(says)) send({ type: 'wants_in' });
    else if (page.LOGOUT.test(`${b.id} ${b.getAttribute('href') ?? ''}`)) return void send({ type: 'signed_out' });
    return void capture(b);
  }, true);
  addEventListener('submit', (e) => { if (e.isTrusted && Date.now() - gesture < 1000) capture(e.target); }, true);

  // ---- keys: a stored password for a field on a settings page -------------------------------------------
  addEventListener('focusin', async (e) => {
    const t = e.composedPath()[0];
    if (!(t instanceof HTMLInputElement) || t.type !== 'password' || busy) return;
    if (page.look().step === 'password') return;
    const r = await send({ type: 'keys' });
    if (r?.keys?.length && t.isConnected) ui.keys(t, r.keys, async (itemId) => {
      const s = await send({ type: 'key', itemId });
      if (s?.password) { busy = true; try { page.fillKey(t, s.username, s.password); keyed = t.value; } finally { busy = false; } }
      return !!s?.password;
    });
  }, true);
})();
