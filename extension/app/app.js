import { foldSites, hostOf, kinds, originOf, parseSites } from '../lib/sites.js';
import { readLogins } from '../lib/csv.js';
import { onDisk, restart } from '../lib/restart.js';
import { $, ago, call, doors, el, favicon, shapeIcon } from './kit.js';

const main = $('#main'), sheet = $('#sheet');
const mark = doors();
$('#mark').append(mark.node);
mark.node.classList.add('ajar');
let data = {}, query = '';
const reachable = {};

function toast(text) { const t = $('#toast'); t.textContent = text; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), 2600); }
/** Runs a request and shows a failure instead of hiding it. */
async function run(type, args) { const r = await call(type, args); if (r?.error) { toast(r.error); return null; } return r; }
async function load() { data = await call('all'); document.documentElement.dataset.accent = data.prefs.accent; $('#ver').textContent = `Version ${data.version}`; }
const head = (title, ...acts) => el('div', { className: 'top' }, el('h1', { textContent: title }), el('div', {}, acts));

// ---- logins ------------------------------------------------------------------------------------------------

const siteName = (item, site) => data.siteInfo[site]?.name || item.name;
const kindOf = (item) => item.kind || data.siteInfo[item.sites[0]]?.kind || '';
const local = (item) => item.sites.some((s) => kinds.isLocal(new URL(s).hostname));
const iconOf = (item) => (item.type === 'key' ? shapeIcon('key') : kindOf(item) || local(item) ? shapeIcon(kindOf(item) ? kinds.shape(kindOf(item)) : 'box') : favicon(item.sites[0]));

function row(item) {
  const bad = Object.keys(data.failed[item.id] ?? {}).length;
  const states = item.sites.map((s) => reachable[s]).filter(Boolean), down = states.filter((s) => s === 'down').length;
  const where = item.type === 'key' ? 'Fills a password box in settings' : item.sites.length > 1 ? `${item.sites.length} addresses` : hostOf(item.sites[0] ?? '');
  const when = bad ? el('span', { className: 'when bad', textContent: 'Refused' })
    : states.length ? el('span', { className: 'when' }, el('i', { className: `dot ${down ? 'down' : 'up'}` }), down ? (states.length > 1 ? `${down} not answering` : 'No answer') : 'Answering')
      : el('span', { className: 'when', textContent: item.lastUsed ? ago(item.lastUsed) : 'Not used yet' });
  return el('div', { className: 'item', onclick: () => edit(item) }, iconOf(item),
    el('div', {}, el('button', { className: 'name', textContent: item.name }), el('small', { textContent: where })), el('span', { textContent: item.username || 'No username' }), when,
    item.type === 'key' ? el('span') : el('button', { className: 'go', textContent: 'Open', onclick: (e) => { e.stopPropagation(); if (item.sites.length > 1) return pickSite(item); window.open(item.sites[0]); return undefined; } }));
}

function pickSite(item) {
  sheet.replaceChildren(el('form', { method: 'dialog' }, el('h1', { textContent: item.name }), el('p', { className: 'dim', textContent: 'Give each address its own name, so you can find it from the toolbar.' }),
    ...item.sites.map((s) => el('div', { className: 'pw' }, el('input', { value: data.siteInfo[s]?.name ?? '', placeholder: hostOf(s), ariaLabel: `Name for ${hostOf(s)}`, onchange: async (e) => { await run('rename', { site: s, name: e.target.value.trim() }); await load(); } }), el('button', { type: 'button', textContent: 'Open', title: s, onclick: () => window.open(s) }))),
    el('div', { className: 'end' }, el('button', { textContent: 'Done', onclick: () => sheet.close() }))));
  sheet.showModal();
}

