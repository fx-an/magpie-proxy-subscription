// All accounts, keys, servers and the child kernel are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { makeControlToken, navigationWithToken, consumeNavigationToken, startControlService } from './control.mjs';
import { FakeRuntime } from './runtime.mjs';

const timeout = { timeout: 6000 };

function request(url, { method = 'GET', token, origin, host, body, chunked = false, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const all = { ...headers };
    if (token !== undefined) all.Authorization = `Bearer ${token}`;
    if (origin !== undefined) all.Origin = origin;
    if (host !== undefined) all.Host = host;
    if (data !== undefined) {
      all['Content-Type'] = 'application/json';
      if (!chunked) all['Content-Length'] = Buffer.byteLength(data);
    }
    // A fragment is deliberately not part of the HTTP request target.
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: all }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.setTimeout(2500, () => req.destroy(new Error('Test request timed out')));
    req.on('error', reject);
    if (data !== undefined && chunked) { req.write(data.slice(0, 600)); req.write(data.slice(600)); req.end(); }
    else req.end(data);
  });
}

async function fixture(t, { allowOpaquePage = false } = {}) {
  const token = makeControlToken();
  const adminKey = `synthetic-admin-${makeControlToken()}`;
  const requests = [];
  const upstreamState = { fail: false };
  const upstream = http.createServer((req, res) => {
    requests.push({ path: req.url, method: req.method, headers: req.headers });
    res.setHeader('Content-Type', 'application/json');
    if (upstreamState.fail) { res.writeHead(500); res.end(JSON.stringify({ error: adminKey })); return; }
    res.end(JSON.stringify({ providers: [{ id: 'synthetic', name: 'Synthetic', adminKey,
      token: 'synthetic-ai-token-not-for-page', accounts: [{ id: 'synthetic-account', label: 'Example', secret: adminKey }] }] }));
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const runtime = new FakeRuntime();
  let service;
  t.after(async () => {
    try { if (service) await service.close(); else await runtime.stop(); }
    finally { await new Promise(resolve => { upstream.close(resolve); upstream.closeAllConnections(); }); }
  });
  service = await startControlService({ controlToken: token, adminKey,
    adminBaseURL: `http://127.0.0.1:${upstream.address().port}`, runtime, allowOpaquePage });
  return { token, adminKey, requests, upstreamState, runtime, service,
    call: (path, options = {}) => request(service.url + path, { token, ...options }) };
}

test('module construction and opening status never spawn a core', timeout, async t => {
  const f = await fixture(t);
  assert.deepEqual(f.runtime.status(), { running: false, starts: 0 });
  const res = await f.call('/status');
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.text), { running: false, starts: 0 });
});

