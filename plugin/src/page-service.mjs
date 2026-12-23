import http from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { publicState } from './public-state.mjs';
import { createPageOperations, pageOperationError, validatePageOperation,
  requiresOperatingScope, requiresAccountScope } from './page-operations.mjs';
import { createMagpieAdmin } from './magpie-admin.mjs';
import { pageTransport, createPageAuthorizationHTTP } from './page-auth-http.mjs';
import { listenPageServer } from './page-listener.mjs';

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
  ['/auth-client.js', ['text/javascript; charset=utf-8', new URL('../service/auth-client.js', import.meta.url)]],
  ['/help.js', ['text/javascript; charset=utf-8', new URL('../service/help.js', import.meta.url)]],
  ['/app.js', ['text/javascript; charset=utf-8', new URL('../service/app.js', import.meta.url)]],
  ['/dashboard.js', ['text/javascript; charset=utf-8', new URL('../service/dashboard.js', import.meta.url)]],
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
// a session obtained by the product document or the legacy pairing transport.
// A backend-injected manager owns a dedicated profile handle. Writes require
// the corresponding session capability and the fixed operation dispatcher.
// Public plugin options cannot choose the manager, key provider or directory.
export async function startPageService({ port = 0, now = Date.now, profileManager, backendFactory, bindingFactory, authorization } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535 || typeof now !== 'function' ||
      (profileManager !== undefined && typeof profileManager?.open !== 'function') ||
      (backendFactory !== undefined && (typeof backendFactory !== 'function' || !profileManager)) ||
      (bindingFactory !== undefined && (typeof bindingFactory !== 'function' || !profileManager)))
    throw new Error('INVALID_PAGE_SERVICE_OPTIONS');
  const assets = new Map([...files].map(([path, [type, url]]) => [path, { type, data: readFileSync(url) }]));
  const issuer = secret();
  const instance = secret();
  const pending = new Map(), sessions = new Map(), operations = new Map(), jobs = new Map();
  const bindingCloses = new Set();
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
    const session = sessions.get(token);
    sessions.delete(token);
    clearTimeout(session?.timer);
    for (const controller of jobs.get(token) ?? []) controller.abort();
    if (session?.bindingOpening) {
      const job = session.bindingOpening.then(bindings => bindings.close()).catch(() => {});
      bindingCloses.add(job);
      job.finally(() => bindingCloses.delete(job));
    }
    if (session) session.admin = undefined;
  }
  const prune = () => {
    const time = now();
    for (const [key, value] of pending) if (value.expires <= time) {
      value.admin = undefined;
      clearTimeout(value.timer);
      pending.delete(key);
    }
    for (const [key, value] of sessions)
      if (value.expires <= time || value.authId && authorization?.sessionActive && !authorization.sessionActive(value.authId)) revoke(key);
    for (const [key, value] of operations)
      if (value.expires <= time && value.outcome !== 'pending') operations.delete(key);
  };
  const sendJSON = (res, status, value) => {
    if (res.destroyed || res.writableEnded) return;
    const data = value === undefined ? undefined : JSON.stringify(value);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
      ...(status === 204 ? {} : { 'Content-Length': Buffer.byteLength(data ?? '') }) });
    res.end(data);
  };
  const authHTTP = createPageAuthorizationHTTP({ authorization, getHost: () => host,
    readJSON: bodyJSON, send: sendJSON, now,
    onRevoke() { for (const [key, session] of sessions) if (session.authId) revoke(key); },
    async onAccountsChanged() {
      const closing = [];
      for (const session of sessions.values()) if (session.authId) {
        session.admin = undefined;
        if (session.bindingOpening) closing.push(session.bindingOpening.then(value => value.close()).catch(() => {}));
        session.bindingOpening = undefined;
      }
      await Promise.all(closing);
    },
  });
  const can = (session, capability) => session.capabilities?.includes(capability);
  const server = http.createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const send = (status, value) => sendJSON(res, status, value);
    try {
      if (closing) throw fail(503, 'service_closing');
      if (req.headers.host !== host) throw fail(403, 'bad_host');
      const { path, browser } = pageTransport(req, host);
      if (files.has(path)) {
        res.setHeader('Content-Security-Policy',
          `default-src 'none'; script-src 'self' http://${host}; style-src 'self' http://${host}; ` +
          `connect-src 'self' http://${host}; base-uri 'none'; form-action 'none'; ` +
          (browser ? `frame-ancestors 'none'` : `sandbox allow-scripts; frame-ancestors 'self' wails://localhost http://wails.localhost`));
      }
      if (path.startsWith('/api/auth/') && !['/api/auth/status', '/api/auth/setup', '/api/auth/login', '/api/auth/open', '/api/auth/renew', '/api/auth/session', '/api/auth/preferences', '/api/auth/logout-all', '/api/auth/accounts', '/api/auth/accounts/connect', '/api/auth/accounts/reconcile', '/api/auth/accounts/clear-pending', '/api/auth/accounts/disconnect'].includes(path)) throw fail(404, 'not_found');
      if (path.startsWith('/api/auth/') && !browser && req.method === 'OPTIONS') {
        const get = ['/api/auth/status', '/api/auth/session', '/api/auth/accounts'].includes(path);
        const requested = req.headers['access-control-request-headers']?.split(',').map(value => value.trim().toLowerCase()).sort().join(',');
        const expected = get ? (path.endsWith('status') ? undefined : 'authorization') :
          ['/api/auth/preferences', '/api/auth/logout-all', '/api/auth/accounts', '/api/auth/accounts/connect', '/api/auth/accounts/reconcile', '/api/auth/accounts/clear-pending', '/api/auth/accounts/disconnect'].includes(path) ? 'authorization,content-type' : 'content-type';
        if (req.headers.origin !== 'null' || req.headers['access-control-request-method'] !== (get ? 'GET' : 'POST') ||
            requested !== expected || req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0)) throw fail(403, 'bad_preflight');
        res.setHeader('Access-Control-Allow-Origin', 'null');
        res.setHeader('Access-Control-Allow-Methods', get ? 'GET' : 'POST');
        if (expected) res.setHeader('Access-Control-Allow-Headers', expected);
        res.setHeader('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
        return send(204);
      }
      // Documents carry short-lived navigation credentials. Opaque-origin
      // scripts may call the API, but cannot read document or asset responses.
      if (!browser && req.headers.origin === 'null' && !files.has(path)) {
        res.setHeader('Access-Control-Allow-Origin', 'null');
        res.setHeader('Vary', 'Origin');
      }
      if (path.startsWith('/api/auth/')) {
        if (await authHTTP.publicRoute(req, res, path, browser)) { prune(); return; }
      }
      const operationPath = ['/api/operations', '/api/operations/status', '/api/operations/cancel'].includes(path);
      if (!files.has(path) && !['/internal/pairing', '/api/pair', '/api/state', '/api/profile', '/api/session'].includes(path) &&
          !operationPath && !['/api/auth/session', '/api/auth/preferences', '/api/auth/logout-all', '/api/auth/accounts', '/api/auth/accounts/connect', '/api/auth/accounts/reconcile', '/api/auth/accounts/clear-pending', '/api/auth/accounts/disconnect'].includes(path))
        throw fail(404, 'not_found');
      const hasBody = req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) > 0;
      if (!browser && req.method === 'OPTIONS' && (['/api/pair', '/api/state', '/api/profile', '/api/session'].includes(path) || operationPath)) {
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
        let data = asset.data;
        if (path === '/') {
          let html = data.toString('utf8');
          if (browser) html = html.replace('<body>', '<body data-transport="browser">');
          const ticket = authorization?.passwordless && req.method === 'GET'
            ? authorization.issuePage(browser ? 'browser' : 'embedded').code : '';
          html = html.replace('__MPS_PAGE_TICKET__', ticket);
          data = Buffer.from(html);
        }
        res.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': data.length });
        res.end(req.method === 'HEAD' ? undefined : data);
        return;
      }
      prune();
      if (path === '/internal/pairing') {
        if (browser) throw fail(404, 'not_found');
        if (req.headers.origin !== undefined || req.headers['sec-fetch-mode'] !== undefined ||
            !matches(req.headers.authorization, `Bearer ${issuer}`)) throw fail(401, 'unauthorized');
        if (req.method !== 'POST') throw fail(405, 'method_not_allowed');
        const scope = req.headers['x-mps-pairing-scope'] ?? 'read';
        if (['setup', 'reset-password'].includes(scope)) {
          if (hasBody) throw fail(400, 'body_forbidden');
          if (!authorization) throw fail(503, 'authorization_unavailable');
          const result = authorization.issueSetup(['profile.manage', ...(backendFactory ? ['runtime.operate'] : [])], scope === 'reset-password');
          return send(200, { code: result.code, expires: result.expires, instance, scope });
        }
        if (!['read', 'manage', 'operate', 'accounts'].includes(scope)) throw fail(400, 'invalid_pairing_scope');
        let admin;
        if (scope === 'accounts') {
          if (!bindingFactory) throw fail(503, 'accounts_unavailable');
          admin = await bodyJSON(req, { pairing: false, limit: 8192 });
          if (Object.keys(admin).sort().join(',') !== 'adminKey,baseUrl' ||
              typeof admin.adminKey !== 'string' || !/^[\x21-\x7e]{8,256}$/.test(admin.adminKey))
            throw fail(400, 'invalid_admin_configuration');
          try { createMagpieAdmin(admin); }
          catch { throw fail(400, 'invalid_admin_configuration'); }
        } else if (hasBody) throw fail(400, 'body_forbidden');
        if (pending.size >= 8 || sessions.size >= 16) throw fail(429, 'pairing_limit');
        const code = secret(), expires = now() + PAIR_TTL;
        const pairing = { expires, scope, admin };
        pairing.timer = setTimeout(() => {
          pairing.admin = undefined;
          pending.delete(code);
        }, PAIR_TTL);
        pairing.timer.unref?.();
        pending.set(code, pairing);
        return send(200, { code, expires, instance, scope });
      }
      if (req.headers.origin === 'null') {
        res.setHeader('Access-Control-Allow-Origin', 'null');
        res.setHeader('Vary', 'Origin');
      }
      if (path === '/api/pair') {
        if (browser) throw fail(404, 'not_found');
        if (req.method !== 'POST') throw fail(405, 'method_not_allowed');
        if (now() - attemptWindow >= 60000) { attempts = 0; attemptWindow = now(); }
        if (++attempts > 30) throw fail(429, 'pairing_rate_limit');
        const { code } = await bodyJSON(req);
        const issued = pending.get(code);
        if (issued === undefined || issued.expires <= now()) throw fail(401, 'invalid_pairing');
        // No await between consume and session creation, including across two
        // concurrent requests using one code.
        pending.delete(code);
        clearTimeout(issued.timer);
        if (sessions.size >= 16) throw fail(429, 'session_limit');
        const token = secret(), sessionExpires = now() + SESSION_TTL;
        const session = { expires: sessionExpires, scope: issued.scope, admin: issued.admin };
        session.timer = setTimeout(() => revoke(token), SESSION_TTL);
        session.timer.unref?.();
        sessions.set(token, session);
        issued.admin = undefined;
        return send(200, { token, expires: sessionExpires, instance, scope: issued.scope });
      }
      const supplied = req.headers.authorization;
      let token = supplied?.startsWith('Bearer ') ? supplied.slice(7) : undefined;
      let authIdentity;
      if (browser || !sessions.has(token) || sessions.get(token)?.authId || path.startsWith('/api/auth/')) {
        authIdentity = await authHTTP.identity(req, browser);
        token = `authorization-${authIdentity.id}`;
        if (!sessions.has(token)) sessions.set(token, { authId: authIdentity.id, expires: authIdentity.expires,
          scope: 'unified', capabilities: authIdentity.capabilities, accountsConnected: authIdentity.accountsConnected });
        const current = sessions.get(token);
        current.capabilities = authIdentity.capabilities;
        current.accountsConnected = authIdentity.accountsConnected;
        if (await authHTTP.authenticatedRoute(req, res, path, browser, authIdentity)) return;
      }
      if (!sessions.has(token)) throw fail(401, 'unauthorized');
      if (operationPath) {
        if (req.method !== 'POST') throw fail(405, 'method_not_allowed');
        if (!['manage', 'operate', 'accounts', 'unified'].includes(sessions.get(token).scope)) throw fail(403, 'read_only_session');
        if (!profileManager) throw fail(503, 'profile_unavailable');
        const command = await bodyJSON(req, { pairing: false, limit: 32 * 1024 * 1024 });
        prune();
        if (!sessions.has(token)) throw fail(401, 'unauthorized');
        if (path === '/api/operations/status' || path === '/api/operations/cancel') {
          const cancelling = path === '/api/operations/cancel', hasOffset = Object.hasOwn(command, 'after');
          if (Object.keys(command).sort().join(',') !== (hasOffset && !cancelling ? 'after,operation' : 'operation') ||
              hasOffset && (!Number.isInteger(command.after) || command.after < 0 || command.after > 5000) ||
              typeof command.operation !== 'string' ||
              !/^[a-f0-9]{32}$/.test(command.operation)) throw fail(400, 'invalid_operation');
          const found = operations.get(command.operation);
          if (found && (found.owner || sessions.get(token).authId) && found.owner !== sessions.get(token).authId) throw fail(403, 'operation_owner_required');
          if (found && !sessions.get(token).authId && (found.scope === 'accounts') !== (sessions.get(token).scope === 'accounts'))
            throw fail(403, 'account_session_required');
          if (cancelling) {
            const current = sessions.get(token);
            if (current.authId ? !can(current, 'runtime.operate') : current.scope !== 'operate')
              throw fail(403, 'operating_session_required');
            if (!found) throw fail(404, 'operation_unknown');
            if (found && !current.authId && found.session !== token) throw fail(403, 'operation_owner_required');
            if (found && found.action !== 'node.batch') throw fail(400, 'invalid_operation');
            found?.controller?.abort();
          }
          if (hasOffset && found?.action !== 'node.batch') throw fail(400, 'invalid_operation');
          if (found?.progress && !found.response) {
            const after = command.after ?? 0;
            if (after > found.progress.length) throw fail(400, 'invalid_operation');
            return send(200, { operation: command.operation, action: found.action, outcome: 'pending',
              progress: { total: found.total, after, completed: found.progress.length, results: found.progress.slice(after) } });
          }
          return send(200, found?.response ?? { operation: command.operation,
            outcome: found ? 'pending' : 'unknown' });
        }
        try { validatePageOperation(command); } catch { throw fail(400, 'invalid_operation'); }
        const current = sessions.get(token);
        if (current.authId) {
          const capability = requiresAccountScope(command.action) ? 'accounts.bind' : requiresOperatingScope(command.action) ? 'runtime.operate' : 'profile.manage';
          if (!can(current, capability)) throw fail(403, 'capability_required');
        }
        if (!current.authId && requiresAccountScope(command.action) && sessions.get(token).scope !== 'accounts')
          throw fail(403, 'account_session_required');
        if (!current.authId && !requiresAccountScope(command.action) && sessions.get(token).scope === 'accounts')
          throw fail(403, 'configuration_session_required');
        if (!current.authId && requiresOperatingScope(command.action) && sessions.get(token).scope !== 'operate')
          throw fail(403, 'operating_session_required');
        const digest = createHmac('sha256', issuer).update(JSON.stringify(command)).digest('hex');
        let operation = operations.get(command.operation);
        if (operation && (operation.owner || current.authId) && operation.owner !== current.authId) throw fail(403, 'operation_owner_required');
        if (operation && operation.digest !== digest) throw fail(409, 'operation_conflict');
        if (!operation) {
          if (operations.size >= 2048) throw fail(429, 'operation_limit');
          const controller = new AbortController();
          if (!jobs.has(token)) jobs.set(token, new Set());
          jobs.get(token).add(controller);
          const abort = () => { if (!res.writableEnded) controller.abort(); };
          res.once('close', abort);
          const timeout = setTimeout(() => controller.abort(),
            Math.min(2147483647, Math.max(1, sessions.get(token).expires - now())));
          timeout.unref?.();
          operation = { digest, outcome: 'pending', scope: sessions.get(token).scope, owner: current.authId,
            action: command.action, session: token, controller,
            ...(command.action === 'node.batch' ? { progress: [], total: command.data.selected.length } : {}),
            expires: sessions.get(token).expires + SESSION_TTL };
          operations.set(command.operation, operation);
          const owned = operation;
          const execute = async () => {
            const store = await openProfile();
            prune();
            if (closing || !sessions.has(token) || res.destroyed && !res.writableEnded || controller.signal.aborted)
              throw new Error('OPERATION_CANCELLED');
            const backend = requiresOperatingScope(command.action) ? await openBackend(store) : undefined;
            let bindings;
            if (requiresAccountScope(command.action)) {
              const session = sessions.get(token);
              if (session?.authId) {
                const credentials = await authorization.accountCredentials(session.authId);
                if (session.bindingOpening && (session.admin?.baseUrl !== credentials.baseUrl || session.admin?.adminKey !== credentials.adminKey)) {
                  await (await session.bindingOpening).close(); session.bindingOpening = undefined;
                }
                session.admin = credentials;
              }
              if (!bindingFactory || !session?.admin) throw new Error('ACCOUNTS_UNAVAILABLE');
              if (!session.bindingOpening) {
                const credentials = session.admin;
                session.bindingOpening = Promise.resolve().then(() => {
                  if (closing || !sessions.has(token) || controller.signal.aborted)
                    throw new Error('OPERATION_CANCELLED');
                  return bindingFactory({ store, ...credentials });
                }).then(bindings => {
                  if (!bindings || !['observe', 'createDraft', 'previewChange', 'previewRestore',
                    'apply', 'reconcile', 'release', 'close'].every(name => typeof bindings[name] === 'function'))
                    throw new Error('ACCOUNTS_UNAVAILABLE');
                  return bindings;
                }).catch(error => { session.bindingOpening = undefined; throw error; });
              }
              bindings = await session.bindingOpening;
            }
            if (closing || !sessions.has(token) || res.destroyed && !res.writableEnded || controller.signal.aborted)
              throw new Error('OPERATION_CANCELLED');
            const result = await createPageOperations({ store, backend, bindings }).execute(command, controller.signal, row => {
              if (owned.progress && owned.progress.length < owned.total) owned.progress.push(row);
            });
            return { operation: command.operation, action: command.action, outcome: 'completed', result };
          };
          owned.promise = (requiresAccountScope(command.action) && authorization
            ? authorization.withAccountOperation(current.authId, execute) : execute()).catch(error => ({
            operation: command.operation, action: command.action,
            outcome: 'failed', error: pageOperationError(error),
          })).then(response => {
            owned.outcome = response.outcome;
            owned.response = response;
            return response;
          }).finally(() => {
            owned.controller = undefined;
            clearTimeout(timeout);
            res.removeListener('close', abort);
            const active = jobs.get(token);
            active?.delete(controller);
            if (active?.size === 0) jobs.delete(token);
          });
        }
        // Downloads outlive short HTTP connections on some native WebViews.
        // Acknowledge once and keep the same owned receipt for read-only polls.
        if (['core.download', 'node.batch'].includes(command.action) && operation.outcome === 'pending')
          return send(202, { operation: command.operation, action: command.action, outcome: 'pending' });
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
          // Backend initialization resumes previously enabled, confirmed
          // bindings. Reading a profile creates no new account configuration
          // and starts no subscription refresh scheduler.
          const backend = await openBackend(store);
          data = JSON.stringify({
            profile: 'default', runtimeObserved: Boolean(backend),
            accountsAvailable: Boolean(bindingFactory) && (!sessions.get(token)?.authId || sessions.get(token).accountsConnected),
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
      if (sessions.get(token).authId) await authorization.logout(sessions.get(token).authId);
      revoke(token);
      if (browser) authHTTP.clearCookie(res);
      return send(200, { disconnected: true });
    } catch (error) {
      req.resume();
      send(error.status || 503, { error: error.code || 'service_unavailable' });
    }
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 30000;
  await listenPageServer(server, port);
  host = `127.0.0.1:${server.address().port}`;
  return Object.freeze({
    async resumeConfiguredBackend() {
      if (profileManager && backendFactory) await openBackend(await openProfile());
    },
    url: `http://${host}`, issuer, instance,
    async hasAccountBindings() {
      if (closing || !profileManager) return true;
      const store = await openProfile();
      return typeof store.hasBindings !== 'function' || store.hasBindings();
    },
    close() {
      if (!closing) {
        for (const value of pending.values()) {
          value.admin = undefined;
          clearTimeout(value.timer);
        }
        pending.clear();
        for (const token of sessions.keys()) revoke(token);
        operations.clear();
        closing = new Promise(resolve => {
          server.close(() => resolve());
          server.closeAllConnections();
        }).then(async () => {
          await authorization?.close();
          // A manager that was never requested never opens. An in-flight
          // successful open is still closed when the service is shutting down.
          const opening = profileOpening;
          await Promise.all([...bindingCloses]);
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
