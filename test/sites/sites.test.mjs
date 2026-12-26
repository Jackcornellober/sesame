// node --test test/sites/sites.test.mjs   Checks each fake site over HTTP.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ADMIN_PASSWORD, PASSWORD, start, totp } from './index.mjs';

let url, state, stop;
before(async () => { ({ url, state, stop } = await start()); });
after(() => stop());

// A small browser: keeps cookies (by name, for every port, like a real one) and does not follow redirects.
function browser() {
  const jar = {};
  const go = async (to, body, { json, headers } = {}) => {
    const r = await fetch(to, {
      method: body ? 'POST' : 'GET', redirect: 'manual',
      headers: { cookie: Object.entries(jar).map((c) => c.join('=')).join('; '), ...(json && { 'content-type': 'application/json' }), ...headers },
      body: body && (json ? JSON.stringify(body) : new URLSearchParams(body)),
    });
    for (const c of r.headers.getSetCookie()) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(c); jar[k] = v; }
    return { status: r.status, to: r.headers.get('location'), text: await r.text(), headers: r.headers };
  };
  return go;
}
const good = { username: 'jack', password: PASSWORD }, wrong = { username: 'jack', password: 'nope' };
const signedIn = (r, user = 'jack') => { assert.equal(r.status, 200); assert.ok(r.text.includes(`<h1 id="welcome">Signed in as ${user}</h1>`), r.text); assert.match(r.text, /Log out/); };
const counts = (name, logins, bad) => assert.deepEqual([state[name].logins, state[name].bad], [logins, bad]);
async function login(name, go = browser(), cred = good) {
  const r = await go(url[name] + '/login', cred);
  assert.deepEqual([r.status, r.to], [302, '/home']);
  signedIn(await go(url[name] + '/home'), cred.username);
  return go;
}

test('own origins', () => {
  assert.equal(new Set(Object.values(url)).size, 21);
  for (const u of Object.values(url)) assert.match(u, /^http:\/\/127\.0\.0\.1:\d+$/);
});

test('plain', async () => {
  const go = browser(), u = url.plain;
  assert.equal((await go(u + '/report?id=7')).to, '/login');
  assert.match((await go(u + '/login', wrong)).text, /id="error".*<form/s);
  await login('plain', go);
  assert.match((await go(u + '/report?id=7')).text, /Report 7/);
  assert.equal((await go(u + '/logout')).to, '/login');
  assert.equal((await go(u + '/home')).to, '/login');
  counts('plain', 1, 1);
  assert.deepEqual(state.plain.attempts, [{ ...wrong, ok: false }, { ...good, ok: true }]);
  assert.deepEqual(state.plain.posts[0], { path: '/login', fields: wrong });
});

test('spa', async () => {
  const go = browser(), u = url.spa;
  assert.ok(!(await go(u + '/')).text.startsWith('<form'));
  assert.equal((await go(u + '/api/login', wrong, { json: 1 })).status, 401);
  const { token } = JSON.parse((await go(u + '/api/login', good, { json: 1 })).text);
  assert.equal((await go(u + '/api/me')).status, 401);
  assert.match((await go(u + '/api/me', null, { headers: { authorization: 'Bearer ' + token } })).text, /jack/);
  counts('spa', 1, 1);
});

test('steps', async () => {
  const go = browser(), u = url.steps;
  assert.equal((await go(u + '/password')).to, '/login');
  assert.ok(!(await go(u + '/login')).text.includes('type="password"'));
  assert.match((await go(u + '/login', { username: 'who' })).text, /find that account/);
  assert.equal((await go(u + '/login', { username: 'jack' })).to, '/password');
  assert.match((await go(u + '/password')).text, /id="identifier">jack</);
  assert.match((await go(u + '/password', { password: 'nope' })).text, /Wrong password/);
  assert.equal((await go(u + '/password', { password: PASSWORD })).to, '/home');
  signedIn(await go(u + '/home'));
  counts('steps', 1, 1);
});

