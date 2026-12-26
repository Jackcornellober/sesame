// Served to the browser by the Yealink simulator. Same shape as the real page: a random AES-128-CBC key and iv,
// each wrapped with the phone's RSA key, and the password encrypted with AES. Plain JS because WebCrypto is
// missing on http:// pages that are not localhost.
(function (root) {
  const hex = (a) => Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  const xt = (b) => ((b << 1) ^ (b & 128 ? 27 : 0)) & 255;
  const SBOX = (() => {
    const s = new Uint8Array(256);
    let p = 1, q = 1;
    do {
      p = p ^ xt(p);
      q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 255;
      if (q & 128) q ^= 9;
      const r = (n) => ((q << n) | (q >> (8 - n))) & 255;
      s[p] = q ^ r(1) ^ r(2) ^ r(3) ^ r(4) ^ 99;
    } while (p !== 1);
    s[0] = 99;
    return s;
  })();
  function expand(key) {
    const w = Array.from(key);
    for (let i = 16, rc = 1; i < 176; i += 4) {
      let t = w.slice(i - 4, i);
      if (i % 16 === 0) { t = [SBOX[t[1]] ^ rc, SBOX[t[2]], SBOX[t[3]], SBOX[t[0]]]; rc = xt(rc); }
      for (let j = 0; j < 4; j++) w.push(w[i - 16 + j] ^ t[j]);
    }
    return w;
  }
  function block(w, input) {
    let s = input.map((b, i) => b ^ w[i]);
    for (let r = 1; r <= 10; r++) {
      const t = s.map((_, i) => SBOX[s[(i + 4 * (i % 4)) % 16]]);
      if (r < 10) {
        for (let c = 0; c < 16; c += 4) {
          const [a, b, d, e] = t.slice(c, c + 4), x = a ^ b ^ d ^ e;
          t[c] = a ^ x ^ xt(a ^ b); t[c + 1] = b ^ x ^ xt(b ^ d); t[c + 2] = d ^ x ^ xt(d ^ e); t[c + 3] = e ^ x ^ xt(e ^ a);
        }
      }
      s = t.map((b, i) => b ^ w[r * 16 + i]);
    }
    return s;
  }
  function aesCbc(key, iv, text) {
    const data = Array.from(new TextEncoder().encode(text)), pad = 16 - (data.length % 16), w = expand(key), out = [];
    for (let i = 0; i < pad; i++) data.push(pad);
    let prev = Array.from(iv);
    for (let i = 0; i < data.length; i += 16) {
      prev = block(w, data.slice(i, i + 16).map((b, j) => b ^ prev[j]));
      out.push(...prev);
    }
    return hex(out);
  }
  function rsa(nHex, eHex, text) {
    const len = nHex.length / 2, msg = new TextEncoder().encode(text), em = new Uint8Array(len);
    root.crypto.getRandomValues(em);
    for (let i = 2; i < len; i++) em[i] = em[i] || 1;
    em[0] = 0; em[1] = 2; em[len - msg.length - 1] = 0; em.set(msg, len - msg.length);
    const n = BigInt('0x' + nHex);
    let b = BigInt('0x' + hex(em)), e = BigInt('0x' + eHex), r = 1n;
    for (; e; e >>= 1n) { if (e & 1n) r = (r * b) % n; b = (b * b) % n; }
    return r.toString(16).padStart(nHex.length, '0');
  }
  root.yealinkEncrypt = function (n, e, session, password) {
    const key = root.crypto.getRandomValues(new Uint8Array(16)), iv = root.crypto.getRandomValues(new Uint8Array(16));
    return { pwd: aesCbc(key, iv, Math.random() + ';' + session + ';' + password), rsakey: rsa(n, e, hex(key)), rsaiv: rsa(n, e, hex(iv)) };
  };
})(globalThis);
