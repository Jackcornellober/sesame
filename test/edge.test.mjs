// Pages that once made Sesame do the wrong thing.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { browser, card, cardWith, sleep, until } from './harness.mjs';

let b;
const servers = [];
before(async () => { b = await browser(); });
after(async () => { await b?.close(); for (const s of servers) { s.closeAllConnections(); s.close(); } });
beforeEach(async () => { await b.clear(); for (const p of b.context.pages()) if (p !== b.own) await p.close(); });

const page = (title, body) => `<!doctype html><title>${title}</title><body>${body}`;
const HOME = page('Home', '<h1>Home</h1><a href="/logout">Log out</a>');
const form = (extra = '', button = 'Sign in') => page('Phone login', `<form method="post" action="/login"><input id="username" name="username"><input id="password" type="password" name="password"><button>${button}</button></form>${extra}`);
/** A site whose pages come from handle(path, method, fields). `posts` lists what was sent to it. */
async function site(handle) {
  const posts = [];
  const s = http.createServer((q, r) => {
    let body = '';
    q.on('data', (d) => { body += d; }).on('end', async () => {
      const { pathname } = new URL(q.url, 'http://x'), f = Object.fromEntries(new URLSearchParams(body));
      if (q.method === 'POST') posts.push({ path: pathname, ...f });
      r.writeHead(200, { 'content-type': 'text/html' }).end(await handle(pathname, q.method, f));
    });
  });
  servers.push(s);
  await new Promise((r) => s.listen(0, '0.0.0.0', r));
  const { port } = s.address();
  return { posts, url: `http://127.0.0.1:${port}`, other: `http://localhost:${port}` };
}
async function typeIn(p, pass, user = 'jack') { await p.fill('#username', user); await p.click('#password'); await p.keyboard.type(pass); await p.keyboard.press('Enter'); }

