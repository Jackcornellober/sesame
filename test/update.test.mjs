import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { browser, ID, sleep, until } from './harness.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
// Stands in for Sesame Setup: puts a manifest with the new version where the helper looks, and in the loaded extension.
const program = (v) => Buffer.from(`#!/bin/sh\nmkdir -p "$SESAME_HOME/extension"\nsed -i -E 's/"version": "[^"]*"/"version": "${v}"/' "$SESAME_TEST_EXT/manifest.json"\ncp "$SESAME_TEST_EXT/manifest.json" "$SESAME_HOME/extension/manifest.json"\n`);
const files = {};
function publish(v, key = privateKey) {
  const p = program(v), file = `Sesame-${v}.exe`;
  const payload = Buffer.from(JSON.stringify({ version: v, file, size: p.length, sha256: createHash('sha256').update(p).digest('hex'), notes: 'Better doors' }));
  files['/latest.json'] = JSON.stringify({ payload: payload.toString('base64'), sig: sign(null, Buffer.concat([Buffer.from('sesame-update-1\n'), payload]), key).toString('base64') });
  files[`/${file}`] = p;
}
let b, server;
before(async () => {
  server = http.createServer((q, r) => { const f = files[q.url]; r.writeHead(f ? 200 : 404).end(f); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  b = await browser({ updates: `http://127.0.0.1:${server.address().port}/`, updateKey: raw });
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
test('a signed one installs, waits while a Sesame page is in front, then loads and keeps the logins', async () => {
  const was = (await b.call('all')).version;
  await b.add({ sites: ['http://10.1.1.1'] });
  publish('9.1.0');
  await b.own.bringToFront();
  const u = await b.call('check_update');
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
