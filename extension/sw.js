import { ask } from './lib/helper.js';
import { covers, hostOf, kinds, originOf } from './lib/sites.js';
import { clearFailed, db, hasFailed, itemsFor, learn, note, ready, refresh, save, setFailed, setInside, vault } from './lib/state.js';
import { api, certs, rememberKey } from './lib/api.js';
import { restart } from './lib/restart.js';
import { checkUpdate, dueForCheck } from './lib/update.js';

const tabs = new Map(); // tabId -> what is going on there
const tab = (id) => { if (!tabs.has(id)) tabs.set(id, {}); return tabs.get(id); };
chrome.tabs.onRemoved.addListener((id) => tabs.delete(id));

const toFrame = (tabId, frameId, m, documentId) => chrome.tabs.sendMessage(tabId, m, documentId ? { documentId } : { frameId }).catch(() => null);
/** Shows a card in the top frame. Old frameset pages can't hold one there, so then in the frame that asked. */
async function show(tabId, view, frameId = 0) {
  view.accent = db.prefs.accent;
  if (await toFrame(tabId, 0, { type: 'ui', view }) === true || !frameId) return;
  await toFrame(tabId, frameId, { type: 'ui', view });
}

// ---- what the page is loading -------------------------------------------------------------------------------

const ANY = { urls: ['http://*/*', 'https://*/*'] };
chrome.webRequest.onBeforeRequest.addListener((d) => {
  if (d.tabId < 0) return;
  const t = tab(d.tabId);
  t.asked = Date.now();
  if (d.type === 'xmlhttprequest') { (t.loading ??= new Set()).add(d.requestId); t.net = Date.now(); }
}, ANY);
const loaded = (d) => { const t = tabs.get(d.tabId); if (t?.loading?.delete(d.requestId)) t.net = Date.now(); };
chrome.webRequest.onCompleted.addListener(loaded, { ...ANY, types: ['xmlhttprequest'] });
chrome.webRequest.onErrorOccurred.addListener(loaded, { ...ANY, types: ['xmlhttprequest'] });

/** Waits until the page has what it asked for. Some login pages first fetch a key to encrypt the password with. */
async function settled(t, ms = 4000) {
  const end = Date.now() + ms;
  while (t.net && Date.now() < end && (t.loading.size || Date.now() - t.net < 300)) await new Promise((r) => setTimeout(r, 50));
}

/** Leaving a login of yours keeps you out. Leaving a guest session, or a logout on the way to the login page, doesn't. */
function signedOut(t, host, plainly) {
  if (plainly) t.wantsIn = null;
  if (t.wantsIn?.host === host && Date.now() - t.wantsIn.at < 120000) return;
  if (!db.inside[host]) return;
  delete db.inside[host];
  save('inside');
  t.out = { host, at: Date.now() };
  t.attempt = t.last = null;
  t.signedIn = '';
}

/**
 * The login worked and went away, then you clicked something and it is back: that click was a logout, whatever the
 * button looked like. Without a click in between it is the site changing its mind, as after a wrong password.
 */
function cameBack(a, t, m, origin) {
  if (!a?.done || m.refused || a.origin !== origin || a.step === 'role' || !(t.touched > a.done)) return false;
  // A page with a logout button that wasn't pressed, now asking again on the way to another page: the session ran out.
  if (a.sawIn && m.born > a.at && wantedPage(t, origin, 0)) return false;
  return Date.now() - a.done < RECENT || (m.born <= a.at && Date.now() - t.touched < 10000);
}

// ---- a page asks for a login --------------------------------------------------------------------------------

// Opening an address like this again could repeat an action, so it is never reopened after signing in.
const ACTS = /[?&](key|cmd|command|action|act|do|op|number|phonecfg)=|reboot|restart|reset|delete|remove|erase|log-?(out|off)|sign-?(out|off)/i;
const RECENT = 20000;

const nameFor = (item, origin) => db.siteInfo[origin]?.name || (item.sites.length === 1 ? item.name : '') || item.name;
const choice = (item) => ({ id: item.id, label: item.username || item.name, sub: item.username && item.name !== item.username ? item.name : '' });

