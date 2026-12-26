// Fetches new versions. The helper checks the signature and installs; this only downloads and picks the moment.
import { ask } from './helper.js';
import { db, note, save } from './state.js';

const SOURCE = 'https://raw.githubusercontent.com/Jackcornellober/sesame/updates/';
const EVERY = 3 * 3600000;
const current = () => chrome.runtime.getManifest().version;

function newer(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** Large files have to go to the helper as base64. */
function base64(buffer) {
  const bytes = new Uint8Array(buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}

async function get(name, ms) {
  let r;
  try { r = await fetch(SOURCE + name, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(ms) }); } catch { throw new Error('Couldn’t reach the update server.'); }
  if (!r.ok) throw new Error(`The update server answered ${r.status}.`);
  return r;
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
    const release = await (await get('latest.json', 20000)).text();
    const info = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(JSON.parse(release).payload), (c) => c.charCodeAt(0))));
    u.latest = info.version;
    u.error = '';
    if (newer(info.version, current()) && u.installed !== info.version) {
      const data = base64(await (await get(info.file, 180000)).arrayBuffer());
      await ask('update', { release, data });
      u.installed = info.version;
      note('update', { name: `${info.version}${info.notes ? `: ${info.notes}` : ''}` }, '');
    }
  } catch (e) { u.error = e.message; }
  await save('update');
  return u;
}

export const dueForCheck = () => db.prefs.updates && Date.now() - db.update.checked > EVERY;
