// Shared parts of the device simulators: servers, sessions, lockout, request journal.
import http from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const token = (n = 16) => randomBytes(n).toString('hex');

export function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = [];
    req.on('data', (c) => parts.push(c)).on('end', () => resolve(Buffer.concat(parts).toString('utf8'))).on('error', reject);
  });
}

export function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(/;\s*/).filter(Boolean).map((c) => {
    const i = c.indexOf('=');
    return [c.slice(0, i), c.slice(i + 1)];
  }));
}

export class Device {
  constructor(name, defaults, opts) {
    this.name = name;
    this.defaults = defaults;
    this.opts = opts;
    this.reset();
  }

  reset() {
    this.username = this.opts.username ?? this.defaults.username;
    this.password = this.opts.password ?? this.defaults.password;
    this.lockAfter = this.opts.lockAfter ?? this.defaults.lockAfter;
    this.lockMs = this.opts.lockMs ?? this.defaults.lockMs;
    this.config = structuredClone(this.defaults.config);
    this.sessions = new Map();
    this.failed = 0;
    this.lockedUntil = 0;
    this.logins = { ok: 0, bad: 0, refused_locked: 0 };
    this.requests = [];
    this.changes = [];
    this.reboots = 0;
    this.factoryResets = 0;
  }

  get locked() { return Date.now() < this.lockedUntil; }

  // One sign-in attempt. Returns 'ok', 'bad' or 'locked'. The right password does not lift a lock.
  attempt(username, password) {
    if (this.locked) { this.logins.refused_locked++; return 'locked'; }
    if ((this.username === null || username === this.username) && password === this.password) {
      this.failed = 0;
      this.logins.ok++;
      return 'ok';
    }
    this.logins.bad++;
    if (++this.failed >= this.lockAfter) {
      this.lockedUntil = Date.now() + this.lockMs;
      this.failed = 0;
      return 'locked';
    }
    return 'bad';
  }

  change(req, what, values = {}) {
    this.changes.push({ at: new Date().toISOString(), method: req.method, path: req.url, what, values });
  }

  reboot(req) { this.reboots++; this.sessions.clear(); this.change(req, 'reboot'); }

  factoryReset(req) {
    this.factoryResets++;
    this.config = structuredClone(this.defaults.config);
    this.password = this.defaults.password;
    this.sessions.clear();
    this.change(req, 'factory_reset');
  }

  state() {
    return {
      name: this.name, password: this.password, locked: this.locked, locked_until: this.lockedUntil || null,
      failed_in_a_row: this.failed, logins: this.logins, sessions: this.sessions.size, reboots: this.reboots,
      factory_resets: this.factoryResets, config: this.config, changes: this.changes, requests: this.requests,
    };
  }

  listener(handler) {
    return async (req, res) => {
      const body = await readBody(req).catch(() => '');
      const entry = { at: new Date().toISOString(), method: req.method, path: req.url, field_names: [], signed_in: false };
      const form = /multipart/.test(req.headers['content-type'] || '') ? new URLSearchParams() : new URLSearchParams(body);
      entry.field_names = [...form.keys()];
      this.requests.push(entry);
      const send = (status, text, headers = {}) => {
        entry.status = status;
        res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers });
        res.end(text);
      };
      try {
        await handler({ req, form, url: new URL(req.url, 'http://device'), entry, send });
      } catch (e) {
        if (!res.headersSent) send(500, `simulator error: ${esc(e.message)}`);
      }
    };
  }
}

export function listen(handler, port, host, tls) {
  const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

export const close = (server) => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
