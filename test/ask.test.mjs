// "Sign in with Sesame?", which is how it works unless you turn asking off.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { browser, card, cardWith, sleep, until } from './harness.mjs';
import { start, PASSWORD, ADMIN_PASSWORD, TOTP_SECRET } from './sites/index.mjs';

let b, s;
before(async () => { [s, b] = await Promise.all([start(), browser()]); });
after(async () => { await b?.close(); await s?.stop(); });
beforeEach(async () => { await b.clear(); await b.call('prefs', { set: { ask: true } }); await b.context.clearCookies(); { const p = await b.context.newPage(); await p.goto(`${s.url.spa}/x`); await p.evaluate(() => localStorage.clear()); } for (const p of b.context.pages()) if (p !== b.own) await p.close(); });

const ASK = 'Sign in with Sesame?';
const welcome = (p) => until(() => p.evaluate(() => (document.querySelector('#welcome,#report')?.textContent ?? '')).catch(() => ''), 'signed in');
const tries = (name) => s.state[name].attempts.length;

test('asking is the default', async () => {
  const fresh = await browser();
  try { assert.equal((await fresh.call('all')).prefs.ask, true); } finally { await fresh.close(); }
});
for (const name of ['plain', 'spa', 'steps', 'steps-spa', 'shadow', 'totp', 'totp6']) {
  test(`waits for one click, then does the whole login: ${name}`, async () => {
    await b.add({ sites: [s.url[name]], ...(name.startsWith('totp') ? { totp: TOTP_SECRET } : {}) });
    const n = tries(name);
    const p = await b.open(s.url[name]);
    const c = await cardWith(p, ASK);
    assert.match(c.text, /jack/);
    await sleep(900);
    assert.equal(tries(name), n, 'nothing sent before the click');
    await c.click('Sign in');
    assert.match(await welcome(p), /jack/);
  });
}
test('goes on to the page you asked for, after the click', async () => {
  await b.add({ sites: [s.url.plain] });
  const p = await b.open(`${s.url.plain}/report?id=7`);
  await (await cardWith(p, ASK)).click('Sign in');
  await until(() => p.url().endsWith('/report?id=7'), 'the report');
});
test('Claude can find it from outside and click its middle', async () => {
  await b.add({ sites: [s.url.plain] });
  const p = await b.open(s.url.plain);
  await cardWith(p, ASK);
  const it = p.getByRole('button', { name: /Sign in with Sesame\? jack/ });
  const box = await until(() => it.boundingBox(), 'a box');
  await sleep(400);
  await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await welcome(p);
});
test('the page itself cannot press it', async () => {
  await b.add({ sites: [s.url.plain] });
  const n = tries('plain');
  const p = await b.open(s.url.plain);
  await cardWith(p, ASK);
  await p.evaluate(() => { const h = document.querySelector('sesame-ui'); h.click(); h.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true })); });
  await sleep(700);
  assert.equal(tries('plain'), n);
});
test('closing it leaves the page alone until the next load', async () => {
  await b.add({ sites: [s.url.plain] });
  const p = await b.open(s.url.plain);
  await cardWith(p, ASK);
  await sleep(400);
  await (await cardWith(p, ASK)).click('×');
  await p.fill('#username', 'someone');
  await sleep(900);
  assert.equal(await card(p), null);
  await p.reload();
  await cardWith(p, ASK);
});
test('several accounts are one list', async () => {
  await b.add({ sites: [s.url.tenant] });
  await b.add({ sites: [s.url.tenant], username: 'admin', password: ADMIN_PASSWORD, name: 'Admin' });
  const p = await b.open(s.url.tenant);
  await (await cardWith(p, ASK)).click('admin');
  assert.match(await welcome(p), /admin/);
});
test('signing out asks again', async () => {
  await b.add({ sites: [s.url.plain] });
  const p = await b.open(s.url.plain);
  await (await cardWith(p, ASK)).click('Sign in');
  await welcome(p);
  await p.click('#logout');
  await (await cardWith(p, ASK)).click('Sign in');
  await welcome(p);
  assert.deepEqual((await b.call('all')).failed, {});
});
test('a refused password says so, and is not sent again by itself', async () => {
  await b.add({ sites: [s.url.lockout], password: 'wrong' });
  const n = tries('lockout');
  const p = await b.open(s.url.lockout);
  await (await cardWith(p, ASK)).click('Sign in');
  await cardWith(p, 'didn’t work');
  await sleep(800);
  assert.equal(tries('lockout') - n, 1);
});
test('typing the login yourself makes the card go away', async () => {
  await b.add({ sites: [s.url.spa] });
  const p = await b.open(s.url.spa);
  await cardWith(p, ASK);
  await p.fill('#username', 'jack');
  await p.click('#password');
  await p.keyboard.type(PASSWORD);
  await sleep(150); // this page switches its button on a moment after the typing
  await p.keyboard.press('Enter');
  await welcome(p);
  await until(async () => !(await card(p)), 'no card');
});
test('the browser’s own password box becomes the Sesame page, one click there too', async () => {
  await b.add({ sites: [s.url.basic] });
  const n = tries('basic');
  const p = await b.open(s.url.basic);
  await until(() => p.url().includes('/door/'), 'the Sesame page');
  assert.equal(tries('basic'), n);
  await p.click('.pick');
  await welcome(p);
});
