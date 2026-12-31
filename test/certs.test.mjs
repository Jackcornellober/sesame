// Certificate warnings on local devices: Sesame remembers a device's key, and Chrome started with the keys lets it in.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { browser, ID, sleep, until } from './harness.mjs';
import { start as startDevices } from './sites/devices/index.mjs';

let b, d;
before(async () => { [d, b] = await Promise.all([startDevices({ https: true }), browser()]); });
after(async () => { await b?.close(); await d?.stop(); });
const app = (p) => p.url().startsWith(`chrome-extension://${ID}/app/`);

test('remembers the keys of saved devices, and only of local https ones', async () => {
  await b.add({ sites: [d.httpsUrls.brother, d.urls.yealink, 'https://example.com'], username: '', password: 'initpass' });
  await b.own.evaluate(() => { location.hash = '#settings'; });
  await b.own.click('#pin-all');
  await until(async () => (await b.own.innerText('#certs')).includes('1 device key remembered'), 'the count');
  const { certs } = await b.call('all');
  assert.equal(certs.pins.length, 1);
  assert.equal(certs.pins[0].site, d.httpsUrls.brother);
  assert.equal(certs.active, false);
});
test('a remembered device that still warns gets a page that says why, with a way on', async () => {
  const p = await b.context.newPage();
  await p.goto(d.httpsUrls.brother).catch(() => {});
  await until(() => p.url().includes('#cert='), 'the Sesame page');
  await p.waitForSelector('#restart');
  assert.match(await p.innerText('main'), /needs a restart/);
  await p.click('#restart');
  await until(() => existsSync(join(b.home, 'restart-asked')), 'the restart to be asked for');
  assert.equal(readFileSync(join(b.home, 'restart-asked'), 'utf8'), (await b.call('all')).certs.pins[0].spki);
  // Asking for Chrome's own warning shows it, without being sent back here.
  await p.click('#warning').catch(() => {});
  await sleep(1500);
  assert.equal(await p.title(), 'Privacy error');
  // A device nobody remembered is left to Chrome.
  const q = await b.context.newPage();
  await q.goto(d.httpsUrls.yealink).catch(() => {});
  await sleep(1200);
  assert.equal(await q.title(), 'Privacy error');
});
test('deleting the login forgets the key', async () => {
  const { items } = await b.call('all');
  await b.call('remove', { ids: items.map((i) => i.id) });
  assert.equal((await b.call('all')).certs.pins.length, 0);
});
test('Chrome started with the key opens the device, signs in, and remembers the key by itself', async () => {
  await b.add({ sites: [d.httpsUrls.brother], username: '', password: 'initpass' });
  await b.call('pin_all');
  const [{ spki }] = (await b.call('all')).certs.pins;
  const c = await browser({ args: [`--ignore-certificate-errors-spki-list=${spki}`], env: { SESAME_TEST_PINS_ACTIVE: '1' } });
  try {
    await c.call('prefs', { set: { ask: false } });
    await c.add({ sites: [d.httpsUrls.brother], username: '', password: 'initpass' });
    const p = await c.open(d.httpsUrls.brother);
    await p.waitForSelector('#logout', { timeout: 8000 });
    const certs = await until(async () => { const x = (await c.call('all')).certs; return x.pins.length ? x : null; }, 'the key');
    assert.equal(certs.pins[0].spki, spki);
    assert.equal(certs.active, true);
    assert.equal(c.context.pages().some(app) && c.context.pages().some((x) => x.url().includes('#cert=')), false);
  } finally { await c.close(); }
});