test('control token is random and fragment bootstrap does not authorize HTTP by itself', timeout, async t => {
  const f = await fixture(t);
  assert.match(f.token, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(f.token, makeControlToken());
  const navigation = navigationWithToken(f.service.url + '/status', f.token);
  assert.ok(new URL(navigation).hash.includes(f.token));
  let observedTarget;
  f.service.server.once('request', req => { observedTarget = req.url; });
  const unauthenticated = await fetch(navigation, { headers: { Origin: 'null' }, signal: AbortSignal.timeout(2500) });
  assert.equal(unauthenticated.status, 401);
  await unauthenticated.arrayBuffer();
  assert.equal(observedTarget, '/status');
  assert.ok(!observedTarget.includes(f.token));
  const page = consumeNavigationToken(navigation);
  assert.equal(page.token, f.token);
  assert.equal(page.cleanURL, f.service.url + '/status');
  const authenticated = await request(page.cleanURL, { token: page.token, origin: 'null' });
  assert.equal(authenticated.status, 200);
  assert.ok(!authenticated.text.includes(f.token));
});

test('missing, wrong and Origin:null-only credentials are rejected', timeout, async t => {
  const f = await fixture(t);
  for (const options of [{ token: undefined }, { token: makeControlToken() }, { token: undefined, origin: 'null' }]) {
    const res = await f.call('/accounts', options);
    assert.equal(res.status, 401);
    assert.equal(res.text, '{"error":"unauthorized"}');
  }
  assert.equal(f.requests.length, 0);
});

test('DNS rebinding Host and malicious Origin are rejected even with a valid token', timeout, async t => {
  const f = await fixture(t);
  assert.equal((await f.call('/accounts', { host: 'attacker.example' })).status, 403);
  assert.equal((await f.call('/accounts', { host: 'localhost' })).status, 403);
  assert.equal((await f.call('/accounts', { origin: 'https://attacker.example' })).status, 403);
  assert.equal((await f.call('/accounts', { method: 'OPTIONS', origin: 'https://attacker.example' })).status, 403);
  assert.equal(f.requests.length, 0);
});

test('no arbitrary admin paths, paths in query, methods or body passthrough', timeout, async t => {
  const f = await fixture(t);
  for (const path of ['/v1/magpie/admin/provider/save', '/admin', '/accounts?path=provider/save', '/accounts/../admin']) {
    assert.equal((await f.call(path, { method: 'POST', body: { path: 'provider/save' } })).status, 404);
  }
  assert.equal((await f.call('/accounts', { method: 'POST', body: { path: 'provider/save' } })).status, 404);
  assert.equal((await f.call('/runtime/start', { method: 'POST', body: { confirm: true, adminPath: 'provider/save' } })).status, 400);
  assert.equal(f.requests.length, 0);
  assert.equal(f.runtime.starts, 0);
});

test('oversized declared and chunked bodies, invalid JSON and missing confirmation fail closed', timeout, async t => {
  const f = await fixture(t);
  for (const chunked of [false, true]) {
    const res = await f.call('/runtime/start', { method: 'POST', body: 'x'.repeat(3000), chunked });
    assert.equal(res.status, 413);
  }
  assert.equal((await f.call('/runtime/start', { method: 'POST', body: '{' })).status, 400);
  assert.equal((await f.call('/runtime/start', { method: 'POST', body: { confirm: false } })).status, 400);
  assert.equal(f.runtime.starts, 0);
});

test('backend constructs admin fetch with its own key; browser secrets and headers are not passed', timeout, async t => {
  const f = await fixture(t);
  const res = await f.call('/accounts', { origin: 'null', headers: { Cookie: 'browser-cookie=secret', 'X-Arbitrary-Admin': 'delete-everything' } });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.text), { providers: [{ id: 'synthetic', name: 'Synthetic', accounts: [{ id: 'synthetic-account', label: 'Example' }] }] });
  const [upstream] = f.requests;
  assert.equal(upstream.path, '/v1/magpie/admin/providers');
  assert.equal(upstream.method, 'GET');
  assert.equal(upstream.headers.authorization, `Bearer ${f.adminKey}`);
  for (const name of ['origin', 'cookie', 'x-arbitrary-admin']) assert.equal(upstream.headers[name], undefined);
  assert.ok(!JSON.stringify(upstream).includes(f.token));
  for (const secret of [f.adminKey, f.token, 'synthetic-ai-token-not-for-page']) assert.ok(!res.text.includes(secret));
  assert.equal(res.headers['access-control-allow-origin'], undefined);
});

test('backend errors never return upstream details or admin key', timeout, async t => {
  const f = await fixture(t);
  f.upstreamState.fail = true;
  const res = await f.call('/accounts');
  assert.equal(res.status, 502);
  assert.equal(res.text, '{"error":"admin_unavailable"}');
  assert.ok(!res.text.includes(f.adminKey));
});

test('explicit authorized start is single-flight; stop SIGTERMs only owned child', timeout, async t => {
  const f = await fixture(t);
  const results = await Promise.all(Array.from({ length: 8 }, () => f.call('/runtime/start', { method: 'POST', body: { confirm: true } })));
  assert.ok(results.every(r => r.status === 200));
  assert.equal(f.runtime.starts, 1);
  const child = f.runtime.child;
  assert.ok(child?.pid > 0);
  assert.equal(child.spawnargs[0], process.execPath);
  const result = await f.call('/runtime/stop', { method: 'POST', body: { confirm: true } });
  assert.equal(result.status, 200);
  assert.equal(child.signalCode, 'SIGTERM');
  assert.equal(f.runtime.child, null);
  assert.throws(() => process.kill(child.pid, 0), { code: 'ESRCH' });
});

test('service cleanup stops its child even without an explicit stop endpoint call', timeout, async t => {
  const f = await fixture(t);
  assert.equal((await f.call('/runtime/start', { method: 'POST', body: { confirm: true } })).status, 200);
  const child = f.runtime.child;
  await f.service.close();
  assert.equal(child.signalCode, 'SIGTERM');
  assert.throws(() => process.kill(child.pid, 0), { code: 'ESRCH' });
});

