// Loads the version that is on disk. Used by the worker, and by a page that finds an older worker still running.
const AGAIN = 10 * 60000; // a copy that won't start is tried again after a while, never in a loop

/** Restarts Sesame into `version`. Returns false if that was tried a moment ago. */
export async function restart(version, anyway = false) {
  const { reloadedFor, reloadedAt = 0 } = await chrome.storage.local.get(['reloadedFor', 'reloadedAt']);
  if (!anyway && reloadedFor === version && Date.now() - reloadedAt < AGAIN) return false;
  // Reloading closes our own tabs, so they are opened again afterwards.
  const own = await chrome.tabs.query({ url: `${chrome.runtime.getURL('')}*` });
  await chrome.storage.local.set({ reloadedFor: version, reloadedAt: Date.now(), reopen: own.map((t) => ({ url: t.url, active: t.active })) });
  chrome.runtime.reload();
  return true;
}

/** The version of the files, which can be newer than the one running for a moment after an update. */
export const onDisk = async () => (await (await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })).json()).version;