async function onLogin(m, sender) {
  const tabId = sender.tab.id, frameId = sender.frameId, origin = originOf(sender.url), t = tab(tabId);
  if (!origin) return;
  // A login page tucked inside another site's page is left alone.
  if (frameId && hostOf(originOf(sender.tab.url)) !== hostOf(origin)) return;
  await refresh();
  if (vault.error) return;
  // The page was replaced before anything was filled in: start over on the new one.
  if (t.attempt && !t.attempt.sent && m.born > t.attempt.at) t.attempt = null;
  if (cameBack(t.attempt, t, m, origin)) signedOut(t, new URL(origin).hostname);
  const { attempt: a } = t;
  const mine = a && a.origin === origin && a.step === m.step && Date.now() - a.at < RECENT && (!a.done || m.refused || Date.now() - a.done < (a.sawIn ? 1500 : RECENT));
  const leaving = t.out && t.out.host === new URL(origin).hostname && Date.now() - t.out.at < RECENT;
  if (t.typed && (m.refused || (!mine && t.typed.origin === origin && m.born > t.typed.at && t.typed.step === m.step))) t.typed = null;

  if (t.ask?.is === 'save' && t.ask.origin === origin && Date.now() - t.ask.at < RECENT) { t.ask = null; show(tabId, { is: 'none' }); }
  if (mine && !leaving && !m.refused && !a.done && m.born <= a.at) return;
  const list = itemsFor(origin);
  const base = { doc: sender.documentId, tabId, frameId, origin, step: m.step, title: m.title, kind: m.kind };
  // Picking Administrator can't be refused. Seeing the choice again means someone pressed Cancel, so leave it.
  if (mine && m.step === 'role' && !leaving) { t.attempt = null; return show(tabId, { is: 'none' }, frameId); }
  if (mine && !leaving && (m.refused || m.born > a.at || a.done)) {
    if (!m.refused) {
      // App pages can show their login for a moment before they notice that you are in.
      if (a.judging) return;
      a.judging = true;
      await settled(t);
      const s = await toFrame(tabId, frameId, { type: 'state' }, sender.documentId);
      a.judging = false;
      if (t.attempt !== a || s?.step !== m.step) return;
    }
    const silent = m.stuck && (t.asked ?? 0) < a.at;
    const item = list.find((i) => i.id === a.itemId);
    t.attempt = null;
    // The page sent nothing at all, so nobody has turned the password down.
    if (item && silent) {
      note('stuck', item, origin);
      return offer({ ...base, list, reason: 'stuck', item });
    }
    if (item) {
      setFailed(item.id, origin);
      note('refused', item, origin);
      return offer({ ...base, list, reason: m.step === 'code' ? 'code' : m.stuck ? 'unsure' : 'refused', item });
    }
  }
  if (m.step === 'role' && !leaving && a?.origin === origin) {
    // Back at the first page right after a password: that was a no.
    if (a.step === 'password' && !(a.done && a.sawIn) && Date.now() - a.at < RECENT) {
      const item = list.find((i) => i.id === a.itemId);
      t.attempt = null;
      if (item) {
        setFailed(item.id, origin);
        note('refused', item, origin);
        return offer({ ...base, list, reason: 'refused', item });
      }
    }
  }
  if (m.refused) return;
  if (!list.length) return suggest(base);
  const forced = t.force ? list.find((i) => i.id === t.force) : null;
  t.force = '';
  if (db.prefs.paused && !forced) return;

  const last = t.last && Date.now() - t.last.at < 300000 ? list.find((i) => i.id === t.last.itemId) : null;
  if (m.step === 'code') {
    const item = last ?? (list.length === 1 ? list[0] : null);
    // A box merely called "code" could be a coupon. It counts right after a password, before you are in.
    if (!m.sure && (!a || a.done)) return;
    if (item?.hasTotp && db.prefs.ask && !last) return offer({ ...base, list: [item], reason: 'ready' });
    if (item?.hasTotp) await enter({ ...base, item });
    return;
  }
  const able = list.filter((i) => i.hasPassword);
  if (!able.length) return;
  if (leaving && !db.prefs.ask) return offer({ ...base, list: able, reason: 'signed_out' });
  // Someone is typing here already: don't take over.
  if (t.typed) return;
  // On a two-step login, the name you typed first decides whose password belongs here.
  const named = m.step === 'password' && t.typedUser?.origin === origin && Date.now() - t.typedUser.at < 120000 ? t.typedUser.username.toLowerCase() : '';
  const item = forced ?? (named ? able.find((i) => i.username.toLowerCase() === named) : last ?? (able.length === 1 || able[0].primary ? able[0] : null));
  if (named && !item) return;
  if (!item && !db.prefs.ask) return offer({ ...base, list: able, reason: 'several' });
  if (m.step === 'role' && !forced && item?.username && !/admin/i.test(item.username)) return;
  if (item && hasFailed(item.id, origin)) return offer({ ...base, list: able, reason: 'before', item });
  // The password page right after a username page needs no further proof that it is a login.
  const following = last && /^(username|role)$/.test(a?.step) && a.origin === origin;
  // One click covers the whole login, however many pages it takes.
  if (db.prefs.ask && !forced && (leaving || !following)) return offer({ ...base, list: named ? [item] : able, reason: 'ready' });
  if (!forced && (!item.auto || !(m.sure || following))) return offer({ ...base, list: able, reason: 'ask' });
  // Signing in works but the page keeps coming back: stop going round in circles.
  t.rounds = (t.rounds ?? []).filter((x) => Date.now() - x < 60000);
  if (t.rounds.length >= 8) return offer({ ...base, list: able, reason: 'loop', item });
  t.rounds.push(Date.now());
  const other = () => [...tabs.values()].some((x) => x !== t && x.attempt && !x.attempt.done && x.attempt.itemId === item.id && x.attempt.origin === origin && Date.now() - x.attempt.at < RECENT);
  while (other()) await new Promise((r) => setTimeout(r, 100));
  if (hasFailed(item.id, origin)) return offer({ ...base, list: able, reason: 'before', item });
  await enter({ ...base, item });
}

