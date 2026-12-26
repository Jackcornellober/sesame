// Fake websites for testing Sesame's autofill and save prompt.
//   const { url, state, stop } = await start();
// url[name] is the origin. state[name] is live: { logins, bad, posts, attempts, ...extras }
//   logins    finished sign-ins (count)          bad  wrong passwords or codes (count)
//   attempts  every try: { username, password, ok } or, for a one-time code, { username, code, ok }
//   posts     every POST: { path, fields }
// Browsers share cookies between ports of one host, so each site has its own cookie name.
import { createHash, createHmac } from 'node:crypto';
import { close, cookies, esc, listen, readBody, token } from './devices/lib.mjs';

export const USER = 'jack';
export const PASSWORD = 'correct horse 1';
export const ADMIN_PASSWORD = 'other pass 2';
export const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

export function totp(secret = TOTP_SECRET, at = Date.now()) {
  const bits = [...secret].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)))).update(msg).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
}
const codeOk = (code) => [-1, 0, 1].some((n) => totp(TOTP_SECRET, Date.now() + n * 30_000) === code);
const md5 = (s) => createHash('md5').update(s).digest('hex');
const js = (v) => JSON.stringify(v).replaceAll('<', '\\u003c');

const page = (title, body) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title></head><body>${body}</body></html>`;
const error = (e) => (e ? `<p id="error" role="alert">${esc(e)}</p>` : '');
const field = (name, label, type = 'text', value = '', more = '') => `<p><label for="${name}">${label}</label> <input id="${name}" name="${name}" type="${type}" value="${esc(value)}" ${more}></p>`;
const form = (action, inner, button) => `<form method="post" action="${esc(action)}">${inner}<button type="submit">${button}</button></form>`;
const welcome = (user) => `<h1 id="welcome">Signed in as ${esc(user)}</h1><a id="logout" href="/logout">Log out</a>`;
const loginForm = (e, f, action = '/login') => error(e) + form(action, field('username', 'Username', 'text', f.username) + field('password', 'Password', 'password'), 'Sign in');
const WRONG = 'Wrong username or password.';

// Every site signs in like `plain` except for what it overrides:
//   login(err, fields)  body of the login page
//   home(user)          extra HTML on /home
//   any(ctx)            runs first; return true when it answered
//   member(ctx)         runs for signed-in requests that no common route took; return true when it answered
//   passed(ctx, user)   after the right password; default: start the session and go to /home
const sites = {
  plain: () => ({ home: () => '<p><a href="/report?id=7">Report 7</a></p>' }),

  spa: ({ sessions }) => ({
    any(c) {
      const bearer = (c.req.headers.authorization || '').replace(/^Bearer /, '');
      if (c.path === '/api/login' && c.post) {
        if (!c.attempt(c.f.username, c.f.password)) return c.json(401, { error: WRONG });
        c.state.logins++;
        const t = token();
        sessions.set(t, c.f.username);
        return c.json(200, { token: t, user: c.f.username });
      }
      if (c.path === '/api/me') return sessions.has(bearer) ? c.json(200, { user: sessions.get(bearer) }) : c.json(401, { error: 'signed out' });
      if (c.path === '/api/logout' && c.post) { sessions.delete(bearer); return c.json(200, {}); }
      return c.path.startsWith('/api/') || c.post ? c.send(404, 'Not found') : c.html('spa', `<div id="root">Loading...</div><script>${SPA_JS}</script>`);
    },
  }),

  steps: ({ pending }) => ({
    login: (e, f) => error(e) + form('/login', field('username', 'Email or username', 'text', f.username), 'Next'),
    any(c) {
      const show = (user, e) => c.html('Enter password', `<div id="identifier">${esc(user)}</div>${error(e)}${form('/password', field('password', 'Enter your password', 'password'), 'Sign in')}`);
      if (c.path === '/login' && c.post) {
        if (!c.users[c.f.username]) return c.loginPage("We couldn't find that account.");
        return c.redirect('/password', c.setCookie(pending, c.f.username));
      }
      if (c.path !== '/password') return false;
      const user = pending.get(c.sid);
      if (!user) return c.redirect('/login');
      if (!c.post) return show(user);
      return c.attempt(user, c.f.password) ? c.signIn(user) : show(user, 'Wrong password.');
    },
  }),

  'steps-spa': ({ pending }) => ({
    any(c) {
      if (c.path === '/api/identifier' && c.post) {
        if (!c.users[c.f.username]) return c.json(404, { error: "We couldn't find that account." });
        return c.json(200, {}, c.setCookie(pending, c.f.username));
      }
      if (c.path === '/api/password' && c.post) {
        const user = pending.get(c.sid);
        if (!user || !c.attempt(user, c.f.password)) return c.json(401, { error: 'Wrong password.' });
        return c.json(200, { user }, c.newSession(user));
      }
      if (c.path === '/logout') return false;
      return c.path.startsWith('/api/') || c.post ? c.send(404, 'Not found') : c.html('steps-spa', `<div id="root"></div><script>const signedIn=${js(c.me ?? null)};${STEPS_JS}</script>`);
    },
  }),

  totp: ({ pending }) => codeSite(pending, field('code', '6-digit code', 'text', '', 'inputmode="numeric" maxlength="6" autocomplete="one-time-code"')),
  totp6: ({ pending }) => codeSite(pending, `<div id="boxes">${[1, 2, 3, 4, 5, 6].map((i) => `<input id="d${i}" name="d${i}" type="text" inputmode="numeric" maxlength="1" size="1" aria-label="Digit ${i}">`).join('')}</div>