test('steps-spa', async () => {
  const go = browser(), u = url['steps-spa'], json = { json: 1 };
  assert.equal((await go(u + '/api/password', { password: PASSWORD }, json)).status, 401);
  assert.equal((await go(u + '/api/identifier', { username: 'jack' }, json)).status, 200);
  assert.equal((await go(u + '/api/password', { password: 'nope' }, json)).status, 401);
  assert.equal((await go(u + '/api/password', { password: PASSWORD }, json)).status, 200);
  assert.match((await go(u + '/')).text, /signedIn="jack"/);
  counts('steps-spa', 1, 1);
});

test('totp: RFC 6238 vectors', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(totp(secret, 59_000), '287082');
  assert.equal(totp(secret, 1111111109_000), '081804');
});
for (const name of ['totp', 'totp6']) {
  test(name, async () => {
    const go = browser(), u = url[name];
    const fields = (code) => (name === 'totp' ? { code } : Object.fromEntries([...code].map((d, i) => ['d' + (i + 1), d])));
    assert.equal((await go(u + '/code')).to, '/login');
    assert.equal((await go(u + '/login', good)).to, '/code');
    assert.equal((await go(u + '/home')).to, '/login');
    counts(name, 0, 0);
    assert.equal(((await go(u + '/code')).text.match(/<input /g)).length, name === 'totp' ? 1 : 6);
    assert.match((await go(u + '/code', fields(totp(undefined, Date.now() - 300_000)))).text, /code is wrong/);
    assert.equal((await go(u + '/code', fields(totp(undefined, Date.now() - 25_000)))).to, '/home');
    signedIn(await go(u + '/home'));
    counts(name, 1, 1);
  });
}

test('basic', async () => {
  const go = browser(), h = (p) => ({ headers: { authorization: 'Basic ' + btoa('jack:' + p) } });
  const r = await go(url.basic + '/');
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate'), /^Basic realm/);
  assert.equal((await go(url.basic + '/', null, h('nope'))).status, 401);
  signedIn(await go(url.basic + '/', null, h(PASSWORD)));
  counts('basic', 1, 1);
  assert.deepEqual(state.basic.attempts.map((a) => a.password), ['nope', PASSWORD]);
});

test('digest', async () => {
  const go = browser(), md5 = (s) => createHash('md5').update(s).digest('hex');
  const challenge = (r) => /nonce="(\w+)"/.exec(r.headers.get('www-authenticate'))[1];
  const auth = (nonce, password, nc) => {
    const response = md5(`${md5(`jack:digest:${password}`)}:${nonce}:${nc}:abc:auth:${md5('GET:/')}`);
    return { headers: { authorization: `Digest username="jack", realm="digest", nonce="${nonce}", uri="/", algorithm=MD5, response="${response}", qop=auth, nc=${nc}, cnonce="abc"` } };
  };
  const nonce = challenge(await go(url.digest + '/'));
  assert.equal((await go(url.digest + '/', null, auth(nonce, 'nope', '00000001'))).status, 401);
  signedIn(await go(url.digest + '/', null, auth(nonce, PASSWORD, '00000002')));
  const replay = await go(url.digest + '/', null, auth(nonce, PASSWORD, '00000002'));
  assert.match(replay.headers.get('www-authenticate'), /stale=true/);
  counts('digest', 1, 1);
});

test('frames, shadow, tenant, framed-evil', async () => {
  const go = browser();
  assert.match((await go(url.frames + '/')).text, /<frame name="main" src="\/login">/);
  await login('frames');
  assert.match((await go(url.shadow + '/login')).text, /attachShadow\({mode:'open'}\)/);
  await login('shadow');
  await login('tenant');
  await login('tenant', browser(), { username: 'admin', password: ADMIN_PASSWORD });
  counts('tenant', 2, 0);
  assert.ok((await go(url['framed-evil'] + '/')).text.includes(`src="${url.plain}/login"`));
});

