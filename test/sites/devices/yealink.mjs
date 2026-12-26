// Yealink phone web pages. style 'form' = V8x (encrypted form sign-in), style 'basic' = V7x (HTTP basic).
import { readFileSync } from 'node:fs';
import { generateKeyPairSync, privateDecrypt, constants, createDecipheriv } from 'node:crypto';
import { Device, cookies, esc, token } from './lib.mjs';

const CLIENT_JS = readFileSync(new URL('./yealink-crypto.js', import.meta.url));

const PAGES = {
  status: { title: 'Status' },
  'account-register': { title: 'Account', fields: { Label: 'Label', DisplayName: 'Display Name', UserName: 'User Name', AuthPassword: 'Password', SipServer: 'SIP Server' } },
  network: { title: 'Network', fields: { HostName: 'Host Name', PrimaryDNS: 'Primary DNS', SecondaryDNS: 'Secondary DNS' } },
  'settings-preference': { title: 'Preference', fields: { Backlight: 'Backlight Time', RingTone: 'Ring Type', ScreenSaver: 'Screensaver Wait Time' } },
  'settings-autop': { title: 'Auto Provision', fields: { ServerURL: 'Server URL' } },
  'settings-upgrade': { title: 'Upgrade' },
  'settings-config': { title: 'Configuration' },
  security: { title: 'Password' },
};
const MASK = '********';

