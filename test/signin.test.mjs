import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { browser, card, cardWith, sleep, until } from './harness.mjs';
import { start, PASSWORD, ADMIN_PASSWORD, TOTP_SECRET } from './sites/index.mjs';
import { start as startDevices } from './sites/devices/index.mjs';

let b, s, d;
before(async () => { [s, d, b] = await Promise.all([start(), startDevices(), browser()]); });
after(async () => { await b?.close(); await s?.stop(); await d?.stop(); });
beforeEach(async () => { b.context.setDefaultTimeout(8000); await b.clear(); { const p = await b.context.newPage(); p.setDefaultTimeout(8000); await p.goto(`${s.url.spa}/x`); await p.evaluate(() => localStorage.clear()); } await b.context.clearCookies(); for (const p of b.context.pages()) if (p !== b.own) await p.close(); });

const welcome = (p, what = 'signed in') => until(() => p.evaluate(() => (document.querySelector('#welcome,#report')?.textContent ?? '')).catch(() => ''), what);
const tries = (name) => s.state[name].attempts.length;
async function typeLogin(p, user, pass) {
  if (user !== null) await p.fill('#username', user);
  await p.click('#password');
  await p.keyboard.type(pass);
  await sleep(90); // some pages switch the button on a moment later
  await p.keyboard.press('Enter');
}

for (const name of ['plain', 'spa', 'steps', 'steps-spa', 'shadow', 'divbutton', 'basic', 'digest', 'expiring']) {
  test(`signs in: ${name}`, async () => {
    await b.add({ sites: [s.url[name]] });
    const n = tries(name);
    const p = await b.open(s.url[name]);
    assert.match(await welcome(p), /jack/);
    assert.deepEqual(s.state[name].attempts.slice(n).filter((a) => !a.ok), []);
    await until(async () => (await b.items())[0].uses === 1, 'use counted');
  });
}
for (const name of ['totp', 'totp6']) {
  test(`signs in with a code: ${name}`, async () => {
    await b.add({ sites: [s.url[name]], totp: TOTP_SECRET });
    assert.match(await welcome(await b.open(s.url[name])), /jack/);
  });
}
test('signs in: password only, javascript link', async () => {
  await b.add({ sites: [s.url.jslink], username: '' });
  await welcome(await b.open(s.url.jslink));
});
test('signs in: frameset', async () => {
  await b.add({ sites: [s.url.frames] });
  const p = await b.open(s.url.frames);
  await until(() => p.frames().some((f) => f.url().endsWith('/home')), 'home in the frame');
});
test('Yealink, old Yealink and Brother', async () => {
  await b.add({ sites: [d.urls.yealink, d.urls['yealink-old']], username: 'admin', password: 'admin' });
  await b.add({ sites: [d.urls.brother], username: '', password: 'initpass' });
  for (const [name, sel] of [['yealink', '#idLogout'], ['yealink-old', '#menu'], ['brother', '#logout']]) {
    const p = await b.open(d.urls[name]);
    await until(() => p.locator(sel).count().catch(() => 0), name);
    assert.equal(d.devices[name].state().logins.bad, 0);
  }
});
test('goes on to the page you asked for', async () => {
  await b.add({ sites: [s.url.plain] });
  const p = await b.open(`${s.url.plain}/report?id=7`);
  await until(() => p.url().endsWith('/report?id=7'), 'the report');
  await cardWith(p, 'You’re in');
});
test('comes back when a session ends halfway', async () => {
  await b.add({ sites: [s.url.expiring] });
  const p = await b.open(s.url.expiring);
  await cardWith(p, 'You’re in');
  await p.goto(`${s.url.expiring}/edit`);
  await sleep(1600);
  await fetch(`${s.url.expiring}/__expire`, { method: 'POST' });
  await p.fill('#note', 'hello');
  await Promise.all([p.waitForURL('**/login'), p.click('#save')]);
  await p.waitForURL('**/edit', { timeout: 8000 });
});
test('stops after one refusal, also in new tabs, and tries again on request', async () => {
  const item = await b.add({ sites: [s.url.lockout], password: 'wrong' });
  const p = await b.open(s.url.lockout);
  const c = await cardWith(p, 'didn’t work');
  await p.goto(s.url.lockout);
  await cardWith(p, 'didn’t work');
  const p2 = await b.open(s.url.lockout);
  await cardWith(p2, 'didn’t work');
  await sleep(500);
  assert.equal(tries('lockout'), 1);
  assert.ok(c);
  await b.call('put', { item: { id: item.id, password: PASSWORD } });
  await p2.goto(s.url.lockout);
  await welcome(p2);
});
test('refusal without a page load is noticed', async () => {
  await b.add({ sites: [s.url.spa], password: 'wrong' });
  const n = tries('spa');
  const p = await b.open(s.url.spa);
  await cardWith(p, 'didn’t work');
  await sleep(1000);
  assert.equal(tries('spa') - n, 1);
  assert.equal(await p.inputValue('#password'), '');
});
test('signing out stays signed out until you say so', async () => {
  await b.add({ sites: [s.url.plain] });
  const p = await b.open(s.url.plain);
  await welcome(p);
  const n = tries('plain');
  await p.click('#logout');
  const c = await cardWith(p, 'You signed out');
  assert.equal(tries('plain'), n);
  await c.click('jack');
  await welcome(p);
});
test('two accounts: asks, then a main one', async () => {
  await b.add({ sites: [s.url.tenant] });
  const admin = await b.add({ sites: [s.url.tenant], username: 'admin', password: ADMIN_PASSWORD, name: 'Admin' });
  const p = await b.open(s.url.tenant);
  await (await cardWith(p, 'Who’s signing in')).click('admin');
  assert.match(await welcome(p), /admin/);
  await b.context.clearCookies();
  await b.call('put', { item: { id: admin.id, primary: true } });
  assert.match(await welcome(await b.open(s.url.tenant)), /admin/);
});
test('a form that posts to another site asks once', async () => {
  await b.add({ sites: [s.url.crosspost] });
  const n = tries('crosspost');
  const p = await b.open(s.url.crosspost);
  const c = await cardWith(p, 'elsewhere');
  assert.equal(tries('crosspost'), n);
  await c.click('jack');
  await welcome(p);
  await b.context.clearCookies();
  await welcome(await b.open(s.url.crosspost));
});
test('leaves alone: settings, sign-up, other sites, framed logins', async () => {
  await b.add({ sites: [s.url.settings, s.url.signup, s.url.plain] });
  const p = await b.open(s.url.settings);
  await welcome(p);
  await p.goto(`${s.url.settings}/settings`);
  const q = await b.open(`${s.url.signup}/signup`);
  const n = tries('plain');
  const f = await b.open(s.url['framed-evil']);
  const t = await b.open(s.url.tenant);
  await sleep(1500);
  assert.equal(await p.inputValue('#smbpass'), '');
  assert.equal(await q.inputValue('#password'), '');
  assert.equal(tries('plain'), n);
  assert.equal(await card(t), null);
  assert.ok(f);
});
test('paused does nothing', async () => {
  await b.add({ sites: [s.url.plain] });
  await b.call('prefs', { set: { paused: true } });
  const p = await b.open(s.url.plain);
  await sleep(900);
  assert.equal(await p.inputValue('#username'), '');
});