test('account pages with a password box are never submitted', async () => {
  const bodies = [
    page('Login & security', '<h1>Login & security</h1><form method="post"><input type="password" name="p"><button>Delete my account</button></form>'),
    page('Login & security', '<form method="post"><input type="email" name="email"><input type="password" name="p"><button>Save changes</button></form>'),
    page('Create account', '<a href="/login">Sign in</a><form method="post"><input name="email"><input type="password" name="p"><button>Create account</button></form>'),
    page('Checkout', '<form method="post"><label>Gift card <input name="code"></label><button>Apply</button></form>'),
  ];
  const all = await Promise.all(bodies.map(async (x) => { const s = await site(() => x); await b.add({ sites: [s.url], totp: 'JBSWY3DPEHPK3PXP' }); await b.open(s.url); return s; }));
  await sleep(1500);
  for (const s of all) assert.deepEqual(s.posts, []);
});
test('one wrong password is one try: odd refusal pages, five tabs at once', async () => {
  const odd = await site((path, m) => (m === 'POST' ? page('Phone', '<p>Access denied</p><meta http-equiv="refresh" content="1;url=/login">') : form()));
  const tabs = await site((path, m) => form(m === 'POST' ? '<p>Wrong password</p>' : ''));
  await b.add({ sites: [odd.url, tabs.url], password: 'wrong' });
  await Promise.all([odd, tabs, tabs, tabs, tabs, tabs].map((s) => b.open(s.url)));
  await sleep(5000);
  assert.equal(odd.posts.length, 1);
  assert.equal(tabs.posts.length, 1);
});
test('a warning printed on the login page is not a refusal', async () => {
  const s = await site(async (path, m) => { if (m === 'POST') { await sleep(1200); return HOME; } return form('<small>Three wrong password entries lock this phone.</small>'); });
  const item = await b.add({ sites: [s.url] });
  await cardWith(await b.open(s.url), 'You’re in');
  assert.equal((await b.call('all')).failed[item.id], undefined);
});
test('a frame that moves to another site gets nothing', async () => {
  const evil = await site(() => form());
  const s = await site((path) => (path === '/' ? page('Portal', '<iframe id="f" src="/login" width="500" height="300"></iframe>') : form()));
  await b.add({ sites: [s.url] });
  await b.add({ sites: [s.url], username: 'admin' });
  const p = await b.open(s.url);
  const c = await cardWith(p, 'Who’s signing in');
  await p.evaluate((u) => { document.querySelector('#f').src = u; }, evil.other);
  await sleep(700);
  await c.click('admin').catch(() => {});
  await sleep(700);
  assert.deepEqual(evil.posts, []);
});
test('typing right after a refusal is not wiped', async () => {
  const s = await site(() => page('Login', '<form onsubmit="event.preventDefault();e.textContent=\'Wrong password\'"><input name="username"><input id="password" type="password"><button>Login</button><p id="e"></p></form>'));
  await b.add({ sites: [s.url], password: 'wrong' });
  const p = await b.open(s.url);
  await cardWith(p, 'didn’t work');
  await p.click('#password');
  await p.keyboard.type('MyRightPassword!', { delay: 180 });
  assert.equal(await p.inputValue('#password'), 'MyRightPassword!');
});
test('no save offer for "Forgot password?"; one on pages that never finish loading', async () => {
  const s = await site((path, m) => (path === '/forgot' ? page('Reset', 'Reset') : m === 'POST' ? HOME : form('<a href="/forgot">Forgot password?</a>')));
  const p = await b.open(s.url);
  await p.fill('#username', 'jack');
  await p.fill('#password', 'not sure');
  await p.click('text=Forgot');
  await sleep(900);
  assert.equal(await card(p), null);
  const cam = await site((path, m) => (path === '/stream' ? new Promise(() => {}) : m === 'POST' ? `${HOME}<img src="/stream">` : form()));
  const q = await b.open(cam.url);
  await typeIn(q, 'secret pw');
  await cardWith(q, 'Save this login?');
});
test('setting a scanner folder password never replaces the scanner login', async () => {
  const s = await site((path, m) => (path === '/login' && m === 'POST' ? HOME : path === '/profile' ? page('Scan to Network Profile', '<a href="/logout">Log out</a><form method="post" action="/profile"><input type="password" id="a"><label>Retype <input type="password" id="b"></label><button>Submit</button></form>') : form()));
  await b.add({ sites: [s.url], username: '' });
  await b.add({ type: 'key', name: 'Service account', password: 'smb pw', sites: [] });
  const p = await b.open(`${s.url}/profile`);
  await p.click('#a');
  await (await cardWith(p, 'Fill with Sesame')).click('Service account');
  await until(() => p.inputValue('#b'), 'both boxes');
  await p.click('button');
  await sleep(3200);
  assert.equal(await card(p), null);
});