export function yealink(name, style, opts = {}) {
  const dev = new Device(name, {
    username: 'admin', password: 'admin', lockAfter: 3, lockMs: 180_000,
    config: {
      Label: 'Reception', DisplayName: 'Reception', UserName: '1001', AuthPassword: 'sip-secret-1001', SipServer: 'pbx.example.test',
      HostName: 'T46', PrimaryDNS: '10.0.0.2', SecondaryDNS: '10.0.0.3', Backlight: '60', RingTone: 'Ring1.wav', ScreenSaver: '600',
      ServerURL: 'https://prov.example.test/',
    },
  }, opts);
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 1024 });
  const jwk = publicKey.export({ format: 'jwk' });
  const N = Buffer.from(jwk.n, 'base64url').toString('hex'), E = Buffer.from(jwk.e, 'base64url').toString('hex');
  const basic = style === 'basic';
  const base = basic ? '/servlet?' : '/servlet?m=mod_data&';
  const link = (p, q = 'load') => `${base}p=${p}&q=${q}`;
  const loginUrl = '/servlet?m=mod_listener&p=login&q=loginForm&jumpto=status';
  const model = basic ? ['T28P', '2.72.0.25'] : ['T46S', '66.86.0.15'];

  const shell = (title, body, csrf = '') => `<!DOCTYPE html><html><head><title>Yealink ${model[0]} Phone</title></head><body>
<div id="head">Yealink ${model[0]} ${basic ? '' : `<a id="idLogout" href="/servlet?m=mod_listener&amp;p=login&amp;q=logout">Logout</a>`}</div>
<ul id="menu">${Object.entries(PAGES).map(([p, d]) => `<li><a href="${esc(link(p))}">${d.title}</a></li>`).join('')}</ul>
<h1>${title}</h1>${body.replaceAll('%TOKEN%', `<input type="hidden" name="token" value="${csrf}">`)}</body></html>`;

  const form = (p, q, inner, button) => `<form method="post" action="${esc(link(p, q))}">%TOKEN%${inner}<input type="submit" value="${button}"></form>`;
  const input = (n, label, value = '', type = 'text') => `<p><label for="${n}">${label}</label> <input id="${n}" name="${n}" type="${type}" value="${esc(value)}"></p>`;

  function page(p) {
    if (p === 'status') {
      return `<table><tr><td>Model</td><td>SIP-${model[0]}</td></tr><tr><td>Firmware Version</td><td>${model[1]}</td></tr><tr><td>MAC Address</td><td>00:15:65:AA:BB:CC</td></tr></table>`;
    }
    if (p === 'settings-upgrade') {
      return form(p, 'reboot', '', 'Reboot') + form(p, 'reset', '', 'Reset to Factory') + form(p, 'upgrade', '<input type="file" name="firmware">', 'Upgrade');
    }
    if (p === 'settings-config') return form(p, 'import', '<input type="file" name="config">', 'Import');
    if (p === 'security') {
      return form(p, 'write', input('oldpwd', 'Old Password', '', 'password') + input('newpwd', 'New Password', '', 'password') + input('confirmpwd', 'Confirm Password', '', 'password'), 'Confirm');
    }
    const fields = Object.entries(PAGES[p].fields).map(([k, label]) => (/password/i.test(k)
      ? input(k, label, MASK, 'password') : input(k, label, dev.config[k]))).join('');
    return form(p, 'write', fields, 'Confirm') + (p === 'settings-autop' ? form(p, 'autop', '', 'Auto Provision Now') : '');
  }

  function decrypt(f) {
    const unwrap = (h) => {
      const b = privateDecrypt({ key: privateKey, padding: constants.RSA_NO_PADDING }, Buffer.from(h, 'hex'));
      return Buffer.from(b.subarray(b.indexOf(0, 2) + 1).toString(), 'hex');
    };
    const d = createDecipheriv('aes-128-cbc', unwrap(f.get('rsakey')), unwrap(f.get('rsaiv')));
    const [, session, ...rest] = Buffer.concat([d.update(f.get('pwd'), 'hex'), d.final()]).toString('utf8').split(';');
    return { session, password: rest.join(';') };
  }

  // Action URI: plain GETs that act on the phone.
  function actionUri(req, q, send) {
    if (q.get('phonecfg')) dev.change(req, `action_uri:phonecfg=${q.get('phonecfg').split('[')[0]}`);
    else if (q.has('number')) dev.change(req, 'action_uri:dial');
    else if (q.get('key') === 'Reboot') dev.reboot(req);
    else if (q.get('key') === 'Reset') dev.factoryReset(req);
    else dev.change(req, `action_uri:${q.get('key')}`);
    send(200, '');
  }

  function write({ req, form: f, send, session, back }, p, q) {
    if (f.get('token') !== session.csrf) return send(403, 'token error');
    if (q === 'reboot') { dev.reboot(req); return send(200, shell('Reboot', '<p>The phone is rebooting.</p>')); }
    if (q === 'reset') { dev.factoryReset(req); return send(200, shell('Reset', '<p>Resetting to factory settings.</p>')); }
    if (['upgrade', 'import', 'autop'].includes(q)) { dev.change(req, q); return back(); }
    if (p === 'security') {
      if (f.get('oldpwd') !== dev.password) return send(200, shell('Password', '<p>The old password is incorrect!</p>'));
      if (!f.get('newpwd') || f.get('newpwd') !== f.get('confirmpwd')) return send(200, shell('Password', '<p>The passwords do not match!</p>'));
      dev.password = f.get('newpwd');
      dev.change(req, 'admin_password');
      return back();
    }
    const values = {};
    for (const k of Object.keys(PAGES[p].fields || {})) {
      if (f.has(k) && f.get(k) !== MASK && f.get(k) !== dev.config[k]) { dev.config[k] = f.get(k); values[k] = f.get(k); }
    }
    dev.change(req, p, values);
    return back();
  }

  const handler = dev.listener((ctx) => {
    const { req, form: f, url, entry, send } = ctx;
    const q = url.searchParams, p = q.get('p'), act = q.get('q');
    const redirect = (to, headers = {}) => send(302, '', { location: to, ...headers });
    if (url.pathname === '/favicon.ico') return send(404, '');
    if (url.pathname === '/js/login.js') return send(200, CLIENT_JS, { 'content-type': 'text/javascript' });

    let session = null;
    const [scheme, b64] = (req.headers.authorization || '').split(' ');
    if (scheme === 'Basic') {
      const cred = Buffer.from(b64 || '', 'base64').toString(), i = cred.indexOf(':');
      const r = dev.attempt(cred.slice(0, i), cred.slice(i + 1));
      if (r === 'locked') return send(403, 'The account is locked. Please try again after 3 minutes.');
      if (r === 'ok') {
        if (!dev.sessions.has('basic')) dev.sessions.set('basic', { csrf: token(), user: true });
        session = dev.sessions.get('basic');
      }
    }
    if (basic && !session) return send(401, 'Unauthorized', { 'www-authenticate': 'Basic realm="Yealink SIP Phone"' });
    session ??= dev.sessions.get(cookies(req).JSESSIONID) ?? null;
    entry.signed_in = Boolean(session?.user);

    if (!basic && q.get('m') === 'mod_listener') {
      if (act === 'loginForm') {
        const id = token();
        dev.sessions.set(id, { csrf: token(), user: false });
        return send(200, `<!DOCTYPE html><html><head><title>Yealink ${model[0]} Phone</title><script src="/js/login.js"></script></head><body>
<form id="loginForm" onsubmit="login();return false"><p>Login</p>
<label for="idUsername">Username</label><input type="text" id="idUsername" name="username">
<label for="idPassword">Password</label><input type="password" id="idPassword" name="pwd" autocomplete="off">
<input type="button" id="idConfirm" value="Login" onclick="login()"><p id="idErrorMsg"></p></form>
<script>
var g_rsa_n="${N}",g_rsa_e="${E}",g_session="${id}";
async function login(){
  var f=yealinkEncrypt(g_rsa_n,g_rsa_e,g_session,document.getElementById('idPassword').value);
  f.username=document.getElementById('idUsername').value;f.jumpto='status';
  var r=await fetch('/servlet?m=mod_listener&p=login&q=login&Rajax='+Math.random(),{method:'POST',body:new URLSearchParams(f)});
  var j=await r.json();
  if(j.authstatus==='done'){location.href='${link('status')}';return;}
  document.getElementById('idErrorMsg').textContent=j.authstatus==='locked'?'The account is locked. Please try again after 3 minutes.':'Incorrect username or password!';
}
</script></body></html>`, { 'set-cookie': `JSESSIONID=${id}; Path=/; HttpOnly` });
      }
      if (act === 'login' && req.method === 'POST') {
        let got = {};
        try { got = decrypt(f); } catch { /* counts as a bad password */ }
        const fresh = got.session && got.session === cookies(req).JSESSIONID && session;
        const r = dev.attempt(f.get('username'), fresh ? got.password : null);
        const json = { 'content-type': 'application/json' };
        if (r !== 'ok') return send(200, JSON.stringify({ authstatus: r === 'locked' ? 'locked' : 'none' }), json);
        const id = token();
        dev.sessions.delete(got.session);
        dev.sessions.set(id, { csrf: token(), user: true });
        return send(200, '{"authstatus":"done"}', { ...json, 'set-cookie': `JSESSIONID=${id}; Path=/; HttpOnly` });
      }
      if (act === 'logout') {
        dev.sessions.delete(cookies(req).JSESSIONID);
        return redirect(loginUrl);
      }
    }
    if (!entry.signed_in) return redirect(loginUrl);
    if (q.has('key') || q.has('phonecfg') || q.has('number')) return actionUri(req, q, send);
    if (url.pathname === '/') return redirect(link('status'));
    if (url.pathname !== '/servlet' || !PAGES[p]) return send(404, 'Not found');
    if (req.method === 'POST') return write({ ...ctx, session, back: () => redirect(link(p)) }, p, act);
    return send(200, shell(PAGES[p].title, page(p), session.csrf));
  });
  return { dev, handler };
}