function logins() {
  if (data.code === 'no_helper') return welcome();
  const items = data.items.filter((i) => i.type === 'site');
  if (!items.length && !data.error) return welcome();
  const list = el('div');
  const paint = () => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = items.filter((i) => { const hay = `${i.name} ${i.username} ${i.note} ${kinds.label(kindOf(i))} ${i.sites.map((s) => `${hostOf(s)} ${data.siteInfo[s]?.name ?? ''}`).join(' ')}`.toLowerCase(); return words.every((w) => hay.includes(w)); }).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    const groups = [['Devices', hit.filter((i) => kindOf(i) || local(i))], ['Websites', hit.filter((i) => !kindOf(i) && !local(i))]];
    list.replaceChildren(...groups.filter(([, g]) => g.length).map(([t, g]) => el('section', { className: 'group' }, el('h2', {}, t, el('span', { textContent: g.length })), g.map(row))));
    if (!hit.length) list.append(el('p', { className: 'dim', textContent: 'Nothing by that name.' }));
  };
  paint();
  const check = el('button', { textContent: 'Check devices', onclick: async () => {
    const sites = items.flatMap((i) => i.sites).filter((s) => kinds.isLocal(new URL(s).hostname));
    if (!sites.length) return toast('No local devices saved yet.');
    check.disabled = true;
    check.textContent = 'Checking…';
    const r = await run('check', { sites });
    Object.assign(reachable, r?.status);
    check.disabled = false;
    check.textContent = 'Check devices';
    paint();
    const down = sites.filter((s) => reachable[s] === 'down').length;
    return toast(down ? `${down} of ${sites.length} not answering` : `All ${sites.length} answered`);
  } });
  const copy = el('button', { textContent: 'Copy list for Claude', title: 'Names and addresses only', onclick: async () => {
    const lines = items.flatMap((i) => i.sites.map((s) => `- ${siteName(i, s)}: ${s}${kindOf(i) ? ` (${kinds.label(kindOf(i))})` : ''}`));
    await navigator.clipboard.writeText(`${data.prefs.ask ? 'My logins for these sites are saved in Sesame, in my Chrome. Open the address, wait a moment on the login page, then click the “Sign in with Sesame?” card at the top right.' : 'These sites sign in by themselves in my Chrome. Open the address and wait a moment on the login page.'}\n${lines.join('\n')}`);
    toast('Copied. No passwords in it.');
  } });
  main.replaceChildren(head('Logins', check, copy, el('button', { className: 'main', textContent: 'Add login', onclick: () => edit({ type: 'site', sites: [] }) })),
    data.error ? el('p', { className: 'bad', textContent: data.error }) : '',
    el('input', { id: 'q', type: 'search', placeholder: 'Search names, addresses, usernames', value: query, ariaLabel: 'Search logins', oninput: (e) => { query = e.target.value; paint(); } }), list);
  return undefined;
}

function keys() {
  const items = data.items.filter((i) => i.type === 'key');
  main.replaceChildren(head('Keys', el('button', { className: 'main', textContent: 'Add key', onclick: () => edit({ type: 'key', sites: [] }) })),
    el('p', { className: 'lead', textContent: 'Passwords you type into settings rather than a login page, like the account your scanners use to save to a network folder. Click a password box on any site you have saved, and Sesame offers to fill it.' }), el('br'),
    items.length ? el('section', { className: 'group' }, items.map(row)) : '');
}

const genPassword = () => {
  const sets = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '-_.!'];
  const n = (max) => { const lim = 2 ** 32 - (2 ** 32 % max); let x; do [x] = crypto.getRandomValues(new Uint32Array(1)); while (x >= lim); return x % max; };
  const all = sets.join('');
  for (;;) { const p = Array.from({ length: 20 }, () => all[n(all.length)]).join(''); if (sets.every((s) => [...p].some((c) => s.includes(c))) && /^[a-z]/i.test(p)) return p; }
};

