// Fetches new versions. The helper checks the signature and installs; this only downloads and picks the moment.
import { ask } from './helper.js';
import { db, note, save } from './state.js';

// The same files at two addresses. The raw file server has turned whole offices away for minutes at a time (503), and
// the API allows an office 60 requests an hour, so neither is enough alone.
const API = 'https://api.github.com/repos/Jackcornellober/sesame/contents/';
const RAW = 'https://raw.githubusercontent.com/Jackcornellober/sesame/updates/';
const EVERY = 3 * 3600000, SOON = 10 * 60000; // after a check that worked, and after one that didn't
const current = () => chrome.runtime.getManifest().version;

function newer(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** Large files have to go to the helper as base64. */
function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}

/** Fetches a file, trying both addresses in turn. */
async function get(name, ms) {
  const roads = [[`${API}${name}?ref=updates`, { accept: 'application/vnd.github.raw+json' }], [RAW + name, {}]];
  let error;
  for (const wait of [0, 1500, 5000]) {
    await new Promise((r) => setTimeout(r, wait));
    for (const [url, headers] of roads) {
      try {
        const r = await fetch(url, { headers, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(ms) });
        if (r.ok) return new Uint8Array(await r.arrayBuffer());
        error ??= `The update server answered ${r.status}.`;
      } catch { error ??= 'Couldn’t reach the update server.'; }
    }
  }
  throw new Error(error);
}

let running = null;
/** Looks for a newer version and puts it on disk. Returns what happened, in words the settings page can show. */
export function checkUpdate() {
  running ??= look().finally(() => { running = null; });
  return running;
}
async function look() {
  const u = db.update;
  u.checked = Date.now();
  try {
    const release = new TextDecoder().decode(await get('latest.json', 20000));
    const info = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(JSON.parse(release).payload), (c) => c.charCodeAt(0))));
    u.latest = info.version;
    u.error = '';
    if (newer(info.version, current()) && u.installed !== info.version) {
      const data = base64(await get(info.file, 120000));
      await ask('update', { release, data });
      u.installed = info.version;
      note('update', { name: `${info.version}${info.notes ? `: ${info.notes}` : ''}` }, '');
    }
    u.next = Date.now() + EVERY;
  } catch (e) { u.error = e.message; u.next = Date.now() + SOON; }
  await save('update');
  return u;
}

export const dueForCheck = () => db.prefs.updates && Date.now() > (db.update.next ?? 0);
