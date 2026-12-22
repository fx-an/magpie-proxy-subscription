import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createConnection } from 'node:net';
import { coreBackend } from '../plugin/index.mjs';
import { makeControlToken, startControlService, startProfileControlService } from '../plugin/src/control-service.mjs';

const timeout = { timeout: 10000 };
function request(url, { method = 'GET', token, origin, host, path = '/v1/state', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const requestHeaders = { ...headers };
    if (token !== undefined) requestHeaders.Authorization = `Bearer ${token}`;
    if (origin !== undefined) requestHeaders.Origin = origin;
    if (host !== undefined) requestHeaders.Host = host;
    if (body !== undefined) requestHeaders['Content-Length'] = Buffer.byteLength(body);
    const req = http.request({ hostname: target.hostname, port: target.port, path, method, headers: requestHeaders }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.setTimeout(2500, () => req.destroy(new Error('TEST_REQUEST_TIMEOUT')));
    req.on('error', reject);
    req.end(body);
  });
}

async function fixture(t, { allowOpaquePage = false, store, runtime } = {}) {
  const token = makeControlToken();
  let viewCalls = 0;
  const localStore = store ?? { view() {
    viewCalls++;
    return {
      sources: [{ id: 'source-id', name: 'Synthetic', autoName: false, generation: 2, revision: 1, status: 'ready',
        last_error: null, attempted: 1, succeeded: 2, refresh_interval_ms: 0, next_refresh_at: null,
        url: 'https://secret.invalid/?token=source-secret' }],
      nodes: [{ source: 'source-id', revision: 1, id: 'node-id', name: 'Node', protocol: 'socks5',
        connection: 'node-user:node-secret@proxy.invalid:1080' }],
      groups: [{ source: 'source-id', revision: 1, index: 0, name: 'Main', type: 'select', members: [{ node: 'node-id' }] }],
      exits: [{ id: 'exit-id', name: 'Exit', source: 'source-id', revision: 1, node: 'node-id',
        generation: 2, port: 20999, host: '127.0.0.1', enabled: true, needsReview: false,
        nodeName: 'Node', auth: 'exit-secret' }],
    };
  } };
  const localRuntime = runtime ?? { status: () => [{ exit: 'exit-id', generation: 2, state: 'running',
    last_error: null, ingress: 'forwarding', pid: 23232, auth: 'runtime-secret', diagnostic: 'private diagnostic' }] };
  const service = await startControlService({ controlToken: token, store: localStore,
    runtime: localRuntime, allowOpaquePage });
  t.after(() => service.close());
  return { token, service, viewCalls: () => viewCalls,
    call: (path, options = {}) => request(service.url, { token, path, ...options }) };
}

test('control token generation is random and service export does not start a listener', timeout, async () => {
  const first = makeControlToken(), second = makeControlToken();
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first, second);
  const backend = await coreBackend();
  assert.equal(backend.startControlService, startControlService);
  assert.equal(backend.startProfileControlService, startProfileControlService);
});

test('profile-bound service uses the stored identity instead of minting a page-specific token', timeout, async t => {
  const token = makeControlToken();
  let identityReads = 0;
  const store = { controlToken() { identityReads++; return token; }, view: () => ({ sources: [], nodes: [], groups: [], exits: [] }) };
  const runtime = { status: () => [] };
  const service = await startProfileControlService({ store, runtime });
  t.after(() => service.close());
  assert.equal(identityReads, 1);
  assert.equal((await request(service.url, { token })).status, 200);
  assert.equal((await request(service.url, { token: makeControlToken() })).status, 401);
  await assert.rejects(startProfileControlService({ store: { view() {} }, runtime }), /INVALID_CONTROL_OPTIONS/);
});

