import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { publicState } from './public-state.mjs';

const secret = () => randomBytes(32).toString('base64url');
const validSecret = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const matches = (supplied, expected) => typeof supplied === 'string' &&
  Buffer.byteLength(supplied) === Buffer.byteLength(expected) &&
  timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
const PAIR_TTL = 120000;
const SESSION_TTL = 15 * 60000;
const MAX_PROFILE_BYTES = 8 * 1024 * 1024;
const files = new Map([
  ['/', ['text/html; charset=utf-8', new URL('../service/index.html', import.meta.url)]],
  ['/app.js', ['text/javascript; charset=utf-8', new URL('../service/app.js', import.meta.url)]],
  ['/style.css', ['text/css; charset=utf-8', new URL('../service/style.css', import.meta.url)]],
]);

const fail = (status, code) => Object.assign(new Error(code), { status, code });
async function bodyJSON(req) {
  if (req.headers['content-type'] !== 'application/json') throw fail(415, 'json_required');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 256) throw fail(413, 'body_too_large');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || Array.isArray(data) || Object.keys(data).length !== 1 ||
        !Object.hasOwn(data, 'code') || !validSecret(data.code)) throw new Error();
    return data;
  } catch { throw fail(400, 'invalid_pairing'); }
}

// A loopback address and Origin:null are transport checks only. State requires
// a short-lived session obtained with an out-of-band, single-use pairing code.
// A backend-injected manager owns a dedicated read-only profile handle.
// Public plugin options cannot choose the manager, key provider or directory.
export async function startPageService({ port = 0, now = Date.now, profileManager } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535 || typeof now !== 'function' ||
      (profileManager !== undefined && typeof profileManager?.open !== 'function'))
    throw new Error('INVALID_PAGE_SERVICE_OPTIONS');
  const assets = new Map([...files].map(([path, [type, url]]) => [path, { type, data: readFileSync(url) }]));
  const issuer = secret();
  const instance = secret();
  const pending = new Map(), sessions = new Map();
  let host, closing, profileOpening;
  function openProfile() {
    if (!profileOpening) {
      profileOpening = Promise.resolve().then(() => profileManager.open()).then(store => {
        if (!store || typeof store.view !== 'function' || typeof store.close !== 'function')
          throw new Error('INVALID_PAGE_PROFILE');
        return store;
      }).catch(error => { profileOpening = undefined; throw error; });
    }
    return profileOpening;
  }
  let attempts = 0, attemptWindow = 0;
  const prune = () => {
    const time = now();
    for (const [key, expires] of pending) if (expires <= time) pending.delete(key);
    for (const [key, expires] of sessions) if (expires <= time) sessions.delete(key);
  };
  const server = http.createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (files.has(req.url)) {
      res.setHeader('Content-Security-Policy',
        `default-src 'none'; script-src 'self' http://${host}; style-src 'self' http://${host}; ` +
        `connect-src 'self' http://${host}; base-uri 'none'; form-action 'none'; ` +
        `sandbox allow-scripts; frame-ancestors 'self' wails://localhost http://wails.localhost`);
    }
    const send = (status, value) => {
      if (res.destroyed || res.writableEnded) return;
      const data = value === undefined ? undefined : JSON.stringify(value);
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        ...(status === 204 ? {} : { 'Content-Length': Buffer.byteLength(data ?? '') }),
      });
      res.end(data);
    };
    try {
      if (closing) throw fail(503, 'service_closing');
      if (req.headers.host !== host) throw fail(403, 'bad_host');
      const path = req.url;
      if (!files.has(path) && !['/internal/pairing', '/api/pair', '/api/state', '/api/profile', '/api/session'].includes(path))
        throw fail(404, 'not_found');
      if (req.headers.origin && req.headers.origin !== 'null') throw fail(403, 'bad_origin');
      const hasBody = req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) > 0;
      if (req.method === 'OPTIONS' && ['/api/pair', '/api/state', '/api/profile', '/api/session'].includes(path)) {
        const method = path === '/api/pair' ? 'POST' : path === '/api/session' ? 'DELETE' : 'GET';
        const header = path === '/api/pair' ? 'content-type' : 'authorization';
        if (req.headers.origin !== 'null' || hasBody ||
            req.headers['access-control-request-method'] !== method ||
            req.headers['access-control-request-headers']?.trim().toLowerCase() !== header)
          throw fail(403, 'bad_preflight');
        res.setHeader('Access-Control-Allow-Origin', 'null');
        res.setHeader('Access-Control-Allow-Methods', method);
        res.setHeader('Access-Control-Allow-Headers', header);
        res.setHeader('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
        return send(204);
      }
      if (files.has(path)) {
        if (!['GET', 'HEAD'].includes(req.method)) throw fail(405, 'method_not_allowed');
        if (hasBody) throw fail(400, 'body_forbidden');
        const asset = assets.get(path);
        res.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': asset.data.length });
        res.end(req.method === 'HEAD' ? undefined : asset.data);
        return;
      }
      prune();
      if (path === '/internal/pairing') {
        if (req.headers.origin !== undefined || req.headers['sec-fetch-mode'] !== undefined ||
            !matches(req.headers.authorization, `Bearer ${issuer}`)) throw fail(401, 'unauthorized');
        if (req.method !== 'POST') throw fail(405, 'method_not_allowed');
        if (hasBody) throw fail(400, 'body_forbidden');
        if (pending.size >= 8 || sessions.size >= 16) throw fail(429, 'pairing_limit');
        const code = secret(), expires = now() + PAIR_TTL;
        pending.set(code, expires);
        return send(200, { code, expires, instance });
      }
      if (req.headers.origin === 'null') {
        res.setHeader('Access-Control-Allow-Origin', 'null');
        res.setHeader('Vary', 'Origin');
      }
      if (path === '/api/pair') {
        if (req.method !== 'POST') throw fail(405, 'method_not_allowed');
        if (now() - attemptWindow >= 60000) { attempts = 0; attemptWindow = now(); }
        if (++attempts > 30) throw fail(429, 'pairing_rate_limit');
        const { code } = await bodyJSON(req);
        const expires = pending.get(code);
        if (expires === undefined || expires <= now()) throw fail(401, 'invalid_pairing');
        // No await between consume and session creation, including across two
        // concurrent requests using one code.
        pending.delete(code);
        if (sessions.size >= 16) throw fail(429, 'session_limit');
        const token = secret(), sessionExpires = now() + SESSION_TTL;
        sessions.set(token, sessionExpires);
        return send(200, { token, expires: sessionExpires, instance });
      }
      const supplied = req.headers.authorization;
      if (typeof supplied !== 'string' || !supplied.startsWith('Bearer ') ||
          !sessions.has(supplied.slice(7))) throw fail(401, 'unauthorized');
      const token = supplied.slice(7);
      if (hasBody) throw fail(400, 'body_forbidden');
      if (path === '/api/state') {
        if (req.method !== 'GET') throw fail(405, 'method_not_allowed');
        return send(200, { status: 'paired', instance, profileConnected: Boolean(profileManager) });
      }
      if (path === '/api/profile') {
        if (req.method !== 'GET') throw fail(405, 'method_not_allowed');
        if (!profileManager) throw fail(503, 'profile_unavailable');
        let data;
        try {
          const store = await openProfile();
          // No runtime, account adapter, scheduler or network operation is
          // created by this view. Empty runtime observations mean unobserved.
          data = JSON.stringify({
            profile: 'default', runtimeObserved: false,
            ...publicState(store, { status: () => [] }),
          });
        } catch { throw fail(503, 'profile_unavailable'); }
        prune();
        if (closing) throw fail(503, 'service_closing');
        if (!sessions.has(token)) throw fail(401, 'unauthorized');
        if (Buffer.byteLength(data) > MAX_PROFILE_BYTES) throw fail(503, 'profile_too_large');
        if (!res.destroyed && !res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(data) });
          res.end(data);
        }
        return;
      }
      if (req.method !== 'DELETE') throw fail(405, 'method_not_allowed');
      sessions.delete(token);
      return send(200, { disconnected: true });
    } catch (error) {
      req.resume();
      send(error.status || 503, { error: error.code || 'service_unavailable' });
    }
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 5000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      server.removeListener('error', reject);
      resolve();
    });
  }).catch(() => { server.close(); throw new Error('PAGE_SERVICE_LISTEN_FAILED'); });
  host = `127.0.0.1:${server.address().port}`;
  return Object.freeze({
    url: `http://${host}`, issuer, instance,
    close() {
      if (!closing) {
        pending.clear();
        sessions.clear();
        closing = new Promise(resolve => {
          server.close(() => resolve());
          server.closeAllConnections();
        }).then(async () => {
          // A manager that was never requested never opens. An in-flight
          // successful open is still closed when the service is shutting down.
          const opening = profileOpening;
          if (opening) {
            let store;
            try { store = await opening; } catch { return; }
            store.close();
          }
        });
      }
      return closing;
    },
  });
}