async function enter({ doc, tabId, frameId, origin, step, item, title, kind, wanted, anywhere = false }) {
  const t = tab(tabId);
  const again = t.attempt && !t.attempt.done && t.attempt.itemId === item.id && t.attempt.origin === origin;
  t.attempt = { itemId: item.id, origin, step, frameId, at: Date.now(), wanted: again ? t.attempt.wanted : wanted ?? wantedPage(t, origin, frameId) };
  t.last = { itemId: item.id, at: Date.now() };
  t.out = t.typedUser = null;
  t.ask = null;
  const { attempt } = t;
  learn(origin, { title, kind, name: item.sites.length === 1 ? item.name : '' });
  show(tabId, { is: 'working', name: nameFor(item, origin) }, frameId);
  await settled(t);
  if (t.attempt !== attempt) return undefined;
  let secret;
  try {
    if (step === 'code') {
      let c = await ask('totp', { itemId: item.id, site: origin });
      if (c.remaining < 3) { await new Promise((r) => setTimeout(r, c.remaining * 1000 + 300)); c = await ask('totp', { itemId: item.id, site: origin }); }
      secret = { code: c.code };
    } else if (step === 'role') secret = {};
    else if (step === 'username') secret = { username: item.username };
    else secret = await ask('secret', { itemId: item.id, site: origin });
  } catch (e) {
    t.attempt = null;
    return show(tabId, { is: 'note', title: 'Couldn’t sign in', text: e.message }, frameId);
  }
  attempt.at = Date.now();
  attempt.sent = true;
  const r = await toFrame(tabId, frameId, { type: 'fill', step, username: secret.username, password: secret.password, code: secret.code, formTo: item.formTo, anywhere }, doc);
  // No answer usually means the page moved on because the sign-in was sent.
  if (r?.error && t.attempt === attempt) {
    t.attempt = null;
    if (r.error === 'elsewhere') return offer({ doc, tabId, frameId, origin, step, title, kind, list: [item], reason: 'elsewhere', to: r.to });
    show(tabId, { is: 'none' }, frameId);
  }
  return undefined;
}

/** The page you were heading for when the login got in the way. */
function wantedPage(t, origin, frameId) {
  if (!db.prefs.returnTo || frameId) return '';
  const from = t.hop && Date.now() - t.hop.at < 60000 ? t.hop.from : t.sent && Date.now() - t.sent.at < 60000 ? t.sent.from : '';
  if (!from || originOf(from) !== origin || ACTS.test(from)) return '';
  const u = new URL(from);
  return u.pathname + u.search === '/' ? '' : from;
}

function offer({ doc, tabId, frameId, origin, step, title, kind, list, reason, item, to }) {
  const t = tab(tabId);
  if (reason === 'ready' && (t.waved === doc || (t.ask?.reason === 'ready' && t.ask.doc === doc && t.ask.step === step))) return undefined;
  // The page you were heading for is noted now, as the click can come much later.
  t.ask = { doc, token: crypto.randomUUID(), frameId, origin, step, title, kind, to, reason, is: 'login', wanted: t.attempt?.wanted || wantedPage(t, origin, frameId) };
  const name = item ? nameFor(item, origin) : db.siteInfo[origin]?.name || (list.length === 1 ? list[0].name : hostOf(origin));
  return show(tabId, { is: 'ask', token: t.ask.token, reason, name, to: to ? hostOf(to) : '', choices: list.filter((i) => step === 'code' || i.hasPassword).slice(0, 6).map(choice) }, frameId);
}

/** A device you haven't saved that looks like one you have: offer that login. */
function suggest(base) {
  const { tabId, frameId, origin, kind, step } = base;
  if (step !== 'password' || !kind || !kinds.isLocal(new URL(origin).hostname) || db.prefs.never.includes(origin) || db.prefs.paused) return undefined;
  const t = tab(tabId);
  if (t.declined === origin) return undefined;
  const like = vault.items.filter((i) => i.type === 'site' && i.hasPassword && i.sites.some((s) => kinds.isLocal(new URL(s).hostname)) && (i.kind === kind || i.sites.some((s) => db.siteInfo[s]?.kind === kind)));
  if (!like.length) return undefined;
  t.ask = { token: crypto.randomUUID(), ...base, is: 'suggest' };
  return show(tabId, { is: 'ask', token: t.ask.token, reason: 'similar', name: kinds.label(kind), choices: like.slice(0, 4).map((i) => ({ id: i.id, label: i.name, sub: i.username })) }, frameId);
}

