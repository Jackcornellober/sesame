// Starts Chrome with the extension and the Linux build of the helper, and gives tests a few handles.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const load = (base) => { try { return createRequire(base)('playwright'); } catch { return null; } };
const { chromium } = load(import.meta.url) ?? load('/opt/node22/lib/node_modules/');
const ROOT = new URL('../', import.meta.url).pathname;
export const ID = readFileSync(join(ROOT, 'extension/EXTENSION_ID'), 'utf8').trim();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, what = 'condition', ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(80);
  }
}

export async function browser({ colorScheme = 'light', updates = 'http://127.0.0.1:9/', spare = 'http://127.0.0.1:9/', updateKey = '', args = [], env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sesame-'));
  const host = join(dir, 'host'), home = join(dir, 'home'), hosts = join(dir, 'profile/NativeMessagingHosts');
  mkdirSync(hosts, { recursive: true });
  mkdirSync(home);
  cpSync(join(ROOT, 'extension'), join(dir, 'ext'), { recursive: true });
  // Tests never ask the real update server.
  const update = join(dir, 'ext/lib/update.js');
  writeFileSync(update, readFileSync(update, 'utf8').replace(/const API = '[^']+'/, `const API = '${updates}'`).replace(/const RAW = '[^']+'/, `const RAW = '${spare}'`));
  if (!existsSync(join(ROOT, 'helper/embed/extension'))) mkdirSync(join(ROOT, 'helper/embed/extension'), { recursive: true });
  execFileSync('go', ['build', '-o', host, '.'], { cwd: join(ROOT, 'helper'), stdio: 'inherit' });
  writeFileSync(join(hosts, 'com.sesame.helper.json'), JSON.stringify({ name: 'com.sesame.helper', description: 'Sesame', path: host, type: 'stdio', allowed_origins: [`chrome-extension://${ID}/`] }));
  const context = await chromium.launchPersistentContext(join(dir, 'profile'), {
    executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: false, colorScheme, viewport: { width: 1100, height: 720 },
    env: { ...process.env, SESAME_HOME: home, SESAME_UPDATE_KEY: updateKey, SESAME_TEST_EXT: join(dir, 'ext'), SESAME_TEST_CAN_LAUNCH: '1', ...env },
    args: ['--headless=new', `--load-extension=${join(dir, 'ext')}`, `--disable-extensions-except=${join(dir, 'ext')}`, ...args],
  });
  if (!context.serviceWorkers().length) await context.waitForEvent('serviceworker', { timeout: 15000 });
  const own = await until(() => context.pages().find((p) => p.url().includes('app/index.html')), 'the welcome page');
  const call = (type, args = {}) => own.evaluate((m) => chrome.runtime.sendMessage(m), { type, ...args });
  return {
    context, own, call, home, ext: join(dir, 'ext'),
    add: async (item) => (await call('put', { item: { type: 'site', name: 'Test', username: 'jack', password: 'correct horse 1', ...item } })).item,
    clear: async () => { const { items } = await call('all'); await call('remove', { ids: items.map((i) => i.id) }); await call('prefs', { set: { paused: false, ask: false, never: [], returnTo: true } }); await own.evaluate(() => chrome.storage.local.set({ siteInfo: {} })); },
    items: async () => (await call('all')).items,
    open: async (url) => { const p = await context.newPage(); await p.goto(url, { waitUntil: 'commit' }).catch(() => {}); return p; },
    close: async () => { await context.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

/** Reads the card in the closed shadow root and presses its buttons with real mouse events. */
export async function card(page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const nodes = [];
    const walk = (n, inside) => {
      const here = inside || n.localName === 'sesame-ui';
      if (here) nodes.push(n);
      for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? []), ...(n.contentDocument ? [n.contentDocument] : [])]) walk(c, here);
    };
    walk(root, false);
    const texts = (n) => [n.nodeType === 3 ? n.nodeValue : '', ...(n.children ?? []).map(texts)].join(' ');
    const text = nodes.filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join('|');
    if (!text) return null;
    const press = async (n) => {
      const c = await page.context().newCDPSession(page);
      await c.send('DOM.getDocument', { depth: -1, pierce: true });
      const { model } = await c.send('DOM.getBoxModel', { backendNodeId: n.backendNodeId });
      const q = model.content;
      await page.mouse.click((q[0] + q[4]) / 2, (q[1] + q[5]) / 2);
      await c.detach();
    };
    return {
      text,
      click: async (label) => { const b = nodes.find((n) => n.localName === 'button' && texts(n).includes(label)); if (!b) throw new Error(`no button ${label} in ${text}`); await press(b); },
    };
  } finally { await cdp.detach(); }
}
export const cardWith = (page, words) => until(async () => { const c = await card(page).catch(() => null); return c && c.text.includes(words) ? c : null; }, `a card saying "${words}"`);