test('strict mode remains default: no preflight or actual CORS grant', timeout, async t => {
  const f = await fixture(t);
  const headers = { 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' };
  const preflight = await f.call('/status', { method: 'OPTIONS', token: undefined, origin: 'null', headers });
  assert.equal(preflight.status, 401);
  assert.equal(preflight.headers['access-control-allow-origin'], undefined);
  const actual = await f.call('/status', { origin: 'null' });
  assert.equal(actual.status, 200);
  assert.equal(actual.headers['access-control-allow-origin'], undefined);
});

test('opaque mode accepts only fixed-route harmless preflights without authenticating business', timeout, async t => {
  const f = await fixture(t, { allowOpaquePage: true });
  for (const [path, method, names] of [['/status', 'GET', 'authorization'], ['/accounts', 'GET', 'Authorization'],
    ['/runtime/start', 'POST', 'authorization, content-type'], ['/runtime/stop', 'POST', 'content-type, authorization']]) {
    const preflight = await f.call(path, { method: 'OPTIONS', token: undefined, origin: 'null', headers: {
      'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': names,
    } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.text, '');
    assert.equal(preflight.headers['access-control-allow-origin'], 'null');
    assert.equal(preflight.headers['access-control-allow-methods'], method);
    assert.equal(preflight.headers['access-control-allow-headers'], names.toLowerCase());
    assert.equal(preflight.headers['access-control-allow-credentials'], undefined);
  }
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.runtime.status(), { running: false, starts: 0 });
  for (const token of [undefined, makeControlToken()]) {
    const actual = await f.call('/accounts', { token, origin: 'null' });
    assert.equal(actual.status, 401);
    assert.equal(actual.headers['access-control-allow-origin'], undefined);
  }
  const unauthenticatedStart = await f.call('/runtime/start', { method: 'POST', token: undefined, origin: 'null', body: { confirm: true } });
  assert.equal(unauthenticatedStart.status, 401);
  assert.equal(f.runtime.starts, 0);
  assert.equal(f.requests.length, 0);
});

test('opaque preflight rejects wrong Host/Origin/path/method/headers and any body', timeout, async t => {
  const f = await fixture(t, { allowOpaquePage: true });
  const baseHeaders = { 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' };
  const cases = [
    { host: 'attacker.example' }, { origin: 'https://attacker.example' }, { origin: undefined },
    { path: '/v1/magpie/admin/providers' }, { path: '/accounts?path=provider/save' },
    { headers: { ...baseHeaders, 'Access-Control-Request-Method': 'POST' } },
    { headers: { ...baseHeaders, 'Access-Control-Request-Headers': 'authorization, x-admin-path' } },
    { headers: { ...baseHeaders, 'Access-Control-Request-Headers': 'content-type' } },
    { headers: { ...baseHeaders, 'Access-Control-Request-Headers': 'authorization, authorization' } },
    { headers: { ...baseHeaders, 'Access-Control-Request-Headers': '*' } },
    { body: { confirm: true } },
  ];
  for (const entry of cases) {
    const { path = '/accounts', ...options } = entry;
    const res = await f.call(path, { method: 'OPTIONS', token: undefined, origin: 'null', headers: baseHeaders, ...options });
    assert.ok([400, 403, 404].includes(res.status));
    assert.equal(res.headers['access-control-allow-origin'], undefined);
    assert.equal(res.headers['access-control-allow-credentials'], undefined);
  }
  assert.equal(f.requests.length, 0);
  assert.equal(f.runtime.starts, 0);
});

test('opaque authenticated actual requests grant null only, never credentials, and keep admin key server-side', timeout, async t => {
  const f = await fixture(t, { allowOpaquePage: true });
  const accounts = await f.call('/accounts', { origin: 'null' });
  assert.equal(accounts.status, 200);
  assert.equal(accounts.headers['access-control-allow-origin'], 'null');
  assert.equal(accounts.headers['access-control-allow-credentials'], undefined);
  assert.ok(!accounts.text.includes(f.adminKey));
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].headers.origin, undefined);
  assert.equal(f.requests[0].headers.authorization, `Bearer ${f.adminKey}`);
  const start = await f.call('/runtime/start', { method: 'POST', origin: 'null', body: { confirm: true } });
  assert.equal(start.status, 200);
  assert.equal(start.headers['access-control-allow-origin'], 'null');
  assert.equal(start.headers['access-control-allow-credentials'], undefined);
  assert.equal(f.runtime.starts, 1);
  const badOrigin = await f.call('/status', { origin: 'https://attacker.example' });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.headers['access-control-allow-origin'], undefined);
  const unknown = await f.call('/admin', { origin: 'null' });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.headers['access-control-allow-origin'], undefined);
  const noOrigin = await f.call('/status');
  assert.equal(noOrigin.status, 200);
  assert.equal(noOrigin.headers['access-control-allow-origin'], undefined);
});