/** Konica Minolta as its login pages go: guest session, logout question, Public or Administrator, then the password alone. */
function konica(pass = 'km admin 1') {
  const st = { who: 'public', logins: [] };
  const P = (body) => page('Copier', body);
  st.handle = (path, m, f) => {
    if (path === '/wcd/do_logout') { st.who = ''; return P('<script>location="/wcd/login"</script>'); }
    if (path === '/wcd/logout_ask') return P('<div>Logout</div><p>Are you sure you want to logout of Public User and go to the login screen?</p><input type="button" id="logout_ok" value="OK" onclick="location=\'/wcd/do_logout\'"><input type="button" value="Cancel">');
    if (path === '/wcd/auth' && m === 'POST') { st.who = f.role === 'admin' ? 'choosing' : 'public'; return P('<script>location="/wcd/next"</script>'); }
    if (path === '/wcd/password' && m === 'POST') { st.logins.push(f.pw); const ok = f.pw === pass; st.who = ok ? 'admin' : ''; return P(ok ? '<script>location="/wcd/next"</script>' : '<p>Please check and enter again.</p><a href="/wcd/login">OK</a><script>setTimeout(()=>location="/wcd/login",300)</script>'); }
    if (st.who === 'choosing' && path !== '/wcd/login') return P('<div>Select Login</div><form method="post" action="/wcd/password"><table><tr><td>Administrator Password</td><td><input type="password" name="pw"></td></tr></table><div>Help Display Setting</div><input type="submit" value="OK"><input type="button" value="Cancel" id="cancel" onclick="location=\'/wcd/login\'"></form><p style="color:red">SSL is not set-up. Please set up SSL after admin logins to secure safety of the information.</p>');
    if (st.who === 'admin') return P('<span>Administrator</span><input type="button" value="Logout" onclick="location=\'/wcd/do_logout\'"><h1 id="admin">System settings</h1>');
    if (st.who === 'public') return P('<span>Public</span><input type="button" id="LogoutBtn" value="To Login Screen" onclick="location=\'/wcd/logout_ask\'"><h1>Device Information</h1><input type="radio" name="tray">Bypass <input type="radio" name="tray">Tray 1');
    return P('<div>Login</div><form method="post" action="/wcd/auth"><table><tr><td><input type="radio" name="role" value="public" checked><label>Public User</label></td></tr><tr><td><input type="radio" name="role" value="admin"><label>Administrator</label></td></tr></table><select><option>English (English)</option></select><input type="submit" value="Login"></form>');
  };
  return st;
}
async function toLogin(p) { await p.click('text=To Login Screen'); await p.waitForSelector('#logout_ok'); await p.click('#logout_ok'); }

test('Konica Minolta: straight in as administrator from the guest session', async () => {
  const km = konica(), s = await site(km.handle);
  await b.add({ sites: [s.url], username: '', password: 'km admin 1' });
  // Someone was signed in here before and the session ran out, so Sesame still thinks it is inside.
  await b.own.evaluate(() => chrome.storage.local.set({ inside: { '127.0.0.1': Date.now() } }));
  const p = await b.open(s.url);
  await toLogin(p);
  await p.waitForSelector('#admin', { timeout: 6000 });
  await cardWith(p, 'You’re in');
  assert.deepEqual(km.logins, ['km admin 1']);
  // Signing out of the administrator is a real sign-out: no way back in without a click.
  await sleep(300);
  await p.click('text=Logout');
  const c = await cardWith(p, 'You signed out');
  await sleep(500);
  assert.equal(km.logins.length, 1);
  await c.click('Sign in');
  await p.waitForSelector('#admin', { timeout: 6000 });
});
test('Konica Minolta: password page signs in when Administrator was picked by hand', async () => {
  const km = konica(), s = await site(km.handle);
  await b.add({ sites: [s.url], username: '', password: 'km admin 1' });
  km.who = 'choosing';
  const p = await b.open(s.url);
  await p.waitForSelector('#admin', { timeout: 6000 });
});
test('Konica Minolta: a wrong password is tried once', async () => {
  const km = konica(), s = await site(km.handle);
  await b.add({ sites: [s.url], username: '', password: 'wrong' });
  const p = await b.open(s.url);
  await toLogin(p);
  await cardWith(p, 'didn’t work');
  await sleep(2500);
  assert.equal(km.logins.length, 1);
});
test('Konica Minolta: a login for someone else leaves the choice alone', async () => {
  const km = konica(), s = await site(km.handle);
  await b.add({ sites: [s.url], username: 'jack' });
  km.who = '';
  const p = await b.open(s.url);
  await sleep(1200);
  assert.match(await p.innerText('body'), /Public User/);
});

