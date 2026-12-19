import http from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { publicState } from './public-state.mjs';
import { createPageOperations, pageOperationError, validatePageOperation, requiresOperatingScope } from './page-operations.mjs';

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
async function bodyJSON(req, { pairing = true, limit = 256 } = {}) {
  if (req.headers['content-type'] !== 'application/json') throw fail(415, 'json_required');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw fail(413, 'body_too_large');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        (pairing && (Object.keys(data).length !== 1 ||
        !Object.hasOwn(data, 'code') || !validSecret(data.code)))) throw new Error();
    return data;
  } catch { throw fail(400, pairing ? 'invalid_pairing' : 'invalid_operation'); }
}

// A loopback address and Origin:null are transport checks only. State requires
// a short-lived session obtained with an out-of-band, single-use pairing code.
// A backend-injected manager owns a dedicated profile handle. Writes require
// a separate manage-scoped pairing and the fixed operation dispatcher.
// Public plugin options cannot choose the manager, key provider or directory.
export async function startPageService({ port = 0, now = Date.now, profileManager, backendFactory } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535 || typeof now !== 'function' ||
      (profileManager !== undefined && typeof profileManager?.open !== 'function') ||
      (backendFactory !== undefined && (typeof backendFactory !== 'function' || !profileManager)))
    throw new Error('INVALID_PAGE_SERVICE_OPTIONS');
  const assets = new Map([...files].map(([path, [type, url]]) => [path, { type, data: readFileSync(url) }]));
  const issuer = secret();
  const instance = secret();
  const pending = new Map(), sessions = new Map(), operations = new Map(), jobs = new Map();
  let host, closing, profileOpening, backendOpening;
  function openBackend(store) {
    if (!backendFactory) return undefined;
    if (!backendOpening) backendOpening = Promise.resolve().then(() => backendFactory(store))
      .then(backend => {
        if (!backend || !['status', 'view', 'execute', 'close'].every(name => typeof backend[name] === 'function'))
          throw new Error('INVALID_PAGE_BACKEND');
        return backend;
      }).catch(error => { backendOpening = undefined; throw error; });
    return backendOpening;
  }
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
  function revoke(token) {
    sessions.delete(token);
    for (const controller of jobs.get(token) ?? []) controller.abort();
  }
  const prune = () => {
    const time = now();
    for (const [key, value] of pending) if (value.expires <= time) pending.delete(key);
    for (const [key, value] of sessions) if (value.expires <= time) revoke(key);
    for (const [key, value] of operations)
      if (value.expires <= time && value.outcome !== 'pending') operations.delete(key);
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
      const operationPath = ['/api/operations', '/api/operations/status'].includes(path);
      if (!files.has(path) && !['/internal/pairing', '/api/pair', '/api/state', '/api/profile', '/api/session'].includes(path) &&
          !operationPath)
        throw fail(404, 'not_found');
      if (req.headers.origin && req.headers.origin !== 'null') throw fail(403, 'bad_origin');
      const hasBody = req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) > 0;
      if (req.method === 'OPTIONS' && (['/api/pair', '/api/state', '/api/profile', '/api/session'].includes(path) || operationPath)) {
        const method = path === '/api/pair' || operationPath ? 'POST' : path === '/api/session' ? 'DELETE' : 'GET';
        const header = operationPath ? 'authorization,content-type' : path === '/api/pair' ? 'content-type' : 'authorization';
        const requested = req.headers['access-control-request-headers']?.split(',')
          .map(value => value.trim().toLowerCase()).sort().join(',');
        if (req.headers.origin !== 'null' || hasBody ||
            req.headers['access-control-request-method'] !== method ||
            requested !== header)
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
        const scope = req.headers['x-mps-pairing-scope'] ?? 'read';
        if (!['read', 'manage', 'operate'].includes(scope)) throw fail(400, 'invalid_pairing_scope');
        if (pending.size >= 8 || sessions.size >= 16) throw fail(429, 'pairing_limit');
        const code = secret(), expires = now() + PAIR_TTL;
        pending.set(code, { expires, scope });
        return send(200, { code, expires, instance, scope });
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
        const issued = pending.get(code);
        if (issued === undefined || issued.expires <= now()) throw fail(401, 'invalid_pairing');
        // No await between consume and session creation, including across two
        // concurrent requests using one code.
        pending.delete(code);
        if (sessions.size >= 16) throw fail(429, 'session_limit');
        const token = secret(), sessionExpires = now() + SESSION_TTL;
        sessions.set(token, { expires: sessionExpires, scope: issued.scope });
        return send(200, { token, expires: sessionExpires, instance, scope: issued.scope });
      }
      const supplied = req.headers.authorization;
      if (typeof supplied !== 'string' || !supplied.startsWith('Bearer ') ||
          !sessions.has(supplied.slice(7))) throw fail(401, 'unauthorized');
      const token = supplied.slice(7);
      if (operationPath) {
        if (req.method !== 'POST') throw fail(405, 'method_not_allowed');
        if (!['manage', 'operate'].includes(sessions.get(token).scope)) throw fail(403, 'read_only_session');
        if (!profileManager) throw fail(503, 'profile_unavailable');
        const command = await bodyJSON(req, { pairing: false, limit: 32 * 1024 * 1024 });
        prune();
        if (!sessions.has(token)) throw fail(401, 'unauthorized');
        if (path === '/api/operations/status') {
          if (Object.keys(command).join(',') !== 'operation' ||
              typeof command.operation !== 'string' ||
              !/^[a-f0-9]{32}$/.test(command.operation)) throw fail(400, 'invalid_operation');
          const found = operations.get(command.operation);
          return send(200, found?.response ?? { operation: command.operation,
            outcome: found ? 'pending' : 'unknown' });
        }
        try { validatePageOperation(command); } catch { throw fail(400, 'invalid_operation'); }
        if (requiresOperatingScope(command.action) && sessions.get(token).scope !== 'operate')
          throw fail(403, 'operating_session_required');
        const digest = createHmac('sha256', issuer).update(JSON.stringify(command)).digest('hex');
        let operation = operations.get(command.operation);
        if (operation && operation.digest !== digest) throw fail(409, 'operation_conflict');
        if (!operation) {
          if (operations.size >= 2048) throw fail(429, 'operation_limit');
          const controller = new AbortController();
          if (!jobs.has(token)) jobs.set(token, new Set());
          jobs.get(token).add(controller);
          const abort = () => { if (!res.writableEnded) controller.abort(); };
          res.once('close', abort);
          const timeout = setTimeout(() => controller.abort(),
            Math.max(1, sessions.get(token).expires - now()));
          timeout.unref?.();
          operation = { digest, outcome: 'pending', expires: sessions.get(token).expires + SESSION_TTL };
          operations.set(command.operation, operation);
          const owned = operation;
          owned.promise = (async () => {
            const store = await openProfile();
            prune();
            if (closing || !sessions.has(token) || res.destroyed || controller.signal.aborted)
              throw new Error('OPERATION_CANCELLED');
            const backend = requiresOperatingScope(command.action) ? await openBackend(store) : undefined;
            if (closing || !sessions.has(token) || res.destroyed || controller.signal.aborted)
              throw new Error('OPERATION_CANCELLED');
            const result = await createPageOperations({ store, backend }).execute(command, controller.signal);
            return { operation: command.operation, action: command.action, outcome: 'completed', result };
          })().catch(error => ({
            operation: command.operation, action: command.action,
            outcome: 'failed', error: pageOperationError(error),
          })).then(response => {
            owned.outcome = response.outcome;
            owned.response = response;
            return response;
          }).finally(() => {
            clearTimeout(timeout);
            res.removeListener('close', abort);
            const active = jobs.get(token);
            active?.delete(controller);
            if (active?.size === 0) jobs.delete(token);
          });
        }
        const response = await operation.promise;
        prune();
        if (closing) throw fail(503, 'service_closing');
        if (!sessions.has(token)) throw fail(401, 'unauthorized');
        return send(200, response);
      }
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
          // Opening the optional backend observes runtime state and the core
          // registry. It never starts an exit, scheduler or account adapter.
          const backend = await openBackend(store);
          data = JSON.stringify({
            profile: 'default', runtimeObserved: Boolean(backend),
            ...publicState(store, backend ?? { status: () => [] }),
            ...(backend ? { backend: backend.view() } : {}),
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
      revoke(token);
      return send(200, { disconnected: true });
    } catch (error) {
      req.resume();
      send(error.status || 503, { error: error.code || 'service_unavailable' });
    }
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 30000;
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
        for (const token of sessions.keys()) revoke(token);
        operations.clear();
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
            if (backendOpening) {
              let backend;
              try { backend = await backendOpening; } catch { /* No successful backend to close. */ }
              if (backend) await backend.close();
            }
            store.close();
          }
        });
      }
      return closing;
    },
  });
}