async function onAnswer(m, sender) {
  const tabId = sender.tab.id, t = tab(tabId), q = t.ask;
  if (!q || q.token !== m.token) return { error: 'This card is out of date. Reload the page.' };
  t.ask = null;
  if (m.action === 'close') { if (q.is === 'suggest') t.declined = q.origin; if (q.reason === 'ready') t.waved = q.doc; return {}; }
  if (q.is === 'save') return saveTyped(tabId, q, m);
  await refresh();
  let item = vault.items.find((i) => i.id === m.itemId);
  if (!item) return { error: 'That login is no longer saved.' };
  if (q.is === 'suggest') item = (await ask('put', { item: { id: item.id, kind: item.kind || q.kind, sites: [...item.sites, q.origin] } })).item;
  clearFailed(item.id, q.origin);
  await enter({ ...q, tabId, item, anywhere: !!q.to });
  if (q.to && !item.formTo.includes(q.to)) await ask('put', { item: { id: item.id, formTo: [...item.formTo, q.to] } });
  return {};
}

// ---- a page no longer asks ----------------------------------------------------------------------------------

async function onClear(m, sender) {
  const tabId = sender.tab.id, t = tab(tabId), a = t.attempt;
  const settles = (x) => x && (sender.frameId === x.frameId || (!sender.frameId && m.born > x.at));
  // A sign-out link that shows up a page later still proves that it worked.
  if (a?.done && m.in && originOf(sender.url) === a.origin) a.sawIn = true;
  if (a && !a.done && a.step !== 'role' && settles(a) && !(m.failed && m.born > a.at)) {
    a.done = Date.now();
    a.sawIn = m.in;
    t.signedIn = a.origin;
    setInside(a.origin);
    rememberKey(a.origin, vault.items.find((i) => i.id === a.itemId));
    const item = vault.items.find((i) => i.id === a.itemId);
    if (item) {
      clearFailed(item.id, a.origin);
      note('in', item, a.origin);
      learn(a.origin, { path: '' });
      ask('used', { itemId: item.id, at: Date.now() }).catch(() => {});
      // Go on to the page that was wanted, unless the site already did.
      if (a.wanted && !sender.frameId && originOf(sender.url) === a.origin && sender.url !== a.wanted) {
        t.greet = nameFor(item, a.origin);
        chrome.tabs.update(tabId, { url: a.wanted }).catch(() => {});
      } else show(tabId, { is: 'done', name: nameFor(item, a.origin) }, a.frameId);
    }
  } else if (t.greet && !sender.frameId) { show(tabId, { is: 'done', name: t.greet }); t.greet = ''; }
  const c = t.typed;
  if (c && c.kind === 'login' && settles(c)) {
    if (m.failed) { t.typed = null; return; }
    t.typed = null;
    await offerSave(tabId, c, new URL(sender.url).hostname);
  } else if (t.ask?.is === 'save' && !sender.frameId && m.born > t.ask.at) {
    // Sign-ins often hop through a page or two. The card comes along, on the same site.
    if ([t.ask.landed, new URL(t.ask.origin).hostname].includes(new URL(sender.url).hostname)) show(tabId, t.ask.view);
  } else if (t.ask && t.ask.is !== 'save' && m.born > (t.ask.at ?? 0) && sender.frameId === t.ask.frameId) { t.ask = null; show(tabId, { is: 'none' }); }
}

// ---- you typed a login yourself -----------------------------------------------------------------------------

/** One site, or two hosts of one domain, as with a separate login host. */
function related(a, b) {
  if (a === b) return true;
  const [x, y] = [a, b].map((o) => new URL(o).hostname);
  const tail = (h) => h.split('.').slice(-2).join('.');
  return /[a-z]$/i.test(x) && x.includes('.') && tail(x) === tail(y);
}

function onTyped(m, sender) {
  const tabId = sender.tab.id, t = tab(tabId), origin = originOf(sender.url);
  if (!origin || !m.password || m.password.length > 1000) return;
  if (sender.frameId && hostOf(originOf(sender.tab.url)) !== hostOf(origin)) return;
  const username = m.username || (t.typedUser && Date.now() - t.typedUser.at < 120000 && related(t.typedUser.origin, origin) ? t.typedUser.username : '');
  t.attempt = null;
  if (t.ask) show(tabId, { is: 'none' }, sender.frameId);
  t.ask = null;
  const c = t.typed = { at: Date.now(), kind: m.kind, step: 'password', origin, frameId: sender.frameId, username, password: m.password, formTo: m.formTo, title: m.title, device: m.device };
  // Change-password pages rarely go away afterwards, so look for a complaint instead.
  if (m.kind !== 'login') {
    setTimeout(async () => {
      if (t.typed !== c) return;
      t.typed = null;
      const s = await toFrame(tabId, c.frameId, { type: 'state' });
      if (!s?.failed) offerSave(tabId, c);
    }, 2500);
  }
  setTimeout(() => { if (t.typed === c) t.typed = null; }, 120000);
}