<script>
const boxes=[...document.querySelectorAll('#boxes input')];
boxes.forEach((b,i)=>{
  b.addEventListener('input',()=>{b.value=b.value.replace(/\\D/g,'');if(b.value&&boxes[i+1])boxes[i+1].focus()});
  b.addEventListener('keydown',(e)=>{if(e.key==='Backspace'&&!b.value&&i)boxes[i-1].focus()});
});
boxes[0].focus();
</script>`),

  basic: () => ({
    any(c) {
      const [scheme, b64 = ''] = (c.req.headers.authorization || '').split(' ');
      const cred = Buffer.from(b64, 'base64').toString(), i = cred.indexOf(':');
      const user = cred.slice(0, i);
      if (c.path === '/logout' || scheme !== 'Basic' || !c.attempt(user, cred.slice(i + 1))) {
        return c.send(401, page('401', '<h1>401 Unauthorized</h1>'), { 'www-authenticate': 'Basic realm="basic", charset="UTF-8"' });
      }
      c.state.logins++;
      return c.html('basic', welcome(user));
    },
  }),

  digest: ({ nonces }) => ({
    any(c) {
      const deny = (stale = false) => {
        const nonce = token();
        nonces.set(nonce, new Set());
        return c.send(401, page('401', '<h1>401 Unauthorized</h1>'), { 'www-authenticate': `Digest realm="digest", qop="auth", algorithm=MD5, nonce="${nonce}", opaque="${md5('opaque')}"${stale ? ', stale=true' : ''}` });
      };
      const header = c.req.headers.authorization || '';
      if (c.path === '/logout' || !/^Digest /i.test(header)) return deny();
      const d = {};
      for (const [, k, quoted, bare] of header.slice(7).matchAll(/(\w+)=(?:"((?:\\.|[^"\\])*)"|([^\s,]+))/g)) d[k] = quoted?.replace(/\\(.)/g, '$1') ?? bare;
      const password = Object.hasOwn(c.users, d.username) ? c.users[d.username] : null;
      const want = md5([md5(`${d.username}:digest:${password}`), d.nonce, d.nc, d.cnonce, 'auth', md5(`${c.req.method}:${d.uri}`)].join(':'));
      const right = password !== null && d.realm === 'digest' && d.qop === 'auth' && d.uri === c.req.url && d.response === want;
      const seen = nonces.get(d.nonce);
      if (right && (!seen || seen.has(d.nc))) return deny(true); // old nonce or a replay: the browser retries by itself
      seen?.add(d.nc);
      // Digest never sends the password, so a wrong one is recorded as null.
      c.record({ username: d.username, password: right ? password : null, ok: right });
      if (!right) { c.state.bad++; return deny(); }
      c.state.logins++;
      return c.html('digest', welcome(d.username));
    },
  }),

  frames: () => ({
    any(c) {
      if (c.path === '/') return c.send(200, '<!DOCTYPE html><html><head><title>frames</title></head><frameset cols="160,*"><frame name="menu" src="/menu"><frame name="main" src="/login"></frameset></html>');
      return c.path === '/menu' && c.html('menu', '<ul><li><a href="/home" target="main">Home</a></li></ul>');
    },
  }),

  shadow: () => ({
    login: (e, f) => `<login-box></login-box><script>
