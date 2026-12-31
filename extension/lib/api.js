// What the popup, the logins page and the sign-in page can ask for.
import { ask } from './helper.js';
import { hostOf, kinds, originOf } from './sites.js';
import { checkUpdate } from './update.js';
import { DEFAULTS, clearFailed, db, note, refresh, save, vault } from './state.js';

/** Devices on your network whose certificate Chrome doesn't know: https, and not a public site. */
export const hasOwnCert = (origin) => origin.startsWith('https://') && kinds.isLocal(new URL(origin).hostname);
/** Remembers the key a device shows now, so Chrome can skip its certificate warning. */
export async function rememberKey(origin, item) {
  if (!hasOwnCert(origin)) return null;
  const r = await ask('pin', { site: origin }).catch(() => null);
  if (r?.status === 'changed') note('cert', item, origin);
  return r?.status ?? null;
}
export const certs = () => ask('pins').catch(() => ({ pins: [], active: false, canLaunch: false }));

const errors = new Map(); // address -> Chrome's reason, from our own checks
chrome.webRequest.onErrorOccurred.addListener((d) => { if (d.initiator === location.origin) errors.set(originOf(d.url), d.error); }, { urls: ['http://*/*', 'https://*/*'] });

async function reach(origin) {
  errors.delete(origin);
  try { await fetch(`${origin}/`, { mode: 'no-cors', cache: 'no-store', credentials: 'omit', redirect: 'manual', signal: AbortSignal.timeout(5000) }); return 'up'; } catch {
    // A certificate Chrome doesn't know still means that something answered.
    return /CERT|SSL/.test(errors.get(origin) ?? '') ? 'up' : 'down';
  }
}

/** Logins changed by an import or restore get a fresh chance. */
async function bulk(work) {
  const was = new Map(vault.items.map((i) => [i.id, i.updated]));
  const r = await work();
  await refresh();
  for (const i of vault.items) if (was.get(i.id) !== i.updated) clearFailed(i.id);
  return r;
}

export const api = {
  check_update: checkUpdate,
  async all() {
    await refresh();
    return { items: vault.items, error: vault.error, code: vault.code, prefs: db.prefs, failed: db.failed, siteInfo: db.siteInfo, update: db.update, certs: await certs(), log: db.log, total: db.total, version: chrome.runtime.getManifest().version };
  },
  search({ text }) {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const rows = vault.items.filter((i) => i.type === 'site').flatMap((i) => i.sites.map((s) => {
      const info = db.siteInfo[s] ?? {};
      return { id: i.id, site: s, url: `${s}/`, host: hostOf(s), name: info.name || i.name, username: i.username, kind: info.kind || i.kind, used: info.seen ?? 0, hay: `${info.name ?? ''} ${i.name} ${hostOf(s)} ${i.username} ${kinds.label(info.kind || i.kind)} ${i.note ?? ''}`.toLowerCase() };
    }));
    return { results: rows.filter((r) => words.every((w) => r.hay.includes(w))).sort((a, b) => b.used - a.used || a.name.localeCompare(b.name)) };
  },
  async put({ item }) {
    const r = await ask('put', { item });
    if (item.password !== undefined) clearFailed(r.item.id);
    note(item.id ? 'edited' : 'saved', r.item, r.item.sites[0] ?? '');
    return r;
  },
  async remove({ ids }) {
    const gone = vault.items.filter((i) => ids.includes(i.id)), rest = vault.items.filter((i) => !ids.includes(i.id));
    const r = await ask('delete', { ids });
    ids.forEach((id) => clearFailed(id));
    for (const s of gone.flatMap((i) => i.sites)) if (!rest.some((i) => i.sites.includes(s))) delete db.siteInfo[s];
    await save('siteInfo');
    const left = gone.flatMap((i) => i.sites).filter((s) => !rest.some((i) => i.sites.includes(s)));
    if (left.length) await ask('unpin', { sites: left }).catch(() => {});
    return r;
  },
  /** Remembers the key of every saved device at once. */
  async pin_all() {
    await refresh();
    const sites = [...new Set(vault.items.filter((i) => i.type === 'site').flatMap((i) => i.sites))].filter(hasOwnCert);
    const got = await Promise.all(sites.map((s) => rememberKey(s, vault.items.find((i) => i.sites.includes(s)))));
    return { added: got.filter((g) => g === 'new' || g === 'changed').length, missed: got.filter((g) => !g).length, of: sites.length };
  },
  restart_chrome: () => ask('chrome'),
  reveal: ({ itemId }) => ask('reveal', { itemId }),
  import: ({ items }) => bulk(() => ask('import', { items })),
  backup: ({ passphrase }) => ask('backup', { passphrase }),
  restore: ({ data, passphrase }) => bulk(() => ask('restore', { data, passphrase })),
  async prefs({ set }) { Object.assign(db.prefs, set); await save('prefs'); return { prefs: db.prefs }; },
  async rename({ site, name }) { db.siteInfo[site] = { ...db.siteInfo[site], name }; await save('siteInfo'); return {}; },
  async check({ sites }) {
    const out = {}, queue = [...sites];
    await Promise.all(Array.from({ length: 24 }, async () => { for (let s; (s = queue.shift());) out[s] = await reach(s); }));
    return { status: out };
  },
  async forget_log() { db.log = structuredClone(DEFAULTS.log); await save('log'); return {}; },
};
