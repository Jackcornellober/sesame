import '../content/kinds.js';

export const kinds = globalThis.sesameKinds;
export const originOf = (url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.origin : ''; } catch { return ''; } };
export const hostOf = (origin) => { try { return new URL(origin).host; } catch { return origin; } };

/** Same address, or the https twin of a login saved over plain http. */
export function covers(site, origin) {
  if (site === origin) return true;
  try { const a = new URL(site), b = new URL(origin); return a.protocol === 'http:' && b.protocol === 'https:' && a.hostname === b.hostname && !a.port && !b.port; } catch { return false; }
}

/**
 * Turns what a person types into exact addresses, one per line or comma:
 * `10.1.20.15`, `https://nas:5001`, `10.1.20.10-60`, `10.1.20.0/28`. Without a scheme, local addresses get `scheme` and websites https.
 */
export function parseSites(text, scheme = 'http') {
  const sites = new Set(), bad = [];
  for (const raw of text.replace(/\s*[–—]\s*|\s+-\s+/g, '-').split(/[\s,;]+/).filter(Boolean)) {
    const m = raw.match(/^(?:(https?):\/\/)?(\d+\.\d+\.\d+)\.(\d+)(?:-(?:\2\.)?(\d+)|\/(\d+))(?::(\d+))?\/?$/);
    if (m) {
      const [, proto = scheme, net, a, b, bits, port] = m;
      let from = +a, to = +(b ?? a);
      if (bits) { const size = 2 ** (32 - bits); if (bits < 24 || bits > 32) { bad.push(raw); continue; } from -= from % size; to = from + size - 1; if (size > 2) { from++; to--; } }
      if (from > to || to > 255 || net.split('.').some((n) => +n > 255)) { bad.push(raw); continue; }
      for (let i = from; i <= to; i++) sites.add(new URL(`${proto}://${net}.${i}${port ? `:${port}` : ''}`).origin);
      continue;
    }
        const host = raw.replace(/^[a-z]+:\/\//i, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').toLowerCase();
    // "11" would quietly become 0.0.0.11, so an address made of digits has to be a whole one.
    const whole = !/^[\d.]+$/.test(host) || /^\d+(\.\d+){3}$/.test(host);
    const o = originOf(/^[a-z]+:\/\//i.test(raw) ? raw : `${kinds.isLocal(host) ? scheme : 'https'}://${raw}`);
    if (o && whole && /^(\[[\da-f:.]+\]|[^\s-][^\s]*)$/i.test(host)) sites.add(o); else bad.push(raw);
  }
  return { sites: [...sites], bad };
}

/** 10.1.20.10 to .14 become one line again, for showing and editing. */
export function foldSites(sites) {
  const runs = new Map(), out = [];
  for (const s of sites) {
    const m = s.match(/^(https?):\/\/(\d+\.\d+\.\d+)\.(\d+)(:\d+)?$/);
    if (!m) { out.push(s); continue; }
    const k = `${m[1]}://${m[2]}|${m[4] ?? ''}`;
    runs.set(k, [...(runs.get(k) ?? []), +m[3]]);
  }
  for (const [k, list] of runs) {
    const [net, port] = k.split('|');
    list.sort((a, b) => a - b);
    for (let i = 0; i < list.length;) {
      let j = i;
      while (list[j + 1] === list[j] + 1) j++;
      out.push(j - i > 1 ? `${net}.${list[i]}-${list[j]}${port}` : `${net}.${list[i]}${port}`);
      if (j - i === 1) out.push(`${net}.${list[j]}${port}`);
      i = j + 1;
    }
  }
  return out;
}
