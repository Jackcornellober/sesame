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

// ---- saving ----
for (const name of ['plain', 'spa', 'steps', 'crosspost', 'shadow', 'divbutton']) {
  test(`offers to save: ${name}`, async () => {
    const p = await b.open(s.url[name]);
    if (name === 'steps') { await p.fill('#username', 'jack'); await p.keyboard.press('Enter'); await p.waitForSelector('#password'); await typeLogin(p, null, PASSWORD); } else {
      await p.waitForSelector('#username');
      if (name === 'divbutton') { await p.fill('#username', 'jack'); await p.fill('#password', PASSWORD); await p.click('.btn'); } else await typeLogin(p, 'jack', PASSWORD);
    }
    const c = await cardWith(p, 'Save this login?');
    await c.click('Save');
    await cardWith(p, 'Saved.');
    const [i] = await b.items();
    assert.equal(i.username, 'jack');
    assert.deepEqual(i.sites, [s.url[name]]);
    await b.context.clearCookies();
    if (name === 'spa') await p.evaluate(() => localStorage.clear());
    await p.close();
    await welcome(await b.open(s.url[name]), 'automatic sign-in afterwards');
  });
}
test('a wrong password is not offered, a known one neither', async () => {
  const p = await b.open(s.url.plain);
  await p.waitForSelector('#username');
  await typeLogin(p, 'jack', 'nope');
  await sleep(1200);
  assert.equal(await card(p), null);
  await b.add({ sites: [s.url.tenant], auto: false });
  const q = await b.open(s.url.tenant);
  await cardWith(q, 'Sign in?');
  await typeLogin(q, 'jack', PASSWORD);
  await welcome(q);
  await sleep(1000);
  assert.equal(await card(q), null);
});
test('never ask here', async () => {
  const p = await b.open(s.url.plain);
  await p.waitForSelector('#username');
  await typeLogin(p, 'jack', PASSWORD);
  await (await cardWith(p, 'Save this login?')).click('Never');
  await b.context.clearCookies();
  await p.goto(s.url.plain);
  await typeLogin(p, 'jack', PASSWORD);
  await welcome(p);
  await sleep(900);
  assert.equal(await card(p), null);
});
test('changing a password offers an update', async () => {
  const item = await b.add({ sites: [s.url.change] });
  const p = await b.open(s.url.change);
  await welcome(p);
  await p.goto(`${s.url.change}/change`);
  for (const [k, v] of [['#old', PASSWORD], ['#new', 'brand new 9'], ['#confirm', 'brand new 9']]) await p.fill(k, v);
  await p.keyboard.press('Enter');
  await (await cardWith(p, 'Update the password?')).click('Update');
  await cardWith(p, 'Password updated');
  assert.equal((await b.call('reveal', { itemId: item.id })).password, 'brand new 9');
});
test('a key fills the settings page, both boxes', async () => {
  await b.add({ sites: [s.url.settings] });
  await b.add({ type: 'key', name: 'Scanner service account', username: 'CORP\\svc-scan', password: 'smb secret 5', sites: [] });
  const p = await b.open(s.url.settings);
  await welcome(p);
  await p.goto(`${s.url.settings}/settings`);
  await p.click('#smbpass');
  await (await cardWith(p, 'Fill with Sesame')).click('Scanner service');
  await until(() => p.inputValue('#smbpass2'), 'second box');
  await p.click('button[type=submit]');
  await p.waitForSelector('#saved');
  assert.equal(s.state.settings.smb.password, 'smb secret 5');
});
test('another device of the same kind can borrow a login', async () => {
  await b.add({ name: 'Front desk', kind: 'yealink', sites: ['http://127.0.0.1:9'], username: 'admin', password: 'admin' });
  const p = await b.open(d.urls.yealink);
  await (await cardWith(p, 'Another Yealink')).click('Front desk');
  await p.waitForSelector('#idLogout');
  assert.equal((await b.items())[0].sites.length, 2);
});
test('sign-in box page for sites without a login form', async () => {
  const fresh = await start(); // Chrome remembers the basic sign-in of the other one
  const p = await b.open(fresh.url.basic + '/home');
  await until(() => p.url().includes('/door/'), 'the Sesame sign-in page');
  await p.fill('#username', 'jack');
  await p.fill('#password', PASSWORD);
  await p.click('#go');
  await welcome(p);
  await until(async () => (await b.items()).length === 1, 'saved');
  await fresh.stop();
});
test('a folder password typed into a scanner is offered as a key, then fills the next scanner profile', async () => {
  await b.add({ sites: [d.urls.brother], username: '', password: 'initpass' });
  const p = await b.open(d.urls.brother);
  await p.waitForSelector('#logout');
  await p.goto(`${d.urls.brother}/scan/profile.html?idx=1`);
  const [user, pass, again] = [await p.locator('input[type=text]').last().getAttribute('id'), ...await p.locator('#main input[type=password]').evaluateAll((l) => l.map((i) => i.id))];
  await p.fill(`#${user}`, 'CORP\\svc-scan');
  for (const id of [pass, again]) { await p.click(`#${id}`); await p.keyboard.type('folder pw 7'); }
  await p.click('#main input[type=submit]');
  const c = await cardWith(p, 'Save this as a key?');
  await c.click('Save');
  await cardWith(p, 'Saved as a key');
  const key = (await b.items()).find((i) => i.type === 'key');
  assert.equal(key.username, 'CORP\\svc-scan');
  assert.equal((await b.call('reveal', { itemId: key.id })).password, 'folder pw 7');
  // The scanner's own login is untouched.
  assert.equal((await b.call('reveal', { itemId: (await b.items()).find((i) => i.type === 'site').id })).password, 'initpass');
  await p.goto(`${d.urls.brother}/scan/profile.html?idx=2`);
  await p.click(`#${pass}`);
  await (await cardWith(p, 'Fill with Sesame')).click('CORP');
  await until(() => p.inputValue(`#${again}`), 'both boxes');
  await p.click('#main input[type=submit]');
  await sleep(3200);
  assert.equal(await card(p), null, 'a key that was filled in is not offered again');
  // Typing the same one by hand is not news either. A different one for the same account is an update.
  await p.goto(`${d.urls.brother}/scan/profile.html?idx=2`);
  await p.fill(`#${user}`, 'CORP\\svc-scan');
  for (const id of [pass, again]) { await p.click(`#${id}`); await p.keyboard.type('folder pw 8'); }
  await p.click('#main input[type=submit]');
  await (await cardWith(p, 'Update the password?')).click('Update');
  await until(async () => (await b.call('reveal', { itemId: key.id })).password === 'folder pw 8', 'the update');
  assert.equal((await b.items()).filter((i) => i.type === 'key').length, 1);
});
test('no key is offered for the device’s own login password, nor on a site that isn’t saved', async () => {
  await b.add({ sites: [d.urls.brother], username: '', password: 'initpass' });
  const p = await b.open(d.urls.brother);
  await p.waitForSelector('#logout');
  await p.goto(`${d.urls.brother}/scan/profile.html?idx=1`);
  const ids = await p.locator('#main input[type=password]').evaluateAll((l) => l.map((i) => i.id));
  for (const id of ids) { await p.click(`#${id}`); await p.keyboard.type('initpass'); }
  await p.click('#main input[type=submit]');
  await sleep(3300);
  assert.equal(await card(p), null);
  const q = await b.open(`${s.url.settings}/login`);
  await typeLogin(q, 'jack', PASSWORD);
  await (await cardWith(q, 'Save this login?')).click('Not now');
  await q.goto(`${s.url.settings}/settings`);
  for (const id of ['smbpass', 'smbpass2']) { await q.click(`#${id}`); await q.keyboard.type('some pw 1'); }
  await q.click('button[type=submit]');
  await sleep(3300);
  assert.equal(await card(q), null);
});
