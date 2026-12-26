// node --test test/sites/devices/devices.test.mjs   Checks the simulators over HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from './index.mjs';
import './yealink-crypto.js';

const post = (url, body, headers = {}) => fetch(url, { method: 'POST', redirect: 'manual', headers, body: new URLSearchParams(body) });
const get = (url, headers = {}) => fetch(url, { redirect: 'manual', headers });
const cookie = (r) => r.headers.getSetCookie()[0]?.split(';')[0];
const field = (html, label) => new RegExp(`<label for="([^"]+)">${label}</label>`).exec(html)[1];

async function yealinkLogin(base, password) {
  const r = await get(`${base}/servlet?m=mod_listener&p=login&q=loginForm`);
  const html = await r.text(), v = (n) => new RegExp(`${n}="([^"]+)"`).exec(html)[1];
  const enc = globalThis.yealinkEncrypt(v('g_rsa_n'), v('g_rsa_e'), v('g_session'), password);
  const res = await post(`${base}/servlet?m=mod_listener&p=login&q=login&Rajax=0.5`, { ...enc, username: 'admin' }, { cookie: cookie(r) });
  return { status: (await res.json()).authstatus, headers: { cookie: cookie(res) } };
}
async function brotherLogin(base, password) {
  const html = await (await get(`${base}/general/status.html`)).text();
  const res = await post(`${base}/general/status.html`, { [/LogBox" name="([^"]+)"/.exec(html)[1]]: password, loginurl: '/general/status.html' });
  return { status: res.status, headers: { cookie: cookie(res) }, text: await res.text() };
}
const withSim = (opts, fn) => async () => { const sim = await start({ port: 0, ...opts }); try { await fn(sim); } finally { await sim.stop(); } };

test('yealink: encrypted sign-in, change, lockout', withSim({ passwords: { yealink: 'pä;ss 1' } }, async ({ urls, devices }) => {
  const s = await yealinkLogin(urls.yealink, 'pä;ss 1');
  assert.equal(s.status, 'done');
  const url = `${urls.yealink}/servlet?m=mod_data&p=settings-preference&q=`;
  const html = await (await get(url + 'load', s.headers)).text();
  const token = /name="token" value="([^"]+)"/.exec(html)[1];
  assert.equal((await post(url + 'write', { Backlight: '30' }, s.headers)).status, 403);
  assert.equal((await post(url + 'write', { token, Backlight: '30' }, s.headers)).status, 302);
  assert.equal(devices.yealink.state().config.Backlight, '30');
  await get(`${urls.yealink}/servlet?key=Reboot`, s.headers);
  assert.equal(devices.yealink.state().reboots, 1);
  for (const want of ['none', 'none', 'locked', 'locked']) assert.equal((await yealinkLogin(urls.yealink, 'nope')).status, want);
  assert.equal((await yealinkLogin(urls.yealink, 'pä;ss 1')).status, 'locked');
}));

test('yealink old: HTTP basic', withSim({ passwords: { 'yealink-old': 's3cret' } }, async ({ urls, devices }) => {
  const url = urls['yealink-old'] + '/servlet?p=status&q=load', h = (p) => ({ authorization: 'Basic ' + btoa('admin:' + p) });
  const r = await get(url);
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate'), /^Basic/);
  assert.equal(devices['yealink-old'].state().logins.bad, 0);
  assert.match(await (await get(url, h('s3cret'))).text(), /Firmware Version/);
  assert.equal((await get(url, h('x'))).status, 401);
}));

test('brother: sign-in, SMB profile, CSRF, admin password, lockout', withSim({ passwords: { brother: 'pw1' } }, async ({ urls, devices }) => {
  const s = await brotherLogin(urls.brother, 'pw1');
  assert.equal(s.status, 301);
  const url = `${urls.brother}/scan/profile.html?idx=1`;
  const html = await (await get(url, s.headers)).text();
  assert.ok(!html.includes('old-smb-password'));
  const body = { CSRFToken: /CSRFToken" value="([^"]+)"/.exec(html)[1], [field(html, 'Profile Name')]: 'Scans', [field(html, 'Password')]: 'new-smb', [field(html, 'Retype password')]: 'new-smb' };
  assert.match(await (await post(url, body, s.headers)).text(), /Submit OK/);
  assert.equal((await post(url, body, s.headers)).status, 403);
  const st = devices.brother.state();
  assert.equal(st.config.profiles[1].password, 'new-smb');
  assert.equal(st.changes.length, 1);
  for (let i = 0; i < 4; i++) assert.match((await brotherLogin(urls.brother, 'no')).text, /Incorrect/);
  assert.match((await brotherLogin(urls.brother, 'no')).text, /locked/);
  assert.match((await brotherLogin(urls.brother, 'pw1')).text, /locked/);
}));

test('state side channel and https redirect', withSim({ httpsRedirect: true }, async ({ urls, httpsUrls, stateUrl }) => {
  assert.equal((await get(urls.brother + '/x?y=1')).headers.get('location'), httpsUrls.brother + '/x?y=1');
  await fetch(stateUrl + '/__set/brother', { method: 'POST', body: '{"password":"zz"}' });
  assert.equal((await (await fetch(stateUrl + '/__state')).json()).brother.password, 'zz');
}));

