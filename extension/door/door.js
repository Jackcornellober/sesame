import { hostOf, kinds, originOf } from '../lib/sites.js';
import { covers } from '../lib/sites.js';
import { $, call, doors, el } from '../app/kit.js';

const q = new URLSearchParams(location.search), url = q.get('url'), origin = originOf(url);
const gate = doors();
$('#gate').append(gate.node);
$('#where').textContent = hostOf(origin) + (q.get('realm') ? ` · ${q.get('realm')}` : '');
$('#name').value = q.get('realm')?.slice(0, 60) || hostOf(origin);
if (q.get('why') === 'refused') { $('#why').textContent = 'That login was turned down. Check it and try once more.'; $('#why').hidden = false; }

const { items = [], prefs } = await call('all');
document.documentElement.dataset.accent = prefs?.accent ?? 'cobalt';
const own = items.filter((i) => i.type === 'site' && i.sites.some((s) => covers(s, origin)));
const near = kinds.isLocal(new URL(origin).hostname) ? items.filter((i) => i.type === 'site' && !own.includes(i) && i.sites.some((s) => kinds.isLocal(new URL(s).hostname))).sort((a, b) => b.lastUsed - a.lastUsed).slice(0, 3) : [];
const list = own.length ? own : near;
if (list.length) {
  $('#picks').append(el('p', { className: 'dim', textContent: own.length ? 'Sign in with Sesame?' : 'Use a login you already have' }),
    ...list.map((i) => el('button', { type: 'button', className: 'pick', onclick: () => go({ itemId: i.id }) }, el('span', {}, i.name, el('small', { textContent: i.username })), el('b', { textContent: own.length ? 'Sign in' : 'Use' }))));
}
if (own.length) { $('#name').value = own[0].name; $('#username').value = own[0].username; }
$('#keep').onchange = () => { $('#namebox').hidden = !$('#keep').checked; };

async function go(m) {
  const r = await call('door_submit', { url, name: $('#name').value.trim(), ...m });
  if (r.error) { $('#why').textContent = r.error; $('#why').hidden = false; return; }
  gate.open();
  setTimeout(() => location.replace(url), 380);
}
$('#form').onsubmit = (e) => { e.preventDefault(); go({ username: $('#username').value.trim(), password: $('#password').value, keep: $('#keep').checked }); };
$('#plain').onclick = async () => { await call('door_bypass', { url }); location.replace(url); };
$(own.length ? '#password' : '#username').focus();