function edit(item) {
  const isKey = item.type === 'key', fresh = !item.id;
  const f = (k, props = {}) => el('input', { id: `f-${k}`, value: item[k] ?? '', autocomplete: 'off', spellcheck: false, ...props });
  const name = f('name', { placeholder: isKey ? 'Scanner service account' : 'Front desk phone', maxLength: 120 });
  const user = f('username', { maxLength: 200 });
  const pw = f('password', { type: 'password', value: '', placeholder: item.hasPassword ? 'Unchanged' : '', autocomplete: 'new-password' });
  const sites = el('textarea', { id: 'f-sites', value: foldSites(item.sites ?? []).join('\n'), placeholder: '10.1.20.15\n10.1.20.30-60\nhttps://nas.local:5001', spellcheck: false });
  const totp = f('totp', { type: 'password', value: '', placeholder: item.hasTotp ? 'Saved. Type to replace' : 'Setup key or otpauth:// link' });
  const note = el('textarea', { id: 'f-note', value: item.note ?? '' });
  const auto = el('input', { type: 'checkbox', checked: item.auto ?? true }), primary = el('input', { type: 'checkbox', checked: item.primary ?? false }), noTotp = el('input', { type: 'checkbox' });
  const err = el('p', { className: 'bad', role: 'alert', hidden: true });
  const show = el('button', { type: 'button', textContent: 'Show', onclick: async () => {
    if (pw.type === 'text') { pw.type = 'password'; show.textContent = 'Show'; return; }
    if (!pw.value && item.hasPassword) { const r = await run('reveal', { itemId: item.id }); if (!r) return; pw.value = r.password; pw.dataset.was = r.password; }
    pw.type = 'text';
    show.textContent = 'Hide';
  } });
  const copy = el('button', { type: 'button', textContent: 'Copy', onclick: async () => { const v = pw.value || (item.hasPassword ? (await run('reveal', { itemId: item.id }))?.password : ''); if (v) { await navigator.clipboard.writeText(v); toast('Password copied'); } } });
  const make = el('button', { type: 'button', textContent: 'New', title: 'Make a strong password', onclick: () => { pw.value = genPassword(); pw.type = 'text'; show.textContent = 'Hide'; } });
  let sure = false;
  const del = fresh ? '' : el('button', { type: 'button', className: 'danger', textContent: 'Delete', onclick: async () => {
    if (!sure) { sure = true; del.textContent = 'Really delete?'; setTimeout(() => { sure = false; del.textContent = 'Delete'; }, 3000); return; }
    if (await run('remove', { ids: [item.id] })) { sheet.close(); await load(); route(); toast(`${item.name} deleted`); }
  } });
  const submit = async (e) => {
    e.preventDefault();
    const fail = (t) => { err.textContent = t; err.hidden = false; };
    const out = { type: item.type, name: name.value.trim(), username: user.value.trim(), note: note.value, auto: auto.checked, primary: primary.checked };
    if (item.id) out.id = item.id;
    if (!isKey) {
      const p = parseSites(sites.value);
      if (p.bad.length) return fail(`Can’t read this address: ${p.bad.join(', ')}`);
      if (!p.sites.length) return fail('Add at least one address.');
      out.sites = p.sites;
      const kind = p.sites.map((s) => data.siteInfo[s]?.kind).find(Boolean) || kinds.detect(out.name, '');
      if (kind && !item.kind) out.kind = kind;
    } else if (!out.name) return fail('Give it a name.');
    if (pw.value && pw.value !== pw.dataset.was) out.password = pw.value;
    if (fresh && !out.password) return fail('Add the password.');
    if (totp.value) out.totp = totp.value.trim(); else if (noTotp.checked) out.totp = '';
    const r = await call('put', { item: out });
    if (r.error) return fail(r.error);
    if (!isKey && r.item.sites.length === 1 && out.name) await call('rename', { site: r.item.sites[0], name: out.name });
    sheet.close();
    await load();
    if (/^#?(welcome.*)?$/.test(location.hash)) history.replaceState(null, '', isKey ? '#keys' : '#logins');
    route();
    return toast(fresh ? 'Saved' : 'Changes saved');
  };
  sheet.replaceChildren(el('form', { onsubmit: submit },
    el('h1', { textContent: fresh ? (isKey ? 'Add key' : 'Add login') : item.name }),
    el('label', {}, 'Name', name),
    isKey ? '' : el('label', {}, 'Addresses, one per line. Ranges work too', sites),
    el('label', {}, 'Username', user),
    el('div', {}, el('label', { htmlFor: 'f-password', textContent: 'Password' }), el('div', { className: 'pw' }, pw, show, copy, make)),
    isKey || data.prefs.ask ? '' : el('label', { className: 'check' }, auto, el('span', { textContent: 'Sign in by itself' })),
    isKey ? '' : el('label', { className: 'check' }, primary, el('span', { textContent: 'Main login when a site has several' })),
    el('details', { open: !!(item.note || item.hasTotp) }, el('summary', { textContent: 'More' }),
      isKey ? '' : el('label', {}, 'Authenticator codes', totp), item.hasTotp ? el('label', { className: 'check' }, noTotp, el('span', { textContent: 'Remove the saved setup key' })) : '',
      isKey ? '' : el('small', { textContent: 'With the setup key saved, Sesame types the 6-digit code too. Your password and second step are then both on this PC.' }), el('label', {}, 'Note', note)),
    err, el('div', { className: 'end' }, el('button', { className: 'main', textContent: 'Save' }), el('button', { type: 'button', className: 'quiet', textContent: 'Cancel', onclick: () => sheet.close() }), del)));
  sheet.showModal();
  (fresh ? name : pw).blur();
  if (fresh) name.focus();
}

// ---- first run ---------------------------------------------------------------------------------------------

function welcome() {
  const d = doors();
  const missing = data.code === 'no_helper';
  main.replaceChildren(el('section', { className: 'hero' }, el('div', {},
    el('h1', {}, missing ? 'One piece is missing' : ['Sign in once.', el('br'), 'Never again.']),
    el('p', { className: 'lead', textContent: missing ? 'Sesame can’t find its Windows helper, which keeps your passwords. Run Sesame Setup on this PC, then reload this page.' : 'Log in to a site or device the way you always do and press Save. From then on it’s one click on its login page, for you and for Claude.' }),
    el('div', { className: 'acts' }, missing ? el('button', { className: 'main', textContent: 'Check again', onclick: () => location.reload() })
      : [el('button', { className: 'main', textContent: 'Bring in Chrome’s passwords', onclick: () => { location.hash = '#move'; } }), el('button', { textContent: 'Add one by hand', onclick: () => edit({ type: 'site', sites: [] }) })])),
  d.node));
  setTimeout(d.open, 350);
}

// ---- activity ----------------------------------------------------------------------------------------------

const DID = { in: 'Signed in', refused: 'Didn’t get in', stuck: 'Page didn’t respond', cert: 'Device key changed', saved: 'Saved', updated: 'Password updated', edited: 'Edited', key: 'Key filled in', update: 'Updated' };
function activity() {
  const mins = Math.round((data.total * 12) / 60);
  main.replaceChildren(head('Activity', data.log.length ? el('button', { textContent: 'Clear', onclick: async () => { await run('forget_log'); await load(); activity(); } }) : ''),
    el('p', { className: 'lead', textContent: data.total ? `${data.total.toLocaleString()} login${data.total === 1 ? '' : 's'} skipped so far.${mins > 1 ? ` At 12 seconds each, about ${mins < 120 ? `${mins} minutes` : `${Math.round(mins / 60)} hours`} back.` : ''}` : 'Every sign-in by Sesame shows up here.' }), el('br'),
    el('table', {}, el('tbody', {}, data.log.slice(0, 200).map((l) => el('tr', {}, el('td', { textContent: DID[l.what] ?? l.what, className: l.what === 'refused' ? 'bad' : '' }), el('td', {}, el('b', { textContent: l.name }), el('br'), el('small', { textContent: l.site ? hostOf(l.site) : '' })), el('td', { textContent: ago(l.at), title: new Date(l.at).toLocaleString() }))))));
}

// ---- import and backup -------------------------------------------------------------------------------------

const block = (title, text, ...right) => el('section', { className: 'block' }, el('div', {}, el('h2', { textContent: title }), text ? el('p', { textContent: text }) : ''), el('div', {}, right));
function move() {
  const picked = el('div', { style: 'width:100%' });
  const file = el('input', { type: 'file', accept: '.csv', id: 'csv', onchange: async () => {
    const list = file.files[0] && readLogins(await file.files[0].text());
    if (!list) return toast('That file has no address and password columns.');
    const ok = list.filter((l) => originOf(l.url) && l.password), boxes = ok.map((l) => el('input', { type: 'checkbox', checked: true }));
    const allBox = el('input', { type: 'checkbox', checked: true, onchange: () => boxes.forEach((b) => { b.checked = allBox.checked; }) });
    picked.replaceChildren(el('div', { className: 'pickrows' }, el('label', { className: 'check' }, allBox, el('b', { textContent: `All ${ok.length}` })), ok.map((l, i) => el('label', { className: 'check' }, boxes[i], el('span', { textContent: `${hostOf(originOf(l.url))}  ${l.username}` })))), el('br'),
      el('button', { className: 'main', textContent: 'Import ticked logins', onclick: async () => {
        const items = ok.filter((_, i) => boxes[i].checked).map((l) => ({ name: l.name && !/^https?:/.test(l.name) ? l.name : hostOf(originOf(l.url)), site: originOf(l.url), username: l.username, password: l.password, note: l.note }));
        const r = await run('import', { items });
        if (!r) return;
        await load();
        file.value = '';
        picked.replaceChildren(el('p', { textContent: `${r.added} added, ${r.updated} updated, ${r.skipped} already there. Now delete the CSV file: it holds your passwords in plain text.` }));
      } }));
    return undefined;
  } });
  const pass = el('input', { type: 'password', id: 'bpass', placeholder: 'Choose a passphrase, 8 or more characters', autocomplete: 'new-password' });
  const rpass = el('input', { type: 'password', id: 'rpass', placeholder: 'Its passphrase', autocomplete: 'off' }), rfile = el('input', { type: 'file', accept: '.sesame', id: 'rfile' });
  main.replaceChildren(head('Import and backup'),
    block('Bring in passwords', 'In Chrome, open Google Password Manager, Settings, Export passwords. Then choose that file here. Exports from Edge, Firefox, Bitwarden, 1Password and LastPass work too.', el('button', { textContent: 'Open Chrome’s password settings', onclick: () => chrome.tabs.create({ url: 'chrome://password-manager/settings' }) }), file, picked),
    block('Back up', 'Saved logins only open under your Windows account on this PC. A backup lets you move them. It’s locked with a passphrase that can’t be recovered.', pass, el('button', { textContent: 'Save a backup', onclick: async () => { const r = await run('backup', { passphrase: pass.value }); if (r) { pass.value = ''; toast(`Saved to ${r.path}`); } } })),
    block('Restore', 'Adds what is in the backup. Newer logins win.', rfile, rpass, el('button', { textContent: 'Restore', onclick: async () => {
      if (!rfile.files[0]) return toast('Choose a backup file first.');
      const bytes = new Uint8Array(await rfile.files[0].arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
      const r = await run('restore', { data: btoa(bin), passphrase: rpass.value });
      if (r) { rpass.value = ''; await load(); toast(`${r.added} added, ${r.updated} updated`); }
      return undefined;
    } })));
}

// ---- settings ----------------------------------------------------------------------------------------------

/** Version, last check, and a button to look right now. */
function updates(sw, set) {
  const u = data.update ?? {}, waiting = u.installed && u.installed !== data.version;
  const line = u.error && u.checked ? `${u.error} It tries again by itself.` : waiting ? `Version ${u.installed} is ready. It starts when you leave this page.` : u.latest ? `You have the latest version. Checked ${ago(u.checked)}.` : 'Not checked yet.';
  const button = el('button', { id: 'update', textContent: waiting ? 'Start it now' : 'Check now', onclick: async () => {
    if (waiting) { await run('apply_update'); return; }
    button.disabled = true;
    button.textContent = 'Checking…';
    await run('check_update');
    await load();
    settings();
  } });
  return block('Updates', `Version ${data.version}`, sw('s-up', data.prefs.updates, 'Update by itself', (v) => set({ updates: v })), el('p', { textContent: line, className: u.error && u.checked ? 'bad' : '' }), button);
}

function settings() {
  const set = async (s) => { await run('prefs', { set: s }); await load(); settings(); };
  const sw = (id, on, label, change) => el('label', { className: 'check' }, el('input', { id, type: 'checkbox', className: 'switch', checked: on, onchange: (e) => change(e.target.checked) }), el('span', { textContent: label }));
  main.replaceChildren(head('Settings'),
    block('Signing in', '', sw('s-on', !data.prefs.paused, 'Sesame is on', (v) => set({ paused: !v })), sw('s-ask', data.prefs.ask, 'Ask “Sign in with Sesame?” first', (v) => set({ ask: v })), sw('s-back', data.prefs.returnTo, 'Go on to the page you were opening', (v) => set({ returnTo: v }))),
    updates(sw, set),
    certBlock(),
    block('Door color', '', el('div', { className: 'swatches' }, ['cobalt', 'garnet', 'emerald', 'onyx'].map((a) => { const d = doors(); d.node.classList.add('ajar'); const holder = el('button', { ariaLabel: a, title: a[0].toUpperCase() + a.slice(1), ariaPressed: String(data.prefs.accent === a), onclick: () => set({ accent: a }) }, d.node); const c = { cobalt: ['#2447ff', '#1733c9'], garnet: ['#c4123f', '#8f0a2c'], emerald: ['#087f5b', '#065f44'], onyx: ['#4a4a55', '#2c2c33'] }[a]; d.node.style.cssText = `--door:${c[0]};--door2:${c[1]}`; return holder; }))),
    block('Never ask to save', data.prefs.never.length ? 'Click one to be asked again.' : 'Sites where you chose “Never ask” appear here.', el('div', { className: 'chips' }, data.prefs.never.map((n) => el('button', { textContent: hostOf(n), onclick: () => set({ never: data.prefs.never.filter((x) => x !== n) }) })))),
    block('Shortcuts', '', el('p', { textContent: 'Ctrl+Shift+L opens Sesame from any page.' }), el('p', { textContent: 'Type ses, a space and a name in the address bar to jump straight in, like “ses front desk”.' }), el('button', { textContent: 'Change the shortcut', onclick: () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }) })),
    block('Where passwords live', '', el('p', { textContent: 'Encrypted by Windows for your account on this PC. Another Windows user, or a copied file, can’t open them. A program running as you could, as with Chrome’s own passwords. Nothing is sent anywhere except to the sites you saved.' })));
}

