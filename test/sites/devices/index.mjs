// Simulated devices: yealink (form sign-in), yealink-old (HTTP basic), brother (password only). https needs the openssl command.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { close, listen, readBody } from './lib.mjs';
import { yealink } from './yealink.mjs';
import { brother } from './brother.mjs';

function selfSigned() {
  const dir = mkdtempSync(join(tmpdir(), 'sesame-sim-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=sesame-sim-device',
      '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'pipe' });
    return { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// opts: { host, port (default 0 = any free ports), https, httpsRedirect, lockAfter, lockMs, passwords: { yealink, 'yealink-old', brother } }
// Returns { urls, httpsUrls, stateUrl, devices, stop() }.
export async function start(opts = {}) {
  const { host = '127.0.0.1', port = 0, passwords = {} } = opts;
  const at = (n) => (port ? port + n : 0);
  const shared = { lockAfter: opts.lockAfter, lockMs: opts.lockMs };
  const made = {
    yealink: yealink('yealink', 'form', { ...shared, password: passwords.yealink }),
    'yealink-old': yealink('yealink-old', 'basic', { ...shared, password: passwords['yealink-old'] }),
    brother: brother('brother', { ...shared, password: passwords.brother }),
  };
  const servers = [], urls = {}, httpsUrls = {}, devices = {};
  const open = async (handler, n, tls) => {
    const server = await listen(handler, at(n), host, tls);
    servers.push(server);
    return `${tls ? 'https' : 'http'}://${host}:${server.address().port}`;
  };
  const stop = () => Promise.all(servers.splice(0).map(close));
  try {
    const tls = opts.https || opts.httpsRedirect ? selfSigned() : null;
    let n = 0;
    for (const [name, { dev, handler }] of Object.entries(made)) {
      n++;
      devices[name] = dev;
      if (tls) httpsUrls[name] = await open(handler, n + 10, tls);
      urls[name] = await open(opts.httpsRedirect
        ? (req, res) => res.writeHead(301, { location: httpsUrls[name] + req.url }).end() : handler, n);
    }
    // GET /__state[/name]; POST /__reset[/name]; POST /__expire[/name] (drops sessions); POST /__set/name {password, lockAfter, lockMs}
    const stateUrl = await open(async (req, res) => {
      const [, op, name] = req.url.split('?')[0].split('/');
      const picked = name ? [devices[name]].filter(Boolean) : Object.values(devices);
      const known = { GET: ['__state'], POST: ['__reset', '__expire', '__set'] }[req.method]?.includes(op) && picked.length && (op !== '__set' || name);
      if (!known) return res.writeHead(404).end();
      try {
        const body = await readBody(req);
        if (op === '__reset') picked.forEach((d) => d.reset());
        if (op === '__expire') picked.forEach((d) => d.sessions.clear());
        if (op === '__set') for (const [k, v] of Object.entries(JSON.parse(body))) if (['password', 'lockAfter', 'lockMs'].includes(k)) picked[0][k] = v;
      } catch (e) {
        return res.writeHead(400).end(e.message);
      }
      const out = name ? picked[0].state() : Object.fromEntries(picked.map((d) => [d.name, d.state()]));
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out, null, 1));
    }, 0);
    return { urls, httpsUrls, stateUrl, devices, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