test('jslink', async () => {
  const go = browser(), u = url.jslink;
  const { text } = await go(u + '/login');
  assert.match(text, /href="javascript:doLogin\(\)"/);
  assert.ok(!/submit"|type="text"/.test(text));
  assert.match((await go(u + '/login', { pwd: 'nope' })).text, /id="error"/);
  assert.equal((await go(u + '/login', { pwd: PASSWORD })).to, '/home');
  signedIn(await go(u + '/home'));
  counts('jslink', 1, 1);
});

test('crosspost', async () => {
  const go = browser(), action = /action="([^"]+)"/.exec((await go(url.crosspost + '/login')).text)[1];
  assert.equal(action, url['crosspost-auth'] + '/session');
  const bad = await go(action, wrong);
  assert.match((await go(bad.to)).text, /id="error"/);
  const back = await go(action, good);
  assert.ok(back.to.startsWith(url.crosspost + '/callback?ticket='));
  assert.equal((await go(back.to)).to, '/home');
  signedIn(await go(url.crosspost + '/home'));
  assert.equal((await browser()(back.to)).to, '/login');
  counts('crosspost', 1, 1);
});

test('divbutton', async () => {
  const go = browser(), u = url.divbutton;
  assert.ok(!/<form|<button/.test((await go(u + '/login')).text));
  assert.equal((await go(u + '/api/login', wrong, { json: 1 })).status, 401);
  assert.equal((await go(u + '/api/login', good, { json: 1 })).status, 200);
  signedIn(await go(u + '/home'));
  counts('divbutton', 1, 1);
});

test('settings', async () => {
  const go = await login('settings'), u = url.settings + '/settings';
  assert.equal((await browser()(u)).to, '/login');
  assert.match((await go(u, { smbuser: 'svc', smbpass: 'a', smbpass2: 'b' })).text, /do not match/);
  assert.match((await go(url.settings + (await go(u, { smbuser: 'svc', smbpass: 'a', smbpass2: 'a' })).to)).text, /id="saved"/);
  assert.deepEqual(state.settings.smb, { username: 'svc', password: 'a' });
  counts('settings', 1, 0);
});

test('signup', async () => {
  const go = browser(), u = url.signup, me = { name: 'New', email: 'new@example.test', password: 'p w 1', confirm: 'p w 1' };
  assert.equal((await go(u + '/')).to, '/signup');
  assert.match((await go(u + '/signup', { ...me, confirm: 'x' })).text, /do not match/);
  assert.equal((await go(u + '/signup', me)).to, '/home');
  signedIn(await go(u + '/home'), me.email);
  counts('signup', 0, 0);
  await login('signup', browser(), { username: me.email, password: me.password });
});

test('change', async () => {
  const go = await login('change'), u = url.change + '/change';
  assert.match((await go(u, { old: 'x', new: 'n', confirm: 'n' })).text, /current password is wrong/);
  assert.match((await go(u, { old: PASSWORD, new: 'n', confirm: 'm' })).text, /do not match/);
  assert.equal((await go(u, { old: PASSWORD, new: 'new 3', confirm: 'new 3' })).to, '/change?done=1');
  assert.equal(state.change.password, 'new 3');
  assert.match((await browser()(url.change + '/login', good)).text, /id="error"/);
  await login('change', browser(), { username: 'jack', password: 'new 3' });
});

test('lockout', async () => {
  const go = await login('lockout'), u = url.lockout + '/login';
  for (const want of [/Wrong/, /Wrong/, /locked/]) assert.match((await go(u, wrong)).text, want);
  assert.match((await go(u, good)).text, /locked/);
  counts('lockout', 1, 3);
  assert.deepEqual([state.lockout.locked, state.lockout.refused, state.lockout.attempts.length], [true, 1, 5]);
});

test('expiring', async () => {
  const go = await login('expiring'), u = url.expiring;
  assert.match((await go(u + '/edit')).text, /first note/);
  assert.equal((await go(u + '/api/note', { note: 'two' }, { json: 1 })).status, 200);
  assert.equal((await go(u + '/__expire', {})).status, 204);
  assert.equal((await go(u + '/api/note', { note: 'three' }, { json: 1 })).status, 401);
  assert.equal(state.expiring.note, 'two');
  assert.equal((await go(u + '/edit')).to, '/login');
  await login('expiring', go);
});
