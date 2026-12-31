import { hostOf, kinds, originOf } from '../lib/sites.js';
import { $, call, doors, el, favicon, shapeIcon } from '../app/kit.js';

const gate = doors();
$('#gate').append(gate.node);
const data = await call('all');
document.documentElement.dataset.accent = data.prefs.accent;
const [page] = await chrome.tabs.query({ active: true, currentWindow: true });
const icon = (kind, site) => (kind || kinds.isLocal(new URL(site).hostname) ? shapeIcon(kinds.shape(kind) === 'web' ? 'box' : kinds.shape(kind)) : favicon(site));

const showOn = () => { const on = !data.prefs.paused; $('#on').checked = on; gate.node.classList.toggle('open', on); $('#tally').textContent = on ? (data.total ? `${data.total.toLocaleString()} login${data.total === 1 ? '' : 's'} skipped` : 'Ready when you are') : 'Paused'; };
setTimeout(showOn, 120);
$('#on').checked = !data.prefs.paused;
$('#on').onchange = async () => { data.prefs = (await call('prefs', { set: { paused: !$('#on').checked } })).prefs; showOn(); };
const openApp = (hash) => { chrome.tabs.create({ url: chrome.runtime.getURL(`app/index.html${hash}`) }); window.close(); };
$('#open').onclick = () => openApp('#logins');
$('#add').onclick = () => openApp(page?.url && originOf(page.url) ? `#add=${encodeURIComponent(originOf(page.url))}` : '#add');

if (data.error) {
  $('#alert').hidden = false;
  $('#alert').append(data.error, data.code === 'no_helper' ? el('br') : '', data.code === 'no_helper' ? el('button', { className: 'main', textContent: 'How to fix it', onclick: () => openApp('#welcome') }) : '');
}

const origin = originOf(page?.url ?? '');
if (origin && !data.error) {
  const { items } = await call('here', { tabId: page.id, url: page.url });
  const mine = items.map((id) => data.items.find((i) => i.id === id)).filter(Boolean);
  const info = data.siteInfo[origin] ?? {};
  if (mine.length) {
    const bad = mine.some((i) => data.failed[i.id]?.[origin]);
    $('#here').hidden = false;
    $('#here').append(icon(info.kind || mine[0].kind, origin), el('div', {}, el('b', { textContent: info.name || mine[0].name }), el('small', { textContent: bad ? 'Password was refused' : mine.length > 1 ? `${mine.length} logins` : mine[0].username || hostOf(origin) })),
      el('button', { className: 'main', textContent: bad ? 'Edit' : 'Sign in', onclick: async () => { if (bad) return openApp(`#edit=${mine[0].id}`); await call('sign_in_here', { tabId: page.id, itemId: mine[0].id }); window.close(); return undefined; } }));
  }
}

let rows = [], at = 0, looking = null;
const go = (r, e) => { if (!r) return; if (e?.ctrlKey || e?.metaKey) chrome.tabs.create({ url: r.url, active: false }); else { chrome.tabs.create({ url: r.url }); window.close(); } };
async function search() {
  const text = $('#find').value.trim();
  if (/^open,? sesame!?$/i.test(text)) { gate.shut(); document.body.classList.add('sesame'); setTimeout(gate.open, 450); setTimeout(() => { document.body.classList.remove('sesame'); $('#find').value = ''; showOn(); search(); }, 2300); return; }
  const mine = looking = call('search', { text });
  const { results } = await mine;
  if (mine !== looking) return;
  rows = (results ?? []).slice(0, 40);
  at = 0;
  paint();
}
function paint() {
  $('#list').replaceChildren(...rows.map((r, i) => el('button', { className: `row${i === at ? ' at' : ''}`, role: 'option', title: r.url, onclick: (e) => go(r, e) }, icon(r.kind, r.site), el('span', {}, el('b', { textContent: r.name }), el('small', { textContent: r.host })), el('em', { textContent: r.username }))));
  if (!rows.length && !data.error) $('#list').append(el('p', { className: 'none', textContent: $('#find').value ? 'Nothing by that name.' : 'Sign in anywhere once and press Save. It shows up here.' }));
}
$('#find').oninput = search;
$('#find').onkeydown = async (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))); paint(); $('#list').children[at]?.scrollIntoView({ block: 'nearest' }); }
  if (e.key === 'Enter') { await looking; await null; go(rows[at], e); }
};
await search();
$('#find').focus();