customElements.define('login-box',class extends HTMLElement{connectedCallback(){this.attachShadow({mode:'open'}).innerHTML=${js(loginForm(e, f))}}});
</script>`,
  }),

  jslink: () => ({
    login: (e) => `${error(e)}<form name="f" method="post" action="/login"><label for="pwd">Password</label> <input type="password" id="pwd" name="pwd"></form>
<a id="go" href="javascript:doLogin()">Login</a><script>function doLogin(){document.f.submit()}</script>`,
    any: (c) => c.path === '/login' && c.post && (c.attempt(null, c.f.pwd, USER) ? c.signIn(USER) : c.loginPage('Wrong password.')),
  }),

  crosspost: ({ tickets, url }) => ({
    login: (e, f) => loginForm(e, f, `${url['crosspost-auth']}/session`),
    any(c) {
      if (c.path === '/login' && c.query.has('error')) return c.loginPage(WRONG);
      if (c.path === '/login' && c.post) return c.send(405, 'Method not allowed');
      if (c.path !== '/callback') return false;
      const user = tickets.get(c.query.get('ticket'));
      tickets.delete(c.query.get('ticket'));
      return user ? c.signIn(user) : c.redirect('/login');
    },
  }),
  // The other origin of crosspost. It shares crosspost's state object.
  'crosspost-auth': ({ tickets, sessions, url }) => ({
    any(c) {
      if (c.path !== '/session' || !c.post) return c.send(404, 'Not found');
      if (!c.attempt(c.f.username, c.f.password)) return c.redirect(`${url.crosspost}/login?error=1`);
      const ticket = token();
      tickets.set(ticket, c.f.username);
      return c.redirect(`${url.crosspost}/callback?ticket=${ticket}`, c.setCookie(sessions, c.f.username));
    },
  }),

  divbutton: () => ({
    login: () => `<p id="error" role="alert"></p>${field('username', 'Username')}${field('password', 'Password', 'password')}<div class="btn" onclick="go()">Sign in</div><script>