test('read-only state requires bearer authorization and returns only safe DTO fields', timeout, async t => {
  const f = await fixture(t);
  const denied = await f.call('/v1/state', { token: undefined, origin: 'null' });
  assert.equal(denied.status, 401);
  assert.equal(denied.body, '{"error":"unauthorized"}');
  assert.equal(f.viewCalls(), 0);
  const response = await f.call('/v1/state', { origin: 'null' });
  assert.equal(response.status, 200);
  const data = JSON.parse(response.body);
  assert.deepEqual(data.sources, [{ id: 'source-id', name: 'Synthetic', autoName: false, generation: 2, revision: 1,
    status: 'ready', last_error: null, attempted: 1, succeeded: 2,
    refresh_interval_ms: 0, next_refresh_at: null }]);
  assert.deepEqual(data.nodes, [{ source: 'source-id', revision: 1, id: 'node-id', name: 'Node', protocol: 'socks5' }]);
  assert.deepEqual(data.groups[0], { source: 'source-id', revision: 1, index: 0, name: 'Main', type: 'select',
    members: [{ node: 'node-id' }] });
  assert.deepEqual(data.exits[0], { id: 'exit-id', name: 'Exit', source: 'source-id', revision: 1,
    node: 'node-id', generation: 2, port: 20999, host: '127.0.0.1', enabled: true,
    needsReview: false, nodeName: 'Node' });
  assert.deepEqual(data.runtime, [{ exit: 'exit-id', generation: 2, state: 'running', last_error: null, ingress: 'forwarding' }]);
  for (const secret of [f.token, 'source-secret', 'node-secret', 'exit-secret', 'runtime-secret', 'private diagnostic', '23232'])
    assert.equal(response.body.includes(secret), false);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
});

test('Host and browser Origin are checked independently of a valid token', timeout, async t => {
  const f = await fixture(t);
  assert.equal((await f.call('/v1/state', { host: 'attacker.example' })).status, 403);
  assert.equal((await f.call('/v1/state', { origin: 'https://attacker.example' })).status, 403);
  assert.equal(f.viewCalls(), 0);
});

test('default mode grants no opaque-origin CORS permission', timeout, async t => {
  const f = await fixture(t);
  const preflight = await f.call('/v1/state', { method: 'OPTIONS', token: undefined, origin: 'null',
    headers: { 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } });
  assert.equal(preflight.status, 401);
  assert.equal(preflight.headers['access-control-allow-origin'], undefined);
  const actual = await f.call('/v1/state', { origin: 'null' });
  assert.equal(actual.status, 200);
  assert.equal(actual.headers['access-control-allow-origin'], undefined);
});

test('explicit opaque mode allows only a harmless fixed-route GET preflight', timeout, async t => {
  const f = await fixture(t, { allowOpaquePage: true });
  const preflight = await f.call('/v1/state', { method: 'OPTIONS', token: undefined, origin: 'null',
    headers: { 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'Authorization' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], 'null');
  assert.equal(f.viewCalls(), 0);
  for (const options of [
    { origin: 'https://attacker.example', headers: { 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } },
    { origin: 'null', headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization' } },
    { origin: 'null', path: '/v1/state?x=1', headers: { 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } },
  ]) {
    assert.notEqual((await f.call('/v1/state', { method: 'OPTIONS', token: undefined, ...options })).status, 204);
  }
  const actual = await f.call('/v1/state', { origin: 'null' });
  assert.equal(actual.status, 200);
  assert.equal(actual.headers['access-control-allow-origin'], 'null');
  assert.equal((await f.call('/v1/state', { body: 'x' })).status, 400);
  assert.equal(f.viewCalls(), 1);
});

test('the service exposes no mutation or arbitrary route and sanitizes backend failures', timeout, async t => {
  const f = await fixture(t);
  assert.equal((await f.call('/v1/state', { method: 'POST' })).status, 405);
  assert.equal((await f.call('/v1/state?path=/admin', {})).status, 404);
  assert.equal((await f.call('/admin', {})).status, 404);
  const failed = await fixture(t, { store: { view() { throw new Error('private secret and filesystem path'); } } });
  const response = await failed.call('/v1/state');
  assert.equal(response.status, 503);
  assert.equal(response.body, '{"error":"state_unavailable"}');
});

test('oversized state responses fail with a fixed error', timeout, async t => {
  const store = { view: () => ({ sources: [{ id: 'source', name: 'x'.repeat(8 * 1024 * 1024 + 1) }],
    nodes: [], groups: [], exits: [] }) };
  const f = await fixture(t, { store });
  const response = await f.call('/v1/state');
  assert.equal(response.status, 503);
  assert.equal(response.body, '{"error":"state_too_large"}');
});

test('service close releases its loopback listener and invalid configuration fails closed', timeout, async t => {
  const f = await fixture(t);
  const target = new URL(f.service.url), port = Number(target.port);
  await f.service.close(); await f.service.close();
  const probe = createConnection({ host: '127.0.0.1', port });
  await assert.rejects(new Promise((resolve, reject) => {
    probe.once('connect', () => { probe.destroy(); resolve(); });
    probe.once('error', reject);
  }));
  await assert.rejects(startControlService({ controlToken: 'bad', store: { view() {} }, runtime: { status() {} } }),
    /INVALID_CONTROL_OPTIONS/);
});