/** Yealink T73W: an app page that marks its login box autocomplete="new-password". Inputs and button as on the real phone. */
function yealinkApp(pass = 'phone pw 1', { keyAfter = 0, reloads = false, dead = false, exit = 'Logout' } = {}) {
  const st = { logins: [], inside: false };
  const later = (ms, x) => new Promise((done) => setTimeout(done, ms, x));
  const box = (id, type, label) => `<div class="ivu-input-wrapper"><input id="${id}" type="${type}" autocomplete="${type === 'password' ? 'new-password' : 'off'}" spellcheck="false" placeholder="${label}" maxlength="99" class="ivu-input"></div>`;
  st.handle = (path, m, f) => {
    if (path === '/api/auth/login') { st.logins.push(f); st.inside = f.username === 'admin' && f.pwd === pass; return st.inside ? 'ok' : 'no'; }
    if (path === '/api/logout') { st.inside = false; return 'bye'; }
    if (path === '/api/common/info') return later(keyAfter, 'key');
    if (path === '/api/state') return reloads ? later(700, st.inside ? 'in' : 'out') : st.inside ? 'in' : 'out';
    return page('Yealink T73W Phone', `<div id="app"></div><script>
let key = '';
fetch('/api/common/info').then((r) => r.text()).then(() => { key = 'key'; });
const app = document.querySelector('#app'), $ = (s) => document.querySelector(s);
function login() {
  const model = { u: '', p: '' };
  app.innerHTML = ${JSON.stringify(`<form autocomplete="off" class="ivu-form ivu-form-label-right">${box('idUsername', 'text', 'Username')}${box('idPassword', 'password', 'Password')}<i id="eye" class="ivu-icon ivu-icon-ios-eye-outline" style="display:inline-block;width:20px;height:20px"></i><button type="button" id="idLogin" class="ivu-btn ivu-btn-primary ivu-btn-long"><span>Login</span></button></form><div id="toast"></div>`)};
  $('#idUsername').oninput = (e) => { model.u = e.target.value; };
  $('#idPassword').oninput = (e) => { model.p = e.target.value; };
  $('#eye').onclick = () => { const i = $('#idPassword'); i.type = i.type === 'text' ? 'password' : 'text'; };
  const go = async () => {
    if (${dead}) return;
    const r = await (await fetch('/api/auth/login', { method: 'POST', body: new URLSearchParams({ username: model.u, pwd: key ? model.p : 'encrypted with nothing' }) })).text();
    if (r.includes('ok')) { location.hash = '#/status'; if (${reloads}) location.reload(); else home(); } else { $('#toast').textContent = 'Incorrect username or password'; setTimeout(() => { $('#toast').textContent = ''; }, 1500); }
  };
  $('#idLogin').onclick = go;
  app.onkeydown = (e) => { if (e.key === 'Enter') go(); };
}
function home() { app.onkeydown = null; app.innerHTML = '<h2 id="status">Status</h2><p>Firmware</p><a id="sec">Security</a><ul><li id="out">${exit}</li></ul>'; $('#out').onclick = async () => { await fetch('/api/logout'); location.hash = '#/login'; if (${reloads}) location.reload(); else login(); }; $('#sec').onclick = security; }
function security() { app.innerHTML = ${JSON.stringify(`<h2>Password</h2><form autocomplete="off" class="ivu-form">${box('add', 'password', 'New Password')}<button type="button" class="ivu-btn">Confirm</button></form>`)}; }
if (${reloads}) login();
fetch('/api/state').then((r) => r.text()).then((x) => (x.includes('in') ? home() : ${reloads} || login()));
</script>`);
  };
  return st;
}
for (const how of ['button', 'Enter', 'shown password']) {
  test(`Yealink app page: offers to save (${how}), then signs in by itself`, async () => {
    const y = yealinkApp(), s = await site(y.handle);
    const p = await b.open(s.url);
    await p.click('#idUsername'); await p.keyboard.type('admin');
    await p.click('#idPassword'); await p.keyboard.type('phone pw 1');
    if (how === 'shown password') { await p.click('#eye'); await sleep(400); }
    if (how === 'Enter') { await p.click('#idPassword'); await p.keyboard.press('Enter'); } else await p.click('#idLogin');
    await (await cardWith(p, 'Save this login?')).click('Save');
    await cardWith(p, 'Saved.');
    const [i] = await b.items();
    assert.equal(i.username, 'admin');
    assert.equal((await b.call('reveal', { itemId: i.id })).password, 'phone pw 1');
    y.inside = false;
    await p.close();
    const q = await b.open(s.url);
    await q.waitForSelector('#status', { timeout: 6000 });
    assert.equal(y.logins.length, 2);
    // A new password being set on the phone is not a login, whatever it is marked as.
    await q.click('#sec');
    await sleep(1500);
    assert.equal(await q.inputValue('#add'), '');
    assert.equal(y.logins.length, 2);
  });
}
test('Yealink app page: a wrong password is neither saved nor tried twice', async () => {
  const y = yealinkApp(), s = await site(y.handle);
  const p = await b.open(s.url);
  await p.fill('#idUsername', 'admin'); await p.click('#idPassword'); await p.keyboard.type('nope'); await p.click('#idLogin');
  await sleep(2500);
  assert.equal(await card(p), null);
  await p.close();
  await b.add({ sites: [s.url], username: 'admin', password: 'also wrong' });
  const q = await b.open(s.url);
  await cardWith(q, 'didn’t work');
  await sleep(2500);
  assert.equal(y.logins.length, 2);
});
for (const [what, options] of [['fetches its encryption key first', { keyAfter: 1200 }], ['reloads after the login and flashes the form', { reloads: true }]]) {
  test(`an app page that ${what} is signed in to at the first try`, async () => {
    const y = yealinkApp(undefined, options), s = await site(y.handle);
    await b.add({ sites: [s.url], username: 'admin', password: 'phone pw 1' });
    const p = await b.open(s.url);
    await p.waitForSelector('#status', { timeout: 8000 });
    await cardWith(p, 'You’re in');
    assert.equal(y.logins.length, 1);
    assert.deepEqual((await b.call('all')).failed, {});
  });
}
test('a login the page never sends is not called refused', async () => {
  const y = yealinkApp(undefined, { dead: true }), s = await site(y.handle);
  const i = await b.add({ sites: [s.url], username: 'admin', password: 'phone pw 1' });
  const p = await b.open(s.url);
  await until(async () => (await card(p))?.text.includes('Nothing happened'), 'the card', 16000);
  assert.equal((await b.call('all')).failed[i.id], undefined);
  assert.equal(y.logins.length, 0);
});
for (const [what, options] of [['a menu item', {}], ['an icon without words', { exit: '<svg width="20" height="20"><rect width="20" height="20"/></svg>' }], ['an icon, then a page load', { reloads: true, exit: '<svg width="20" height="20"><rect width="20" height="20"/></svg>' }]]) {
  test(`logging out of an app page by ${what} is a logout, not a refused login`, async () => {
    const y = yealinkApp(undefined, options), s = await site(y.handle);
    await b.add({ sites: [s.url], username: 'admin', password: 'phone pw 1' });
    const p = await b.open(s.url);
    await p.waitForSelector('#status', { timeout: 8000 });
    await cardWith(p, 'You’re in');
    await p.click('#out');
    await cardWith(p, 'You signed out');
    await sleep(1500);
    assert.deepEqual((await b.call('all')).failed, {});
    assert.equal(y.logins.length, 1);
    await p.close();
    // The next visit signs in as if nothing happened.
    const q = await b.open(s.url);
    await q.waitForSelector('#status', { timeout: 8000 });
    assert.equal(y.logins.length, 2);
  });
}
test('Konica Minolta: one click picks Administrator and fills the password', async () => {
  const km = konica(), s = await site(km.handle);
  await b.add({ sites: [s.url], username: '', password: 'km admin 1' });
  await b.call('prefs', { set: { ask: true } });
  const p = await b.open(s.url);
  await toLogin(p);
  const c = await cardWith(p, 'Sign in with Sesame?');
  await sleep(600);
  assert.equal(km.logins.length, 0);
  await c.click('Sign in');
  await p.waitForSelector('#admin', { timeout: 6000 });
  assert.equal(km.logins.length, 1);
});