/** A password typed into a device's settings, such as a scanner's folder account: offer to keep it as a key. */
async function offerKey(tabId, c) {
  if (db.prefs.paused || !kinds.isLocal(new URL(c.origin).hostname)) return;
  await refresh();
  // Only on devices you have saved, and never the device's own login typed somewhere else.
  if (vault.error || !itemsFor(c.origin).length) return;
  for (const i of itemsFor(c.origin)) if ((await ask('match', { site: c.origin, username: i.username, password: c.password }).catch(() => null))?.status === 'known') return;
  const keys = vault.items.filter((i) => i.type === 'key' && i.hasPassword), same = (i) => i.username.toLowerCase() === c.username.toLowerCase();
  let old = null;
  for (const k of keys) {
    const known = (await ask('reveal', { itemId: k.id }).catch(() => null))?.password === c.password;
    if (known && (same(k) || !c.username)) return;
    if (!known && c.username && same(k)) old = k;
  }
  const view = { is: 'save', key: true, token: crypto.randomUUID(), update: !!old, name: old?.name ?? (c.username || 'Network folder password'), username: c.username, shared: 0, local: true, host: hostOf(c.origin) };
  tab(tabId).ask = { ...c, kind: 'key', is: 'save', at: Date.now(), itemId: old?.id, token: view.token, view };
  show(tabId, view, c.frameId);
}

async function offerSave(tabId, c, landed = '') {
  if (c.kind === 'key') return offerKey(tabId, c);
  if (c.kind === 'login') setInside(c.origin);
  if (db.prefs.never.includes(c.origin)) return;
  await refresh();
  if (vault.error) return;
  let { username } = c;
  const saved = itemsFor(c.origin);
  // Another account's password being set on a site you are signed in to is not that site's own.
  if (c.kind !== 'login' && username && saved.length && !saved.some((i) => i.username.toLowerCase() === username.toLowerCase())) return offerKey(tabId, c);
  if (!username && c.kind !== 'login') username = (saved.find((i) => i.id === tab(tabId).last?.itemId) ?? (saved.length === 1 ? saved[0] : null))?.username ?? '';
  const r = await ask('match', { site: c.origin, username, password: c.password }).catch(() => null);
  if (!r) return;
  if (r.status === 'known') {
    const item = vault.items.find((i) => i.id === r.itemId);
    if (item) { clearFailed(item.id, c.origin); learn(c.origin, { title: c.title, kind: c.device }); rememberKey(c.origin, item); }
    return;
  }
  const item = vault.items.find((i) => i.id === r.itemId);
  // "Change password" for something never saved, or a brand-new account without a name: only worth asking when clear.
  if (c.kind === 'change' && r.status !== 'changed') return;
  const t = tab(tabId);
  const view = {
    is: 'save', token: crypto.randomUUID(), update: r.status === 'changed', name: item ? nameFor(item, c.origin) : suggestName(c), username,
    shared: item && item.sites.length > 1 ? item.sites.length : 0, local: kinds.isLocal(new URL(c.origin).hostname), host: hostOf(c.origin),
  };
  t.ask = { ...c, landed, is: 'save', at: Date.now(), itemId: r.itemId, username, token: view.token, view };
  show(tabId, view, c.frameId);
}

function suggestName(c) {
  const { hostname } = new URL(c.origin);
  const brand = kinds.label(c.device);
  const title = (c.title ?? '').replace(/\b(log ?-?in|sign ?-?in|log ?on|welcome( to)?|home ?page|please)\b/gi, '').replace(/^[\s|:–—-]+|[\s|:–—-]+$/g, '').trim();
  if (kinds.isLocal(hostname)) return brand ? (title.length > 2 && title.length < 30 ? title : brand) : title.slice(0, 40) || hostname;
  const word = hostname.replace(/^www\./, '').split('.').at(-2) ?? hostname;
  return title.split(/\s[|–—·-]\s/).find((p) => p.toLowerCase().replace(/\s/g, '').includes(word)) ?? word[0].toUpperCase() + word.slice(1);
}

async function saveTyped(tabId, q, m) {
  if (m.action === 'never') { db.prefs.never.push(q.origin); await save('prefs'); return {}; }
  try {
    const formTo = q.formTo && q.formTo !== q.origin ? [q.formTo] : [];
    const fields = q.itemId ? { id: q.itemId, password: q.password } : q.kind === 'key' ? { type: 'key', name: m.name?.trim() || q.view.name, username: (m.username ?? q.username).trim(), password: q.password, sites: [], note: '' } : { type: 'site', name: m.name?.trim() || q.view.name, kind: q.device, username: (m.username ?? q.username).trim(), password: q.password, sites: [q.origin], formTo, auto: true, note: '' };
    const { item } = await ask('put', { item: fields });
    clearFailed(item.id);
    if (q.kind !== 'key') rememberKey(q.origin, item);
    if (q.kind !== 'key') learn(q.origin, { title: q.title, kind: q.device, name: item.sites.length === 1 ? item.name : '' });
    note(q.itemId ? 'updated' : 'saved', item, q.origin);
    await refresh();
    return { ok: true };
  } catch (e) {
    tab(tabId).ask = q;
    return { error: e.message };
  }
}

