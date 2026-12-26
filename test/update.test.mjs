import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { browser, ID, sleep, until } from './harness.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
// Stands in for Sesame Setup: puts a manifest with the new version where the helper looks, and in the loaded extension.
const program = (v) => Buffer.from(`#!/bin/sh\nmkdir -p "$SESAME_HOME/extension"\nsed -i -E 's/"version": "[^"]*"/"version": "${v}"/' "$SESAME_TEST_EXT/manifest.json"\ncp "$SESAME_TEST_EXT/manifest.json" "$SESAME_HOME/extension/manifest.json"\n`);
const files = {}, broken = {}, asked = [];
function publish(v, key = privateKey) {
  const p = program(v), file = `Sesame-${v}.exe`;
  const payload = Buffer.from(JSON.stringify({ version: v, file, size: p.length, sha256: createHash('sha256').update(p).digest('hex'), notes: 'Better doors' }));
  files['/latest.json'] = JSON.stringify({ payload: payload.toString('base64'), sig: sign(null, Buffer.concat([Buffer.from('sesame-update-1\n'), payload]), key).toString('base64') });
  files[`/${file}`] = p;
}
let b, server;
before(async () => {
  server = http.createServer((q, r) => { const [path] = q.url.split('?'), spare = path.startsWith('/spare/'); asked.push(path); if (broken.main && !spare || broken.spare && spare) return r.writeHead(503).end(); const f = files[path.replace('/spare', '')]; r.writeHead(f ? 200 : 404).end(f); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  b = await browser({ updates: `http://127.0.0.1:${server.address().port}/`, spare: `http://127.0.0.1:${server.address().port}/spare/`, updateKey: raw });
  // Chrome only keeps an unpacked extension through a reload in developer mode.
  const d = await b.context.newPage();
  await d.goto('chrome://extensions');
  await d.evaluate(() => new Promise((r) => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, r)));
});
after(async () => { await b?.close(); server?.closeAllConnections(); server?.close(); });

test('a release signed by someone else is refused', async () => {
  publish('9.0.0', generateKeyPairSync('ed25519').privateKey);
  const u = await b.call('check_update');
  assert.match(u.error, /isn't signed/);
  assert.equal((await b.call('all')).update.installed, '');
});
test('a failing server is retried, and the next check comes soon instead of hours later', async () => {
  broken.main = broken.spare = true;
  asked.length = 0;
  const u = await b.call('check_update');
  assert.equal(u.error, 'The update server answered 503.');
  assert.equal(asked.length, 6);
  assert.ok(u.next - Date.now() < 11 * 60000, 'soon');
  // The second address alone is enough.
  broken.spare = false;
  publish('0.0.1');
  const v = await b.call('check_update');
  assert.equal(v.error, '');
  assert.equal(v.latest, '0.0.1');
  assert.ok(v.next - Date.now() > 2 * 3600000, 'hours');
});
test('a signed one installs, by the second address, waits while a Sesame page is in front, then loads and keeps the logins', async () => {
  const was = (await b.call('all')).version;
  await b.add({ sites: ['http://10.1.1.1'] });
  publish('9.1.0');
  await b.own.bringToFront();
  const u = await b.call('check_update');
  broken.main = false;
  assert.equal(u.error, '');
  assert.equal(u.installed, '9.1.0');
  await sleep(500);
  assert.equal((await b.call('all')).version, was);
  await b.own.evaluate(() => { location.hash = '#settings'; });
  await b.own.click('#update');
  const page = await until(() => b.context.pages().find((p) => p !== b.own && p.url().startsWith(`chrome-extension://${ID}/app/`)), 'the page to come back', 10000);
  const now = await until(() => page.evaluate(() => chrome.runtime.sendMessage({ type: 'all' })).catch(() => null), 'the new version');
  assert.equal(now.version, '9.1.0');
  assert.equal(now.items.length, 1);
  assert.equal(now.log[0].what, 'update');
});
test('a refusal that was really a logout is forgotten, a true one is kept', async () => {
  const page = b.context.pages().find((p) => p.url().startsWith(`chrome-extension://${ID}/app/`));
  const at = Date.now() - 60000;
  await page.evaluate((t) => chrome.storage.local.set({ forgiven: false, failed: { a: { 'https://10.0.0.1': t }, b: { 'https://10.0.0.2': t } }, log: [{ at: t - 9000, what: 'in', item: 'a', site: 'https://10.0.0.1', name: '' }] }), at);
  const manifest = JSON.parse(readFileSync(join(b.ext, 'manifest.json'), 'utf8'));
  writeFileSync(join(b.ext, 'manifest.json'), JSON.stringify({ ...manifest, version: '9.1.5' }));
  await page.reload().catch(() => {});
  const all = await until(async () => { for (const p of b.context.pages()) { const r = await p.evaluate(() => chrome.runtime.sendMessage({ type: 'all' })).catch(() => null); if (r?.version === '9.1.5') return r; } return null; }, 'the restart', 10000);
  assert.deepEqual(all.failed, { a: {}, b: { 'https://10.0.0.2': at } });
});
test('a page opened while an older version still runs switches over, and the settings draw', async () => {
  const page = b.context.pages().find((p) => p.url().startsWith(`chrome-extension://${ID}/app/`));
  // Setup run by hand: new files in the folder, the old worker still going.
  const manifest = JSON.parse(readFileSync(join(b.ext, 'manifest.json'), 'utf8'));
  writeFileSync(join(b.ext, 'manifest.json'), JSON.stringify({ ...manifest, version: '9.2.0' }));
  await page.close();
  const errors = [];
  b.context.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)));
  await b.open(`chrome-extension://${ID}/app/index.html#settings`);
  const now = await until(async () => {
    for (const p of b.context.pages().filter((x) => x.url().endsWith('#settings'))) {
      const v = await p.evaluate(() => (document.querySelector('main h1')?.textContent === 'Settings' ? document.querySelector('#ver').textContent : '')).catch(() => '');
      if (v.includes('9.2.0')) return v;
    }
    return '';
  }, 'the new version', 10000);
  assert.match(now, /9\.2\.0/);
  assert.deepEqual(errors, []);
});
test('an older worker that knows nothing of updates does not break the settings', async () => {
  const p = await b.context.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.addInitScript(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async (m) => { const r = await send(m); if (m.type === 'all') delete r.update; return r; };
  });
  await p.goto(`chrome-extension://${ID}/app/index.html#settings`);
  await p.waitForSelector('#update');
  assert.deepEqual(errors, []);
});
