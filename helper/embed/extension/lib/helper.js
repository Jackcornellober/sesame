// The line to the Windows helper, which keeps the passwords.
let port = null, next = 1, lastError = '';
const waiting = new Map();

function open() {
  if (port) return port;
  port = chrome.runtime.connectNative('com.sesame.helper');
  port.onMessage.addListener((m) => {
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.ok) w.resolve(m); else w.reject(Object.assign(new Error(m.message || 'Something went wrong.'), { code: m.error }));
  });
  port.onDisconnect.addListener(() => {
    lastError = chrome.runtime.lastError?.message ?? '';
    port = null;
    const missing = /not found|forbidden/i.test(lastError);
    for (const w of waiting.values()) w.reject(Object.assign(new Error(missing ? 'The Windows helper is not installed. Run Sesame Setup.' : 'The Windows helper stopped. Try again.'), { code: missing ? 'no_helper' : 'helper_stopped' }));
    waiting.clear();
  });
  return port;
}

/** A helper that has hung is dropped, so the next request starts a new one instead of waiting forever. */
function hung(id) {
  if (!waiting.has(id)) return;
  port?.disconnect();
  port = null;
  for (const w of waiting.values()) w.reject(Object.assign(new Error('The Windows helper didn’t answer. Try again.'), { code: 'helper_stopped' }));
  waiting.clear();
}

export function ask(op, args = {}) {
  return new Promise((resolve, reject) => {
    const id = next++, timer = setTimeout(hung, op === 'update' ? 180000 : 30000, id);
    const end = (f) => (x) => { clearTimeout(timer); f(x); };
    waiting.set(id, { resolve: end(resolve), reject: end(reject) });
    try { open().postMessage({ ...args, id, op }); } catch (e) { waiting.delete(id); clearTimeout(timer); reject(e); }
  });
}