// ---- keys on settings pages ---------------------------------------------------------------------------------

async function onKeys(sender) {
  const origin = originOf(sender.url);
  if (sender.frameId && hostOf(originOf(sender.tab.url)) !== hostOf(origin)) return { keys: [] };
  await refresh();
  // Only on sites you have saved, so a stray web page never gets the offer.
  if (!itemsFor(origin).length) return { keys: [] };
  return { keys: vault.items.filter((i) => i.type === 'key' && i.hasPassword).map((i) => ({ id: i.id, label: i.name, sub: i.username })) };
}

async function onKey(m, sender) {
  const origin = originOf(sender.url);
  const item = vault.items.find((i) => i.id === m.itemId && i.type === 'key');
  if (!item) return {};
  const s = await ask('secret', { itemId: item.id, site: origin });
  ask('used', { itemId: item.id, at: Date.now() }).catch(() => {});
  note('key', item, origin);
  return { username: s.username, password: s.password };
}

// ---- following the tab --------------------------------------------------------------------------------------

const EVERY = { urls: ['http://*/*', 'https://*/*'] };
chrome.webRequest.onBeforeRequest.addListener((d) => { if (d.tabId >= 0 && tab(d.tabId).req?.id !== d.requestId) { const t = tab(d.tabId); t.req = { id: d.requestId, from: d.method === 'GET' ? d.url : '' }; t.hopNow = null; } }, { ...EVERY, types: ['main_frame'] });
chrome.webRequest.onBeforeRedirect.addListener((d) => { const t = tab(d.tabId); if (t.req?.id === d.requestId && t.req.from) t.hopNow = { from: t.req.from, at: Date.now() }; }, { ...EVERY, types: ['main_frame'] });
chrome.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId) return;
  const t = tab(d.tabId);
  // Signing in through several pages keeps the first page that was wanted.
  if (!t.attempt || t.attempt.done) {
    t.hop = t.hopNow;
    // A page that was signed in and now sends itself to the login page: the session ran out.
    t.sent = d.transitionType === 'link' && t.signedIn && t.signedIn === originOf(t.here) && t.here !== d.url ? { from: t.here, at: Date.now() } : null;
  }
  t.here = d.url;
  t.net = 0;
  t.loading?.clear();
  if (t.declined && originOf(d.url) !== t.declined) t.declined = '';
  if (/\/(log|sign)-?(out|off)\b/i.test(d.url)) signedOut(t, new URL(d.url).hostname);
});

// ---- certificate warnings -----------------------------------------------------------------------------------

// Chrome lets nobody touch its warning page. For a device whose key Sesame remembers, the warning only shows when Chrome
// wasn't started with the keys, so say that, with a button that restarts it.
const warned = new Map(); // tabId -> when you asked to see Chrome's own warning
chrome.webNavigation.onErrorOccurred.addListener(async (d) => {
  if (d.frameId || !/ERR_CERT_/.test(d.error) || Date.now() - (warned.get(d.tabId) ?? 0) < 60000) return;
  const origin = originOf(d.url), c = await certs();
  if (!c.canLaunch || c.active || !c.pins.some((p) => p.site === origin)) return;
  chrome.tabs.update(d.tabId, { url: `${chrome.runtime.getURL('app/index.html')}#cert=${encodeURIComponent(d.url)}` }).catch(() => {});
});
chrome.tabs.onRemoved.addListener((id) => warned.delete(id));

// ---- sites that use the browser's own password box ----------------------------------------------------------

const once = new Map();    // origin -> login typed on the Sesame page, used for one try
const bypass = new Set();  // origins where Chrome's own box is wanted
const tried = new Map();   // requestId -> what was answered
const flying = new Map();  // itemId|origin -> a try whose outcome isn't known yet, so a page full of images spends only one
function settle(id) {
  const x = tried.get(id);
  tried.delete(id);
  const f = x && flying.get(x.key);
  if (f?.id === id) { flying.delete(x.key); f.resolve(); }
  return x;
}

const doorUrl = (url, why, realm) => `${chrome.runtime.getURL('door/index.html')}?${new URLSearchParams({ url, why, realm: realm ?? '' })}`;
const openDoor = (d, why) => setTimeout(() => chrome.tabs.update(d.tabId, { url: doorUrl(d.url, why, d.realm) }).catch(() => {}), 60);