async function go(){
  const v=(id)=>document.getElementById(id).value;
  const r=await fetch('/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:v('username'),password:v('password')})});
  if(r.ok)location.href='/home';else document.getElementById('error').textContent=(await r.json()).error;
}</script>`,
    any(c) {
      if (c.path !== '/api/login' || !c.post) return false;
      return c.attempt(c.f.username, c.f.password) ? c.json(200, {}, c.newSession(c.f.username)) : c.json(401, { error: WRONG });
    },
  }),

  settings: ({ state }) => {
    state.smb = { username: 'CORP\\svc-scan', password: 'old-smb-password' };
    const show = (note = '', e = '') => `<h1>Scan to network folder</h1>${note}${error(e)}${form('/settings', field('smbuser', 'Username', 'text', state.smb.username) + field('smbpass', 'Password', 'password') + field('smbpass2', 'Retype password', 'password'), 'Save')}`;
    return {
      home: () => '<p><a href="/settings">Settings</a></p>',
      member(c) {
        if (c.path !== '/settings') return false;
        if (!c.post) return c.html('Settings', show(c.query.has('saved') ? '<p id="saved">Settings saved.</p>' : ''));
        if (c.f.smbpass !== c.f.smbpass2) return c.html('Settings', show('', 'The passwords do not match.'));
        state.smb = { username: c.f.smbuser, password: c.f.smbpass || state.smb.password };
        return c.redirect('/settings?saved=1');
      },
    };
  },

  signup: () => ({
    login: (e, f) => loginForm(e, f) + '<p><a href="/signup">Create an account</a></p>',
    any(c) {
      if (c.path === '/' && !c.me) return c.redirect('/signup');
      if (c.path !== '/signup') return false;
      const { name, email, password, confirm } = c.f;
      const show = (e) => c.html('Create account', `<h1>Create account</h1>${error(e)}${form('/signup', field('name', 'Full name', 'text', name) + field('email', 'Email', 'email', email) + field('password', 'Password', 'password') + field('confirm', 'Confirm password', 'password'), 'Create account')}`);
      if (!c.post) return show();
      if (!name || !email || !password) return show('Fill in every field.');
      if (password !== confirm) return show('The passwords do not match.');
      if (Object.hasOwn(c.users, email)) return show('That email is already registered.');
      c.users[email] = password;
      return c.redirect('/home', c.setCookie(c.sessions, email)); // not a sign-in, so logins stays as it was
    },
  }),

  change: ({ state, users }) => {
    state.password = users[USER];
    return {
      home: () => '<p><a href="/change">Change password</a></p>',
      member(c) {
        if (c.path !== '/change') return false;
        const show = (e, note = '') => c.html('Change password', `<h1>Change password</h1>${note}${error(e)}${form('/change', field('old', 'Current password', 'password') + field('new', 'New password', 'password') + field('confirm', 'Confirm new password', 'password'), 'Change password')}`);
        if (!c.post) return show('', c.query.has('done') ? '<p id="changed">Password changed.</p>' : '');
        if (c.f.old !== users[c.me]) return show('The current password is wrong.');
        if (!c.f.new || c.f.new !== c.f.confirm) return show('The new passwords do not match.');
        state.password = users[c.me] = c.f.new;
        return c.redirect('/change?done=1');
      },
    };
  },

  lockout: ({ state }) => {
    Object.assign(state, { locked: false, refused: 0 });
    let row = 0;
    return {
      any(c) {
        if (c.path !== '/login' || !c.post) return false;
        const LOCKED = 'This account is locked. Contact your administrator.';
        if (state.locked) {
          state.refused++;
          c.record({ username: c.f.username, password: c.f.password, ok: false });
          return c.loginPage(LOCKED);
        }
        if (c.attempt(c.f.username, c.f.password)) { row = 0; return c.signIn(c.f.username); }
        state.locked = ++row >= 3;
        return c.loginPage(state.locked ? LOCKED : WRONG);
      },
    };
  },

  expiring: ({ sessions, state }) => {
    state.note = 'first note';
    return {
      home: () => '<p><a href="/edit">Edit note</a></p>',
      any(c) {
        if (c.path === '/__expire' && c.post) { sessions.clear(); return c.send(204, ''); }
        if (c.path !== '/api/note' || !c.post) return false;
        if (!c.me) return c.json(401, { error: 'signed out' });
        state.note = c.f.note;
        return c.json(200, {});
      },
      member: (c) => c.path === '/edit' && c.html('Edit note', `<h1>Edit note</h1>${field('note', 'Note', 'text', state.note)}<button id="save" onclick="save()">Save</button><p id="status"></p><script>
async function save(){
  const r=await fetch('/api/note',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({note:document.getElementById('note').value})});
  if(r.status===401){location='/login';return}
  document.getElementById('status').textContent='Saved';
}</script>`),
    };
  },

  'framed-evil': ({ url }) => ({
    any: (c) => c.html('You won', `<h1>You won a prize!</h1><iframe id="victim" src="${url.plain}/login" width="500" height="300"></iframe>`),
  }),

  tenant: ({ users }) => { users.admin = ADMIN_PASSWORD; return {}; },
};

function codeSite(pending, boxes) {
  return {
    passed: (c, user) => c.redirect('/code', c.setCookie(pending, user)),
    any(c) {
      if (c.path !== '/code') return false;
      const user = pending.get(c.sid);
      if (!user) return c.redirect('/login');
      const show = (e) => c.html('Two-step verification', `<h1>Two-step verification</h1>${error(e)}${form('/code', boxes, 'Verify')}`);
      if (!c.post) return show();
      const code = c.f.code ?? [1, 2, 3, 4, 5, 6].map((i) => c.f['d' + i] ?? '').join('');
      const ok = codeOk(code);
      c.record({ username: user, code, ok });
      if (ok) return c.signIn(user);
      c.state.bad++;
      return show('That code is wrong.');
    },
  };
}

// React in miniature. Each input gets an own `value` property that remembers what scripts set, as React's value tracker
// does, so `el.value = x` followed by an input event is ignored; only typing or the prototype's setter counts. Events are
// heard at the root (they must bubble), and each render puts the state back into the inputs.
const SPA_JS = `
const root=document.getElementById('root'),native=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');
const state={username:'',password:'',error:'',busy:false},tracked=new WeakMap();
const el=(html)=>{root.innerHTML=html};
function track(i){
  tracked.set(i,i.value);
  Object.defineProperty(i,'value',{configurable:true,get(){return native.get.call(this)},set(v){tracked.set(this,''+v);native.set.call(this,v)}});
}
function render(){
  for(const n of ['username','password']){const i=document.getElementById(n);if(!i)return;if(i.value!==state[n])i.value=state[n]}
  document.getElementById('error').textContent=state.error;
  const b=root.querySelector('button');
  b.textContent=state.busy?'Signing in...':'Sign in';
  setTimeout(()=>{b.disabled=state.busy||!state.username||!state.password},50);
}
function showLogin(){
  Object.assign(state,{username:'',password:'',error:'',busy:false});
  el('<form><p><label for="username">Username</label> <input id="username" type="text"></p><p><label for="password">Password</label> <input id="password" type="password"></p><p id="error" role="alert"></p><button type="submit" disabled>Sign in</button></form>');
  root.querySelectorAll('input').forEach(track);
}
function showHome(user){
  el('<h1 id="welcome"></h1><a id="logout" href="#">Log out</a>');
  document.getElementById('welcome').textContent='Signed in as '+user;
}
const api=(path,body)=>fetch('/api/'+path,{method:body?'POST':'GET',headers:{'content-type':'application/json',authorization:'Bearer '+localStorage.getItem('token')},body:body&&JSON.stringify(body)});
root.addEventListener('input',(e)=>{
  const i=e.target,v=i.value;
  if(tracked.get(i)===v)return;
  tracked.set(i,v);state[i.id]=v;render();
});
root.addEventListener('submit',async(e)=>{
  e.preventDefault();
  if(state.busy||!state.username||!state.password)return;
  state.busy=true;state.error='';render();
  const r=await api('login',{username:state.username,password:state.password}),j=await r.json();
  state.busy=false;
  if(!r.ok){state.error=j.error;return render()}
  localStorage.setItem('token',j.token);
  history.pushState(null,'','/home');
  showHome(j.user);
});
root.addEventListener('click',async(e)=>{
  if(e.target.id!=='logout')return;
  e.preventDefault();
  await api('logout',{});
  localStorage.removeItem('token');history.pushState(null,'','/login');showLogin();
});
addEventListener('load',()=>setTimeout(async()=>{
  const r=localStorage.getItem('token')&&await api('me');
  if(r&&r.ok)showHome((await r.json()).user);else showLogin();
},600));
`;

const STEPS_JS = `
const root=document.getElementById('root');
const post=(path,body)=>fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
function step(html,go){
  root.innerHTML='<form>'+html+'<p id="error" role="alert"></p><button type="submit">Next</button></form>';
  const f=root.firstChild;
  f.onsubmit=async(e)=>{
    e.preventDefault();
    const r=await go(f.querySelector('input:not([readonly])').value),j=await r.json();
    if(!r.ok)document.getElementById('error').textContent=j.error;
  };
  f.querySelector('input:not([readonly])').focus();
}
function home(user){
  root.innerHTML='<h1 id="welcome"></h1><a id="logout" href="/logout">Log out</a>';
  document.getElementById('welcome').textContent='Signed in as '+user;
}
function askPassword(user){
  step('<div id="identifier"></div><p><label for="password">Password</label> <input id="password" name="password" type="password"></p>',async(password)=>{
    const r=await post('/api/password',{password});
    if(r.ok)home(user);
    return r;
  });
  document.getElementById('identifier').textContent=user;
}
if(signedIn)home(signedIn);
else step('<p><label for="username">Email or username</label> <input id="username" name="username" type="text"></p>',async(username)=>{
  const r=await post('/api/identifier',{username});
  if(r.ok)setTimeout(()=>askPassword(username));
  return r;
});
`;

function handlerFor(name, env) {
  const { state, users, sessions } = env;
  const site = sites[name](env);
  const cookieName = 'sid_' + name;
  return async (req, res) => {
    const u = new URL(req.url, 'http://site');
    const body = await readBody(req).catch(() => '');
    let f = {};
    try { f = /json/.test(req.headers['content-type'] || '') ? JSON.parse(body) ?? {} : Object.fromEntries(new URLSearchParams(body)); } catch { /* bad JSON is an empty form */ }
    const sid = cookies(req)[cookieName];
    const c = {
      req, f, sid, state, users, sessions, path: u.pathname, query: u.searchParams, post: req.method === 'POST', me: sessions.get(sid),
      send(status, text, headers = {}) {
        res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers }).end(text);
        return true;
      },
      html: (title, text) => c.send(200, page(title, text)),
      json: (status, v, headers) => c.send(status, JSON.stringify(v), { 'content-type': 'application/json', ...headers }),
      redirect: (location, headers) => c.send(302, '', { location, ...headers }),
      loginPage: (e) => c.html(`${name} - Sign in`, (site.login ?? loginForm)(e, f)),
      // Puts value in the map under a new id and returns the header that gives the browser that id.
      setCookie(map, value) {
        const id = token();
        map.set(id, value);
        return { 'set-cookie': `${cookieName}=${id}; Path=/; HttpOnly` };
      },
      newSession(user) { state.logins++; return c.setCookie(sessions, user); },
      signIn: (user) => c.redirect('/home', c.newSession(user)),
      record: (a) => state.attempts.push(a),
      attempt(username, password, account = username) {
        const ok = Object.hasOwn(users, account) && users[account] === password;
        c.record({ username, password, ok });
        if (!ok) state.bad++;
        return ok;
      },
    };
    try {
      if (c.path === '/favicon.ico') return c.send(404, '');
      if (c.post && !c.path.startsWith('/__')) state.posts.push({ path: c.path, fields: f });
      if (site.any?.(c)) return;
      if (c.path === '/login') {
        if (!c.post) return c.me ? c.redirect('/home') : c.loginPage();
        if (!c.attempt(f.username, f.password)) return c.loginPage(WRONG);
        return site.passed ? site.passed(c, f.username) : c.signIn(f.username);
      }
      if (c.path === '/logout') { sessions.delete(sid); return c.redirect('/login', { 'set-cookie': `${cookieName}=; Path=/; Max-Age=0` }); }
      if (!c.me) return c.redirect('/login');
      if (c.path === '/') return c.redirect('/home');
      if (c.path === '/home') return c.html(`${name} - Home`, welcome(c.me) + (site.home?.(c.me) ?? ''));
      if (c.path === '/report') return c.html('Report', `<h1 id="report">Report ${esc(c.query.get('id'))}</h1>`);
      if (!site.member?.(c)) c.send(404, page('404', '<h1>Not found</h1>'));
    } catch (e) {
      if (!res.headersSent) c.send(500, `site error: ${esc(e.stack)}`);
    }
  };
}

export async function start() {
  const url = {}, state = {}, servers = [], tickets = new Map();
  const stop = async () => { await Promise.all(servers.splice(0).map(close)); };
  try {
    for (const name of Object.keys(sites)) {
      state[name] = name === 'crosspost-auth' ? state.crosspost : { logins: 0, bad: 0, posts: [], attempts: [] };
      const env = { url, tickets, state: state[name], users: { [USER]: PASSWORD }, sessions: new Map(), pending: new Map(), nonces: new Map() };
      const server = await listen(handlerFor(name, env), 0, '127.0.0.1');
      servers.push(server);
      url[name] = `http://127.0.0.1:${server.address().port}`;
    }
  } catch (e) {
    await stop();
    throw e;
  }
  return { url, state, stop };
}