/** A device you trust showed Chrome's certificate warning, because Chrome is running without the remembered keys. */
function cert(url) {
  const d = doors();
  main.replaceChildren(el('section', { className: 'hero' }, el('div', {},
    el('h1', { textContent: 'Chrome needs a restart for this device' }),
    el('p', { className: 'lead', textContent: `${hostOf(originOf(url))} has a certificate that nobody signed, which is normal for a device on your network. Sesame remembers its key, but this Chrome wasn’t started with the keys, so it still warns. Your tabs come back after the restart.` }),
    el('div', { className: 'acts' }, el('button', { id: 'restart', className: 'main', textContent: 'Restart Chrome', onclick: async () => { if (await run('restart_chrome')) toast('Restarting Chrome…'); } }),
      el('button', { id: 'warning', textContent: 'Show Chrome’s warning', onclick: async () => { await call('cert_pass'); location.replace(url); } }))),
  d.node));
}

function certBlock() {
  const c = data.certs ?? { pins: [], active: false }, n = c.pins.length;
  const line = !n ? 'No device keys remembered yet.' : `${n} device key${n === 1 ? '' : 's'} remembered. ${c.active ? 'Chrome is using them.' : c.canLaunch ? 'Chrome isn’t using them yet: it has to be started again.' : ''}`;
  const all = el('button', { id: 'pin-all', textContent: 'Remember all saved devices', onclick: async () => {
    all.disabled = true;
    const r = await run('pin_all');
    await load();
    settings();
    if (r) toast(r.of ? `${r.added} new, ${r.of - r.added - r.missed} known${r.missed ? `, ${r.missed} didn’t answer` : ''}` : 'No saved device uses https.');
  } });
  return block('Device certificates', 'Devices on your network have certificates nobody signed, so Chrome warns about them. Sesame remembers the key of each device you sign in to. Started from the “Chrome with Sesame” shortcut, Chrome skips the warning for exactly those keys.',
    el('p', { id: 'certs', textContent: line }), all,
    n && !c.active && c.canLaunch ? el('button', { id: 'restart', className: 'main', textContent: 'Restart Chrome', onclick: async () => { if (await run('restart_chrome')) toast('Restarting Chrome…'); } }) : '');
}

// ---- which page --------------------------------------------------------------------------------------------

const VIEWS = { logins, keys, activity, move, settings, welcome };
function route() {
  const [view, arg] = location.hash.slice(1).split('=');
  const key = VIEWS[view] ? view : 'logins';
  for (const a of document.querySelectorAll('nav a:not(#brand)')) if (a.hash === `#${key === 'welcome' ? 'logins' : key}`) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  if (view === 'cert' && arg) return cert(decodeURIComponent(arg));
  VIEWS[key]();
  if (view === 'add') edit({ type: 'site', sites: arg ? [decodeURIComponent(arg)] : [] });
  if (view === 'edit') { const i = data.items.find((x) => x.id === arg); if (i) edit(i); }
}
addEventListener('hashchange', async () => { await load(); route(); });
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
sheet.addEventListener('close', () => { if (/^#(add|edit)/.test(location.hash)) history.replaceState(null, '', '#logins'); });
await load();
// Right after an update the files are new while the old version is still running. The two don't match, so switch first.
const files = await onDisk().catch(() => data.version);
if (files === data.version || !await restart(files)) route();