async function onAuth(d) {
  await ready;
  if (d.isProxy || d.tabId < 0 || !/^(basic|digest)$/i.test(d.scheme)) return {};
  const origin = originOf(d.url), main = d.type === 'main_frame';
  if (!main && hostOf(originOf((await chrome.tabs.get(d.tabId)).url ?? '')) !== hostOf(origin)) return {};
  if (bypass.has(origin)) { if (main) setTimeout(() => bypass.delete(origin), 60000); return {}; }
  await refresh();
  if (vault.error) return {};
  const before = settle(d.requestId);
  // Asked again after a redirect to another address is a new question, not a refusal.
  if (before?.origin === origin) {
    const item = vault.items.find((i) => i.id === before.itemId);
    if (item) { setFailed(item.id, origin); note('refused', item, origin); }
    if (main) openDoor(d, 'refused');
    return { cancel: true };
  }
  const typed = once.get(origin);
  if (typed) {
    once.delete(origin);
    tried.set(d.requestId, { typed, itemId: typed.itemId, origin, tabId: d.tabId });
    return { authCredentials: { username: typed.username, password: typed.password } };
  }
  const list = itemsFor(origin).filter((i) => i.hasPassword);
  const item = list.length === 1 || list[0]?.primary ? list[0] : null;
  if (item && item.auto && !db.prefs.ask && !hasFailed(item.id, origin) && !db.prefs.paused) {
    const key = `${item.id}|${origin}`;
    while (flying.has(key)) await flying.get(key).wait;
    if (hasFailed(item.id, origin)) return main ? (openDoor(d, 'refused'), { cancel: true }) : { cancel: true };
    let resolve;
    flying.set(key, { id: d.requestId, wait: new Promise((r) => { resolve = r; setTimeout(() => { if (flying.get(key)?.id === d.requestId) flying.delete(key); r(); }, RECENT); }), resolve });
    try {
      const s = await ask('secret', { itemId: item.id, site: origin });
      tried.set(d.requestId, { itemId: item.id, key, origin, tabId: d.tabId, main });
      return { authCredentials: { username: s.username, password: s.password } };
    } catch { flying.delete(key); resolve(); return {}; }
  }
  if (!main) return {};
  if (!list.length && (db.prefs.never.includes(origin) || db.prefs.paused)) return {};
  openDoor(d, item && hasFailed(item.id, origin) ? 'refused' : 'new');
  return { cancel: true };
}
chrome.webRequest.onAuthRequired.addListener((d, done) => { onAuth(d).then(done, () => done({})); }, EVERY, ['asyncBlocking']);
chrome.webRequest.onErrorOccurred.addListener((d) => settle(d.requestId), EVERY);
chrome.webRequest.onCompleted.addListener(async (d) => {
  const a = tried.get(d.requestId);
  if (!a) return;
  if (d.statusCode === 401 && a.itemId) setFailed(a.itemId, a.origin);
  settle(d.requestId);
  if (d.statusCode === 401 || d.statusCode === 403) { if (d.type === 'main_frame' && a.typed) openDoor(d, 'refused'); return; }
  let item = vault.items.find((i) => i.id === a.itemId), title = '';
  if (a.typed) {
    if (!a.typed.keep) return;
    const { username, password, name, addTo } = a.typed;
    const old = addTo ? vault.items.find((i) => i.id === addTo) : null;
    const m = old ? null : await ask('match', { site: a.origin, username, password });
    item = (await ask('put', { item: old ? { id: old.id, sites: [...new Set([...old.sites, a.origin])] } : m.itemId ? { id: m.itemId, password } : { type: 'site', name: name || hostOf(a.origin), username, password, sites: [a.origin], auto: true } })).item;
    clearFailed(item.id);
    note(m?.itemId ? 'updated' : 'saved', item, a.origin);
    title = name;
  } else if (d.type !== 'main_frame') return;
  learn(a.origin, { name: item.sites.length === 1 ? item.name : title });
  clearFailed(item.id, a.origin);
  note('in', item, a.origin);
  ask('used', { itemId: item.id, at: Date.now() }).catch(() => {});
  tab(d.tabId).greet = nameFor(item, a.origin);
}, EVERY);

async function doorSubmit({ url, itemId, username, password, keep, name }) {
  const origin = originOf(url);
  if (!origin) return { error: 'That address can’t be opened.' };
  if (itemId) {
    const item = vault.items.find((i) => i.id === itemId);
    const own = item.sites.some((s) => covers(s, origin));
    const s = own ? await ask('secret', { itemId, site: origin }) : { username: item.username, password: (await ask('reveal', { itemId })).password };
    clearFailed(itemId, origin);
    once.set(origin, { username: s.username, password: s.password, keep: !own, name, itemId: own ? itemId : '', addTo: own ? null : itemId });
  } else once.set(origin, { username, password, keep, name });
  setTimeout(() => once.delete(origin), 30000);
  return { ok: true };
}

// ---- messages -----------------------------------------------------------------------------------------------

