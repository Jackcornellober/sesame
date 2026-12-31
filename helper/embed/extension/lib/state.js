// What the extension remembers besides passwords. Nothing here is secret.
import { ask } from './helper.js';
import { covers } from './sites.js';

export const DEFAULTS = {
  prefs: { paused: false, ask: true, returnTo: true, never: [], accent: 'cobalt', updates: true },
  update: { checked: 0, next: 0, latest: '', installed: '', error: '' },
  failed: {},   // itemId -> { origin: when } : passwords a site has refused
  siteInfo: {}, // origin -> { name, title, kind, path, seen }
  inside: {},   // host -> when a login of yours last worked there, until you sign out
  log: [],
  total: 0,
};
export const db = structuredClone(DEFAULTS);
export const vault = { items: [], error: '', code: '' };

export const ready = chrome.storage.local.get(DEFAULTS).then((got) => { Object.assign(db, got); db.prefs = { ...DEFAULTS.prefs, ...got.prefs }; }).then(forgive);
/** Up to 1.1.3, logging out soon after a sign-in could be taken for a refused password. Forgets those, once. */
async function forgive() {
  if ((await chrome.storage.local.get('forgiven')).forgiven) return;
  for (const [id, sites] of Object.entries(db.failed)) {
    for (const [origin, at] of Object.entries(sites)) if (db.log.some((l) => l.what === 'in' && l.item === id && l.site === origin && at - l.at >= 0 && at - l.at < 25000)) delete sites[origin];
  }
  await chrome.storage.local.set({ failed: db.failed, forgiven: true });
}
export const save = (...keys) => chrome.storage.local.set(Object.fromEntries(keys.map((k) => [k, db[k]])));

export async function refresh() {
  try { vault.items = (await ask('list')).items ?? []; vault.error = vault.code = ''; } catch (e) { vault.error = e.message; vault.code = e.code ?? 'helper_stopped'; }
  return vault.items;
}

export const itemsFor = (origin) => vault.items.filter((i) => i.type === 'site' && i.sites.some((s) => covers(s, origin)))
  .sort((a, b) => b.primary - a.primary || b.lastUsed - a.lastUsed);

export function note(what, item, origin) {
  db.log.unshift({ at: Date.now(), what, name: db.siteInfo[origin]?.name || item?.name || '', item: item?.id ?? '', site: origin });
  db.log.length = Math.min(db.log.length, 500);
  if (what === 'in') db.total++;
  save('log', 'total');
}

export function learn(origin, info) {
  const old = db.siteInfo[origin] ?? {};
  db.siteInfo[origin] = { ...old, ...info, name: old.name || info.name || '', seen: Date.now() };
  save('siteInfo');
}
export function setInside(origin) { db.inside[new URL(origin).hostname] = Date.now(); save('inside'); }
export const setFailed = (id, origin) => { (db.failed[id] ??= {})[origin] = Date.now(); save('failed'); };
export function clearFailed(id, origin) {
  if (!db.failed[id]) return;
  if (origin) delete db.failed[id][origin]; else delete db.failed[id];
  save('failed');
}
export const hasFailed = (id, origin) => !!db.failed[id]?.[origin];
