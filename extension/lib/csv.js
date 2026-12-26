/** Reads a CSV file into rows of fields. Quotes, commas and line breaks inside quotes are fine. */
export function readCsv(text) {
  const rows = [], first = text.slice(0, text.search(/[\r\n]|$/)), sep = first.includes(',') ? ',' : first.includes(';') ? ';' : first.includes('\t') ? '\t' : ',';
  let row = [], cell = '', quoted = false;
  const t = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (t[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some(Boolean));
}

/** Exports of Chrome, Edge, Firefox, Bitwarden, 1Password, LastPass and most others. */
export function readLogins(text) {
  const [head = [], ...rows] = readCsv(text);
  const h = head.map((x) => x.trim().toLowerCase());
  const col = (...names) => h.findIndex((x) => names.includes(x));
  const at = { name: col('name', 'title', 'account'), url: col('url', 'login_uri', 'website', 'web site', 'uri', 'login url'), username: col('username', 'login_username', 'user name', 'login', 'login name', 'user'), password: col('password', 'login_password'), note: col('note', 'notes', 'extra', 'comments') };
  if (at.url < 0 || at.password < 0) return null;
  const get = (r, k) => (at[k] >= 0 ? (r[at[k]] ?? '').trim() : '');
  const urls = (r) => get(r, 'url').split(/[,\s]+(?=https?:)/).map((u) => (!u || /^[a-z][\w+.-]*:\/\//i.test(u) ? u : `https://${u}`));
  return rows.flatMap((r) => urls(r).map((url) => ({ name: get(r, 'name'), url, username: get(r, 'username'), password: at.password >= 0 ? r[at.password] ?? '' : '', note: get(r, 'note') })));
}