const fromPage = {
  login: onLogin, clear: onClear, typed: onTyped, answer: onAnswer, key: onKey,
  keys: (m, sender) => onKeys(sender),
  typed_user: (m, s) => { tab(s.tab.id).typedUser = { username: m.username, origin: originOf(s.url), at: Date.now() }; },
  signed_out: (m, s) => signedOut(tab(s.tab.id), new URL(s.url).hostname, m.plainly),
  wants_in: (m, s) => { const t = tab(s.tab.id); t.wantsIn = { host: new URL(s.url).hostname, at: Date.now() }; t.out = null; },
  touched: (m, s) => { tab(s.tab.id).touched = Date.now(); },
  press: (m, s) => chrome.scripting.executeScript({
    target: { tabId: s.tab.id, frameIds: [s.frameId] }, world: 'MAIN',
    func: () => { const e = document.querySelector('[data-sesame-press]'); e?.removeAttribute('data-sesame-press'); e?.click(); },
  }).catch(() => {}),
};
const fromOurs = {
  ...api,
  door_submit: doorSubmit,
  cert_pass: (m, sender) => { warned.set(sender.tab.id, Date.now()); return { ok: true }; },
  door_bypass: ({ url }) => { bypass.add(originOf(url)); return { ok: true }; },
  here: async ({ tabId, url }) => ({ state: tabs.get(tabId)?.attempt?.done ? 'in' : '', items: itemsFor(originOf(url)).map((i) => i.id) }),
  sign_in_here: async ({ tabId, itemId }) => {
    const item = vault.items.find((i) => i.id === itemId), t = tab(tabId);
    const origin = originOf((await chrome.tabs.get(tabId)).url);
    clearFailed(itemId, origin);
    t.out = t.typed = t.attempt = null;
    t.force = item.id;
    for (const f of await chrome.webNavigation.getAllFrames({ tabId })) toFrame(tabId, f.frameId, { type: 'rescan' });
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return undefined;
  const ours = sender.url?.startsWith(chrome.runtime.getURL(''));
  const fn = Object.hasOwn(ours ? fromOurs : fromPage, m.type) ? (ours ? fromOurs : fromPage)[m.type] : null;
  if (!fn || (!ours && !sender.tab)) return undefined;
  ready.then(() => fn(m, sender)).then((r) => reply(r ?? {}), (e) => reply({ error: e.message, code: e.code }));
  return true;
});

// ---- address bar: "ses front desk" --------------------------------------------------------------------------

const xml = (s) => s.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);
async function find(text) { await ready; await refresh(); return api.search({ text }).results; }
chrome.omnibox.onInputChanged.addListener(async (text, suggest) => suggest((await find(text)).slice(0, 8).map((r) => ({ content: r.url, description: `${xml(r.name)} <dim>${xml(r.host)}</dim>` }))));
chrome.omnibox.onInputEntered.addListener(async (text, where) => {
  const url = originOf(text) ? text : (await find(text))[0]?.url;
  if (!url) return chrome.runtime.openOptionsPage();
  return where === 'currentTab' ? chrome.tabs.update({ url }) : chrome.tabs.create({ url, active: where === 'newForegroundTab' });
});

// ---- starting up --------------------------------------------------------------------------------------------

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const files = chrome.runtime.getManifest().content_scripts[0].js;
  for (const t of await chrome.tabs.query({ url: EVERY.urls })) chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files }).catch(() => {});
  if (reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('app/index.html#welcome') });
});
/** Reloading in the middle of a sign-in, a save question or something being edited would lose it. */
async function quiet() {
  const now = Date.now();
  if ([...tabs.values()].some((t) => (t.attempt && !t.attempt.done && now - t.attempt.at < RECENT) || t.typed || (t.ask?.is === 'save' && now - t.ask.at < 120000))) return false;
  const open = await chrome.runtime.getContexts({ contextTypes: ['TAB', 'POPUP'] });
  if (open.some((c) => c.contextType === 'POPUP')) return false;
  const mine = await Promise.all(open.map((c) => chrome.tabs.get(c.tabId).catch(() => null)));
  return !mine.some((t) => t?.active);
}

/** A newer version is on disk: load it. */
async function reload(anyway = false) {
  const { installed } = await ask('hello');
  if (!installed || installed === chrome.runtime.getManifest().version) return false;
  return (anyway || await quiet()) && restart(installed, anyway);
}

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    if (await reload()) return;
    if (dueForCheck()) { await checkUpdate(); await reload(); }
  } catch { /* shown in the popup */ } finally { ticking = false; }
}
fromOurs.apply_update = async () => ({ ok: await reload(true) });
setInterval(tick, 60000);
ready.then(async () => {
  const { reopen } = await chrome.storage.local.get('reopen');
  if (reopen?.length) { await chrome.storage.local.remove('reopen'); for (const t of reopen) chrome.tabs.create(t); }
  await refresh();
  await tick();
});
