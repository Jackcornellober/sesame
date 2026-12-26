// Brother Web Based Management: password-only login box on every page, AuthCookie, one-use CSRFToken, B### field names
// that differ per firmware.
import { Device, cookies, esc, token } from './lib.mjs';

const PROFILE = { name: 'Profile Name', path: 'Network Folder Path', filename: 'File Name', quality: 'Quality', filetype: 'File Type', auth: 'Auth. Method', username: 'Username', password: 'Password' };
const MENU = [
  ['/general/status.html', 'Status'], ['/general/contact.html', 'Contact & Location'], ['/address/address.html', 'Address Book'],
  ['/scan/ftp_network.html', 'Scan to FTP/SFTP/Network'], ['/scan/profile.html', 'Scan to FTP/SFTP/Network Profile'],
  ['/admin/password.html', 'Login Password'], ['/admin/reset.html', 'Reset Menu'], ['/net/net/certificate/http.html', 'HTTP Server Settings'],
];

export function brother(name, opts = {}) {
  const empty = { type: 'network', name: '', path: '', filename: 'BRW', quality: 'Color 200 dpi', filetype: 'PDF', auth: 'NTLMv2', username: '', password: '' };
  const dev = new Device(name, {
    username: null, password: 'initpass', lockAfter: 5, lockMs: 300_000,
    config: {
      contact: 'IT', location: 'Office',
      profiles: { 1: { ...empty, name: 'Scans', path: '\\\\fs01\\scans', username: 'CORP\\svc-scan', password: 'old-smb-password' }, 2: { ...empty } },
    },
  }, opts);
  // Field names change between firmwares, so they start at a random number here.
  const first = 0x700 + Math.floor(Math.random() * 0x800);
  const ids = {};
  const b = (key) => (ids[key] ??= 'B' + (first + Object.keys(ids).length).toString(16));
  const row = (key, label, value = '', type = 'text') => `<dl><dt><label for="${b(key)}">${esc(label)}</label></dt><dd><input type="${type}" id="${b(key)}" name="${b(key)}" value="${esc(value)}"></dd></dl>`;

  function shell(path, session, body, note = '') {
    const login = session
      ? '<a id="logout" href="/logout.html">Logout</a>'
      : `<form method="post" action="${esc(path)}"><label for="LogBox">Login</label><input type="password" id="LogBox" name="${b('login')}"><input type="hidden" name="loginurl" value="${esc(path)}"><input type="submit" id="login" value="Login"></form>`;
    return `<!DOCTYPE html><html><head><title>Brother ADS-4900W</title></head><body><div id="login_area">${login}<p class="note">${esc(note)}</p></div>
<ul id="menu">${MENU.map(([p, t]) => `<li><a href="${p}">${esc(t)}</a></li>`).join('')}</ul><div id="main">${body}</div><div>Copyright(C) Brother Industries, Ltd.</div></body></html>`;
  }

  function form(session, path, pageid, inner, button = 'Submit') {
    const t = token();
    session.csrf.add(t);
    return `<form method="post" action="${esc(path)}"><input type="hidden" name="pageid" value="${pageid}"><input type="hidden" id="CSRFToken" name="CSRFToken" value="${t}">${inner}<input type="submit" value="${button}"></form>`;
  }

  function page(path, url, session) {
    const s = session, c = dev.config;
    if (path === '/general/status.html') return '<h1>Status</h1><dl><dt>Device Status</dt><dd>Ready</dd><dt>Model Name</dt><dd>Brother ADS-4900W</dd></dl>';
    if (!MENU.some(([p]) => p === path)) return null;
    if (!s) return '<p>Please log in to see this page.</p>';
    switch (path) {
      case '/general/contact.html':
        return '<h1>Contact &amp; Location</h1>' + form(s, path, 10, row('contact', 'Contact', c.contact) + row('location', 'Location', c.location));
      case '/address/address.html': return '<h1>Address Book</h1><p>No entries.</p>';
      case '/scan/ftp_network.html':
        return '<h1>Scan to FTP/SFTP/Network</h1>' + form(s, path, 40, Object.entries(c.profiles).map(([i, p]) => `<p>Profile ${i} ${['ftp', 'network'].map((t) => `<label><input type="radio" name="${b('type' + i)}" value="${t}" ${p.type === t ? 'checked' : ''}>${t}</label>`).join(' ')}</p>`).join(''));
      case '/scan/profile.html': {
        const i = url.searchParams.get('idx'), p = c.profiles[i];
        if (!p) return '<h1>Profile</h1><ul>' + Object.entries(c.profiles).map(([n, x]) => `<li><a href="/scan/profile.html?idx=${n}">${n}: ${esc(x.name || '(empty)')}</a></li>`).join('') + '</ul>';
        return `<h1>Profile ${i} (Network)</h1>` + form(s, `${path}?idx=${i}`, 41,
          Object.entries(PROFILE).map(([k, label]) => (k === 'auth'
            ? `<dl><dt><label for="${b(k)}">${label}</label></dt><dd><select id="${b(k)}" name="${b(k)}"><option selected>NTLMv2</option></select></dd></dl>`
            : row(k, label, k === 'password' ? '' : p[k], k === 'password' ? 'password' : 'text'))).join('') + row('password2', 'Retype password', '', 'password'));
      }
      case '/admin/password.html':
        return '<h1>Login Password</h1>' + form(s, path, 1, row('newpw', 'Enter New Password', '', 'password') + '<dl><dt><label for="temp_retypePass">Confirm New Password</label></dt><dd><input type="password" id="temp_retypePass" name="temp_retypePass"></dd></dl>');
      case '/admin/reset.html':
        return '<h1>Reset Menu</h1>' + ['Reboot', 'Factory Reset'].map((t) => form(s, path, 90, `<input type="hidden" name="what" value="${t}">`, t)).join('');
      case '/net/net/certificate/http.html':
        return '<h1>HTTP Server Settings</h1>' + form(s, path, 326, `<select id="${b('cert')}" name="${b('cert')}"><option value="0">Preset</option></select>`);
    }
    return null;
  }

  function write(req, path, url, f) {
    const c = dev.config, get = (k) => f.get(b(k));
    switch (path) {
      case '/general/contact.html':
        c.contact = get('contact') ?? c.contact; c.location = get('location') ?? c.location;
        dev.change(req, 'contact', { contact: c.contact, location: c.location });
        return 'Submit OK';
      case '/scan/ftp_network.html':
        for (const [i, p] of Object.entries(c.profiles)) p.type = get('type' + i) ?? p.type;
        dev.change(req, 'profile_types');
        return 'Submit OK';
      case '/scan/profile.html': {
        const i = url.searchParams.get('idx'), p = c.profiles[i];
        if (!p) return 'Error: no such profile';
        if (!get('name') || get('name').length > 14) return 'Error: Profile Name must be 1 to 14 characters';
        if ((get('password') || '') !== (get('password2') || '')) return 'Error: the retyped text does not match';
        const values = {};
        for (const k of Object.keys(PROFILE)) {
          if (!f.has(b(k)) || (k === 'password' && !get(k)) || get(k) === p[k]) continue; // an empty password box keeps the old one
          values[k] = p[k] = get(k);
        }
        dev.change(req, `profile_${i}`, values);
        return 'Submit OK';
      }
      case '/admin/password.html':
        if (!get('newpw') || get('newpw') !== f.get('temp_retypePass')) return 'Error: the retyped text does not match';
        dev.password = get('newpw');
        dev.change(req, 'admin_password');
        return 'Submit OK';
      case '/admin/reset.html':
        if (f.get('what') === 'Reboot') dev.reboot(req); else dev.factoryReset(req);
        return 'The machine restarts now';
      case '/net/net/certificate/http.html':
        dev.reboot(req);
        return 'The machine restarts now';
    }
    return null;
  }

  const handler = dev.listener(({ req, form: f, url, entry, send }) => {
    const path = url.pathname;
    if (path === '/') return send(301, '', { location: '/general/status.html' });
    const session = dev.sessions.get(cookies(req).AuthCookie);
    entry.signed_in = Boolean(session);
    if (path === '/logout.html') {
      dev.sessions.delete(cookies(req).AuthCookie);
      return send(301, '', { location: '/general/status.html', 'set-cookie': 'AuthCookie=; Path=/; Max-Age=0' });
    }
    if (req.method === 'POST' && f.has('loginurl')) {
      const r = dev.attempt(null, f.get(b('login')) ?? '');
      if (r === 'ok') {
        const id = token();
        dev.sessions.set(id, { csrf: new Set() });
        const to = /^\/(?!\/)/.test(f.get('loginurl')) ? f.get('loginurl') : '/general/status.html';
        return send(301, '', { location: to, 'set-cookie': `AuthCookie=${id}; Path=/; HttpOnly` });
      }
      return send(200, shell(path, null, page(path, url, null) ?? '', r === 'locked' ? 'Login is locked. Please try again later.' : 'Incorrect password.'));
    }
    let note = '';
    if (req.method === 'POST') {
      if (!session) return send(200, shell(path, null, page(path, url, null) ?? ''));
      if (!session.csrf.delete(f.get('CSRFToken'))) return send(403, shell(path, session, '<p>Invalid request (CSRFToken).</p>'));
      note = write(req, path, url, f) ?? '';
    }
    const body = page(path, url, session);
    return body === null ? send(404, 'Not found') : send(200, shell(path, session, body, note));
  });
  return { dev, handler };
}
