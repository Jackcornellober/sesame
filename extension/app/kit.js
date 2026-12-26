// Small helpers shared by Sesame's own pages.
export const $ = (s, root = document) => root.querySelector(s);
export const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (k in e) e[k] = v; else e.setAttribute(k, v);
  e.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
  return e;
};
export const call = (type, args = {}) => chrome.runtime.sendMessage({ type, ...args });

/** The two doors. open() parts them. */
export function doors() {
  const node = el('div', { className: 'doors' });
  node.innerHTML = '<svg viewBox="0 0 24 24"><g class="arch"><path class="g" d="M4 21V11a8 8 0 0 1 16 0v10z"/><path class="g2" d="M7.6 21v-9.2a4.4 4.4 0 0 1 8.8 0V21z"/><path class="g3" d="M9.9 21v-7.4a2.1 2.1 0 0 1 4.2 0V21z"/><path class="l" d="M4 21V3h8v18z"/><path class="r" d="M20 21V3h-8v18z"/></g></svg>';
  return { node, open: () => node.classList.add('open'), shut: () => node.classList.remove('open') };
}

const SHAPES = {
  phone: 'M7 4h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8.5 7.5h7v4h-7zM8.7 15h.6M11.7 15h.6M14.7 15h.6M8.7 17.5h.6M11.7 17.5h.6M14.7 17.5h.6',
  printer: 'M7 9V4h10v5M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M7 14h10v6H7z',
  box: 'M4 5h16v6H4zM4 13h16v6H4zM7.5 8h.1M7.5 16h.1',
  key: 'M14.5 9.5a4.5 4.5 0 1 0-4.3 4.5l1.8-1 1.5 1.5L15 13l1.5 1.5L18 13l2-.1-5.9-3',
  web: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c-5 5-5 12 0 17 5-5 5-12 0-17z',
};
export function shapeIcon(shape) {
  const s = el('span', { className: `shape ${shape}` });
  s.innerHTML = `<svg viewBox="0 0 24 24">${`<path d="${SHAPES[shape] ?? SHAPES.web}"/>`}</svg>`;
  return s;
}
export const favicon = (site) => el('img', { className: 'fav', alt: '', src: `${chrome.runtime.getURL('/_favicon/')}?${new URLSearchParams({ pageUrl: `${site}/`, size: '32' })}` });

export function ago(ms) {
  if (!ms) return 'never';
  const s = (Date.now() - ms) / 1000;
  const f = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (s < 60) return 'just now';
  if (s < 3600) return f.format(-Math.round(s / 60), 'minute');
  if (s < 86400) return f.format(-Math.round(s / 3600), 'hour');
  return f.format(-Math.round(s / 86400), 'day');
}
