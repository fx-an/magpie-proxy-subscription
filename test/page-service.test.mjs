import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chmodSync, existsSync, lstatSync, readFileSync, readdirSync, rmSync,
  symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import entry from '../plugin/index.mjs';
import { startPageService } from '../plugin/src/page-service.mjs';
import { startMagpiePageHost } from '../plugin/src/page-host.mjs';
import { requestPagePairing } from '../plugin/src/page-pairing.mjs';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { startProfileFixture } from './fixtures/page-profile.mjs';

const timeout = { timeout: 120000 };
function request(base, path = '/', { method = 'GET', token, origin, host, headers = {}, body,
  timeoutMs = 4000 } = {}) {
  const url = new URL(base);
  return new Promise((resolveRequest, reject) => {
    const req = http.request({
      hostname: '127.0.0.1', port: url.port, path, method,
      headers: { ...headers,
        ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
        ...(origin === undefined ? {} : { Origin: origin }),
        ...(host === undefined ? {} : { Host: host }),
        ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }),
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolveRequest({ status: res.statusCode, headers: res.headers, text,
          json: () => JSON.parse(text) });
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('TEST_REQUEST_TIMEOUT')));
    req.on('error', reject);
    req.end(body);
  });
}
async function fixture(t, options = {}) {
  let time = 1000000;
  const service = await startPageService({ now: () => time, ...options });
  t.after(() => service.close());
  const call = (path, options) => request(service.url, path, options);
  const issue = async (scope = 'read') => {
    const res = await call('/internal/pairing', { method: 'POST', token: service.issuer,
      headers: scope !== 'read' ? { 'X-MPS-Pairing-Scope': scope } : {} });
    assert.equal(res.status, 200);
    return res.json();
  };
  const pair = async code => call('/api/pair', {
    method: 'POST', origin: 'null', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  return { service, call, issue, pair, advance(ms) { time += ms; } };
}

test('explicitly disabled plugin stays inert and all page resources are package-relative', timeout, async () => {
  assert.deepEqual(await entry.server({}, { experimentalPageService: false }), {});
  const html = readFileSync(new URL('../plugin/page/index.html', import.meta.url), 'utf8');
  assert.match(html, /src="_magpie\/bridge\.js"/);
  assert.match(html, /src="bootstrap\.js"/);
  assert.doesNotMatch(html, /<script\s*>/);
  const js = readFileSync(new URL('../plugin/page/bootstrap.js', import.meta.url), 'utf8');
  assert.doesNotMatch(js, /options\.set/);
});

test('overlapping page hosts hand the fixed port and private handoff to the replacement', timeout, async t => {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-page-handover-');
  let old, replacement, release;
  t.after(async () => {
    clearTimeout(release);
    await replacement?.close();
    await old?.close();
    rmSync(root, { recursive: true, force: true });
  });
  old = await startMagpiePageHost({ port: 0, configDirectory: root });
  const previous = JSON.parse(readFileSync(old.handoffPath, 'utf8'));
  release = setTimeout(() => old.close(), 150);
  replacement = await startMagpiePageHost({ port: Number(new URL(old.url).port), configDirectory: root });
  assert.equal(replacement.url, old.url);
  const current = JSON.parse(readFileSync(replacement.handoffPath, 'utf8'));
  assert.notEqual(current.instance, previous.instance);
  await old.close();
  assert.equal(JSON.parse(readFileSync(replacement.handoffPath, 'utf8')).instance, current.instance);
  assert.equal((await request(replacement.url, '/api/auth/status')).status, 200);
});

test('public shell and assets contain no issuer or pairing/session material', timeout, async t => {
  const f = await fixture(t);
  const issued = await f.issue();
  const paired = (await f.pair(issued.code)).json();
  for (const path of ['/', '/app.js', '/style.css', '/help.js']) {
    const res = await f.call(path);
    assert.equal(res.status, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    for (const secret of [f.service.issuer, issued.code, paired.token])
      assert.equal(res.text.includes(secret), false);
    assert.doesNotMatch(res.headers['content-security-policy'], /unsafe-inline|unsafe-eval/);
    assert.match(res.headers['content-security-policy'], /form-action 'none'/);
  }
  const html = await f.call('/');
  assert.match(html.text, /src="app.js"/);
  assert.doesNotMatch(html.text, /<script\s*>/);
  assert.equal((await f.call('/', { method: 'HEAD' })).text, '');
});

test('anonymous and wrong-token requests cannot read state or issue pairing codes', timeout, async t => {
  const f = await fixture(t);
  for (const path of ['/api/state', '/internal/pairing']) {
    for (const options of [{}, { origin: 'null' }, { token: 'x'.repeat(43) }])
      assert.equal((await f.call(path, options)).status, 401);
  }
  assert.equal((await f.call('/api/state', { token: f.service.issuer })).status, 401);
  assert.equal((await f.call('/internal/pairing', {
    method: 'POST', token: f.service.issuer, origin: 'null',
  })).status, 401);
  assert.equal((await f.call('/internal/pairing', {
    method: 'POST', token: f.service.issuer, headers: { 'Sec-Fetch-Mode': 'cors' },
  })).status, 401);
});

test('single-use pairing grants a separate session and concurrent reuse has one winner', timeout, async t => {
  const f = await fixture(t);
  const code = (await f.issue()).code;
  const results = await Promise.all([f.pair(code), f.pair(code)]);
  assert.deepEqual(results.map(res => res.status).sort(), [200, 401]);
  const session = results.find(res => res.status === 200).json();
  assert.notEqual(session.token, code);
  assert.notEqual(session.token, f.service.issuer);
  assert.equal((await f.call('/api/state', { token: code })).status, 401);
  assert.equal((await f.call('/api/state', { token: session.token, origin: 'null' })).status, 200);
  assert.deepEqual((await f.call('/api/state', { token: session.token })).json(),
    { status: 'paired', instance: f.service.instance, profileConnected: false });
});

test('pairing codes and sessions expire independently and disconnect revokes one session', timeout, async t => {
  const f = await fixture(t);
  const expired = (await f.issue()).code;
  f.advance(120000);
  assert.equal((await f.pair(expired)).status, 401);
  const first = (await f.pair((await f.issue()).code)).json().token;
  const second = (await f.pair((await f.issue()).code)).json().token;
  assert.equal((await f.call('/api/session', { method: 'DELETE', token: first })).status, 200);
  assert.equal((await f.call('/api/state', { token: first })).status, 401);
  assert.equal((await f.call('/api/state', { token: second })).status, 200);
  f.advance(15 * 60000);
  assert.equal((await f.call('/api/state', { token: second })).status, 401);
});

test('new host rejects old sessions, pairing codes and issuer credentials', timeout, async t => {
  const first = await fixture(t);
  const code = (await first.issue()).code;
  const session = (await first.pair((await first.issue()).code)).json().token;
  await first.service.close();
  const second = await fixture(t);
  assert.equal((await second.pair(code)).status, 401);
  assert.equal((await second.call('/api/state', { token: session })).status, 401);
  assert.equal((await second.call('/internal/pairing', {
    method: 'POST', token: first.service.issuer,
  })).status, 401);
});

test('valid credentials still require exact Host, safe Origin, route and method', timeout, async t => {
  const f = await fixture(t);
  const token = (await f.pair((await f.issue()).code)).json().token;
  for (const options of [{ host: 'evil.invalid' }, { origin: 'https://evil.invalid' }])
    assert.equal((await f.call('/api/state', { token, ...options })).status, 403);
  for (const path of ['/api/state?x=1', '/api/state/', '/../../secret', '/api/save'])
    assert.equal((await f.call(path, { token })).status, 404);
  assert.equal((await f.call('/api/state', { method: 'POST', token })).status, 405);
  assert.equal((await f.call('/api/state', { token, body: 'x' })).status, 400);
  assert.equal((await f.call('/', { method: 'POST' })).status, 405);
});

test('pairing accepts bounded JSON only and errors never echo submitted credentials', timeout, async t => {
  const f = await fixture(t);
  const code = (await f.issue()).code;
  for (const [body, type, expected] of [
    [JSON.stringify({ code }), 'text/plain', 415],
    ['{', 'application/json', 400],
    [JSON.stringify({ code, extra: true }), 'application/json', 400],
    [JSON.stringify({ code: 'invalid' }), 'application/json', 400],
    ['x'.repeat(257), 'application/json', 413],
  ]) {
    const res = await f.call('/api/pair', {
      method: 'POST', body, headers: { 'Content-Type': type },
    });
    assert.equal(res.status, expected);
    assert.equal(res.text.includes(code), false);
  }
  assert.equal((await f.pair(code)).status, 200);
});

test('opaque-origin preflights permit only the fixed credentialed operations', timeout, async t => {
  const f = await fixture(t);
  for (const [path, method, header] of [
    ['/api/pair', 'POST', 'content-type'], ['/api/state', 'GET', 'authorization'],
    ['/api/session', 'DELETE', 'authorization'],
    ['/api/profile', 'GET', 'authorization'],
  ]) {
    const res = await f.call(path, {
      method: 'OPTIONS', origin: 'null',
      headers: { 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': header },
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers['access-control-allow-origin'], 'null');
    assert.equal(res.headers['access-control-allow-credentials'], undefined);
    const rejected = await f.call(path, {
      method: 'OPTIONS', origin: 'null',
      headers: { 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': `${header}, x-other` },
    });
    assert.equal(rejected.status, 403);
  }
  assert.equal((await f.call('/api/state', { origin: 'null' })).status, 401);
});

test('pairing issuance and attempts are bounded without losing already issued codes', timeout, async t => {
  const f = await fixture(t);
  const codes = [];
  for (let i = 0; i < 8; i++) codes.push((await f.issue()).code);
  assert.equal((await f.call('/internal/pairing', { method: 'POST', token: f.service.issuer })).status, 429);
  assert.equal((await f.pair(codes[0])).status, 200);
  await f.issue();
  for (let i = 0; i < 29; i++) assert.equal((await f.pair('x'.repeat(43))).status, 401);
  assert.equal((await f.pair(codes[1])).status, 429);
  f.advance(60000);
  assert.equal((await f.pair(codes[1])).status, 200);
});

test('private CLI handoff issues codes without creating a profile and is cleaned on close', timeout, async t => {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-page-host-');
  const host = await startMagpiePageHost({ configDirectory: root, port: 0 });
  t.after(async () => { await host.close(); rmSync(root, { recursive: true, force: true }); });
  const code = await requestPagePairing(host.handoffPath);
  assert.match(code.code, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(readdirSync(join(root, 'magpie-proxy-subscription')), [basename(host.handoffPath)]);
  if (process.platform !== 'win32') assert.equal(lstatSync(host.handoffPath).mode & 0o777, 0o600);
  assert.equal((await request(host.url, '/api/state')).status, 401);
  await host.close();
  assert.equal(existsSync(host.handoffPath), false);
});

test('CLI refuses unsafe handoffs before sending their contents to any endpoint', timeout, async t => {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-page-handoff-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'handoff.json');
  writeFileSync(path, JSON.stringify({ version: 1, url: 'https://remote.invalid', issuer: 'x'.repeat(43) }), { mode: 0o600 });
  await assert.rejects(requestPagePairing(path), /INVALID_PAGE_HANDOFF/);
  writeFileSync(path, 'x'.repeat(1025));
  await assert.rejects(requestPagePairing(path), /INVALID_PAGE_HANDOFF/);
  if (process.platform !== 'win32') {
    chmodSync(path, 0o644);
    await assert.rejects(requestPagePairing(path), /UNSAFE_PROFILE_FILE/);
    chmodSync(path, 0o600);
    const link = join(root, 'link.json');
    symlinkSync(path, link);
    await assert.rejects(requestPagePairing(link), /UNSAFE_PROFILE_FILE/);
  }
});

test('page app keeps credentials in memory and uses no options or browser storage', () => {
  const js = readFileSync(new URL('../plugin/service/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(js, /localStorage|sessionStorage|document\.cookie|options\.set|innerHTML/);
  assert.match(js, /credentials: secured\.credentials \?\? 'omit'/);
  assert.match(js, /authorization\.options/);
  assert.match(js, /redirect: 'error'/);
});

test('JSON APIs keep credential checks and CORS without document sandbox response policies', timeout, async t => {
  const f = await fixture(t);
  const anonymous = await f.call('/api/state', { origin: 'null' });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.headers['access-control-allow-origin'], 'null');
  assert.equal(anonymous.headers['content-security-policy'], undefined);
  assert.equal(anonymous.headers['x-content-type-options'], 'nosniff');
  assert.match(anonymous.headers['content-type'], /^application\/json/);
  assert.equal(Number(anonymous.headers['content-length']), Buffer.byteLength(anonymous.text));
  const root = await f.call('/');
  assert.match(root.headers['content-security-policy'], /sandbox allow-scripts/);
  assert.match(root.headers['content-security-policy'], /frame-ancestors 'self' wails:\/\/localhost http:\/\/wails\.localhost/);
  const preflight = await f.call('/api/pair', { method: 'OPTIONS', origin: 'null', headers: {
    'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type',
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['content-length'], undefined);
});

test('profile route remains unavailable by default and rejects writes', timeout, async t => {
  const f = await fixture(t);
  assert.equal((await f.call('/api/profile')).status, 401);
  const token = (await f.pair((await f.issue()).code)).json().token;
  assert.deepEqual((await f.call('/api/profile', { token })).json(), { error: 'profile_unavailable' });
  for (const method of ['POST', 'PUT', 'DELETE'])
    assert.equal((await f.call('/api/profile', { token, method })).status, 405);
  assert.equal((await f.call('/api/profile?directory=elsewhere', { token })).status, 404);
});

test('profile manager is lazy, shared, allowlisted and owned by the page service', timeout, async t => {
  let opens = 0, reads = 0, closes = 0;
  const secret = 'private-canary-connection';
  const store = {
    view() {
      reads++;
      return {
        sources: [{ id: 's', name: '<img src=x onerror=alert(1)>', url: secret,
          last_error: secret, generation: 1, revision: 1, status: 'ready' }],
        nodes: [{ id: 'n', name: 'N', connection: secret }],
        groups: [],
        exits: [{ id: 'e', name: 'E', auth: secret, enabled: false }],
        controlToken: secret, accountBindings: [{ credential: secret }],
      };
    },
    close() { closes++; },
    controlToken() { throw new Error('page must never request the long-term identity'); },
  };
  const f = await fixture(t, { profileManager: { open() { opens++; return store; } } });
  assert.equal(opens, 0);
  assert.equal((await f.call('/api/profile')).status, 401);
  const first = (await f.pair((await f.issue()).code)).json().token;
  const second = (await f.pair((await f.issue()).code)).json().token;
  assert.equal((await f.call('/api/state', { token: first })).json().profileConnected, true);
  assert.equal((await f.call('/api/profile', { token: first, origin: 'https://evil.invalid' })).status, 403);
  assert.equal((await f.call('/api/profile', { token: f.service.issuer })).status, 401);
  assert.equal(opens, 0);
  const replies = await Promise.all([first, second].map(token => f.call('/api/profile', { token })));
  assert.deepEqual(replies.map(res => res.status), [200, 200]);
  assert.equal(replies[0].text, replies[1].text);
  assert.equal(opens, 1);
  assert.equal(reads, 2);
  assert.equal(replies[0].text.includes(secret), false);
  assert.equal(replies[0].json().sources[0].name, '<img src=x onerror=alert(1)>');
  assert.equal(replies[0].json().sources[0].last_error, null);
  assert.equal(replies[0].json().runtimeObserved, false);
  assert.deepEqual(replies[0].json().runtime, []);
  await f.service.close();
  await f.service.close();
  assert.equal(closes, 1);
});

test('revoked or expired sessions cannot receive a delayed profile open', timeout, async t => {
  for (const revoke of [false, true]) {
    let release, entered;
    const started = new Promise(resolve => { entered = resolve; });
    const wait = new Promise(resolve => { release = resolve; });
    const f = await fixture(t, { profileManager: { async open() {
      entered();
      await wait;
      return { view: () => ({ sources: [], nodes: [], groups: [], exits: [] }), close() {} };
    } } });
    const token = (await f.pair((await f.issue()).code)).json().token;
    const pending = f.call('/api/profile', { token });
    await started;
    if (revoke) await f.call('/api/session', { token, method: 'DELETE' });
    else f.advance(15 * 60000);
    release();
    const response = await pending;
    assert.equal(response.status, 401);
    assert.deepEqual(response.json(), { error: 'unauthorized' });
  }
});

test('profile failures and invalid managers stay bounded and disclose no diagnostics', timeout, async t => {
  await assert.rejects(startPageService({ profileManager: {} }), /INVALID_PAGE_SERVICE_OPTIONS/);
  for (const manager of [
    { open() { throw new Error('keychain-canary-sensitive-path'); } },
    { open() { return {}; } },
    { open() { return { view() { throw new Error('database-canary'); }, close() {} }; } },
    { open() { return { view() { return {
      sources: [{ name: 'x'.repeat(8 * 1024 * 1024) }], nodes: [], groups: [], exits: [],
    }; }, close() {} }; } },
  ]) {
    const f = await fixture(t, { profileManager: manager });
    const token = (await f.pair((await f.issue()).code)).json().token;
    const result = await f.call('/api/profile', { token });
    assert.equal(result.status, 503);
    assert.match(result.text, /^\{"error":"profile_(unavailable|too_large)"\}$/);
  }
});

test('closing an unread profile service does not open its manager', timeout, async () => {
  let opens = 0;
  const service = await startPageService({ profileManager: { open() { opens++; } } });
  await service.close();
  assert.equal(opens, 0);
});

test('service close waits for and closes an in-flight profile handle exactly once', timeout, async t => {
  let release, entered, closes = 0;
  const started = new Promise(resolve => { entered = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  const f = await fixture(t, { profileManager: { async open() {
    entered();
    await wait;
    return {
      view: () => ({ sources: [], nodes: [], groups: [], exits: [] }),
      close() { closes++; },
    };
  } } });
  const token = (await f.pair((await f.issue()).code)).json().token;
  const pending = f.call('/api/profile', { token }).catch(() => undefined);
  await started;
  const closing = f.service.close();
  assert.equal(closes, 0);
  release();
  await closing;
  await pending;
  assert.equal(closes, 1);
});

test('a failed profile open is retried only by a new authenticated read', timeout, async t => {
  let opens = 0;
  const f = await fixture(t, { profileManager: { open() {
    opens++;
    if (opens === 1) throw new Error('private-key-provider-detail');
    return { view: () => ({ sources: [], nodes: [], groups: [], exits: [] }), close() {} };
  } } });
  const token = (await f.pair((await f.issue()).code)).json().token;
  assert.equal((await f.call('/api/profile', { token })).status, 503);
  assert.equal(opens, 1);
  assert.equal((await f.call('/api/state', { token })).status, 200);
  assert.equal((await f.call('/api/profile')).status, 401);
  assert.equal(opens, 1);
  assert.equal((await f.call('/api/profile', { token })).status, 200);
  assert.equal(opens, 2);
});

test('real managed profile is shared by two sessions and survives service restart', timeout, async t => {
  const config = temporaryPrivateDirectory(tmpdir(), 'mps-page-profile-');
  const hosts = [];
  t.after(async () => {
    for (const host of hosts) await host.close();
    rmSync(config, { recursive: true, force: true });
  });
  async function open() {
    const host = await startProfileFixture({ configDirectory: config, port: 0 });
    hosts.push(host);
    const pair = async () => {
      const code = (await requestPagePairing(host.handoffPath)).code;
      const res = await request(host.url, '/api/pair', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      });
      return res.json().token;
    };
    return { host, pair };
  }
  const first = await open();
  assert.equal(existsSync(join(config, 'magpie-proxy-subscription', 'default')), false);
  const a = await first.pair(), b = await first.pair();
  // Real profile creation and reopening invoke several native ACL checks on
  // Windows. Keep a bounded integration deadline separate from transport tests.
  const profileRequest = (host, token) =>
    request(host.url, '/api/profile', { token, timeoutMs: 30000 });
  const before = await profileRequest(first.host, a);
  assert.equal(before.status, 200);
  assert.equal((await profileRequest(first.host, b)).text, before.text);
  const canaries = JSON.parse(readFileSync(join(config, 'page-profile-test-private.json'), 'utf8'));
  for (const value of Object.values(canaries)) assert.equal(before.text.includes(value), false);
  assert.equal(before.json().sources.length, 1);
  assert.equal(before.json().nodes.length, 1);
  assert.equal(before.json().exits.length, 1);
  await first.host.close();
  const second = await open();
  assert.equal((await request(second.host.url, '/api/profile', { token: a })).status, 401);
  const c = await second.pair();
  assert.equal((await profileRequest(second.host, c)).text, before.text);
});

test('read-only pairing cannot be promoted by the page and cannot call write routes', timeout, async t => {
  let opens = 0;
  const f = await fixture(t, { profileManager: { open() { opens++; throw new Error('must stay unopened'); } } });
  const issued = await f.issue();
  assert.equal(issued.scope, 'read');
  const promoted = await f.call('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: issued.code, scope: 'manage' }) });
  assert.equal(promoted.status, 400);
  const pairing = (await f.pair(issued.code)).json();
  assert.equal(pairing.scope, 'read');
  for (const path of ['/api/operations', '/api/operations/status']) {
    assert.equal((await f.call(path, { method: 'POST', token: pairing.token,
      headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
  }
  assert.equal(opens, 0);
});

test('manage pairing is issued only through the private CLI authority', timeout, async t => {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-page-manage-');
  const host = await startMagpiePageHost({ configDirectory: root, port: 0 });
  t.after(async () => { await host.close(); rmSync(root, { recursive: true, force: true }); });
  const code = await requestPagePairing(host.handoffPath, { scope: 'manage' });
  assert.equal(code.scope, 'manage');
  const paired = await request(host.url, '/api/pair', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code.code }) });
  assert.equal(paired.json().scope, 'manage');
  await assert.rejects(requestPagePairing(host.handoffPath, { scope: 'admin' }), /INVALID_PAIRING_SCOPE/);
  const f = await fixture(t);
  assert.equal((await f.call('/internal/pairing', { method: 'POST', token: f.service.issuer,
    origin: 'null', headers: { 'X-MPS-Pairing-Scope': 'manage' } })).status, 401);
});

test('management preflight permits exactly Authorization and Content-Type without granting writes', timeout, async t => {
  const f = await fixture(t);
  for (const path of ['/api/operations', '/api/operations/status']) {
    const response = await f.call(path, { method: 'OPTIONS', origin: 'null', headers: {
      'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'Content-Type, Authorization',
    } });
    assert.equal(response.status, 204);
    assert.equal(response.headers['access-control-allow-origin'], 'null');
    assert.equal((await f.call(path, { method: 'POST', body: '{}' })).status, 401);
    assert.equal((await f.call(path, { method: 'OPTIONS', origin: 'null', headers: {
      'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization, content-type, x-extra',
    } })).status, 403);
  }
});

test('same operation ID is applied once per running host and cannot select a different command', timeout, async t => {
  let writes = 0;
  const f = await fixture(t, { profileManager: { open() {
    return { view() {}, addSource() { writes++; return 'created-source'; }, close() {} };
  } } });
  const token = (await f.pair((await f.issue('manage')).code)).json().token;
  const data = { operation: 'a'.repeat(32), action: 'source.add',
    data: { name: 'Name', url: 'https://catalog.invalid/?token=private-canary' } };
  const call = body => f.call('/api/operations', { method: 'POST', token,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const [first, second] = await Promise.all([call(data), call(data)]);
  assert.equal(first.status, 200);
  assert.equal(second.text, first.text);
  assert.deepEqual(first.json(), { operation: data.operation, action: data.action, outcome: 'completed',
    result: { id: 'created-source' } });
  assert.equal(writes, 1);
  assert.equal(first.text.includes('private-canary'), false);
  assert.equal((await call({ ...data, data: { ...data.data, name: 'Changed' } })).status, 409);
  assert.equal(writes, 1);
  const status = await f.call('/api/operations/status', { method: 'POST', token,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation: data.operation }) });
  assert.equal(status.text, first.text);
});

test('write commands are strictly bounded and failures never echo private backend diagnostics', timeout, async t => {
  const f = await fixture(t, { profileManager: { open() {
    return { view() {}, addSource() { throw new Error('private-url-keychain-canary'); }, close() {} };
  } } });
  const token = (await f.pair((await f.issue('manage')).code)).json().token;
  for (const command of [
    { operation: 'a'.repeat(32), action: 'controlToken', data: {} },
    { operation: 'b'.repeat(32), action: 'source.add', data: { name: 'A', url: 'https://a.invalid', directory: '/private' } },
  ]) {
    assert.equal((await f.call('/api/operations', { method: 'POST', token,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) })).status, 400);
  }
  const failure = await f.call('/api/operations', { method: 'POST', token,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      operation: 'c'.repeat(32), action: 'source.add', data: { name: 'A', url: 'https://a.invalid' },
    }) });
  assert.equal(failure.json().outcome, 'failed');
  assert.equal(failure.json().error, 'OPERATION_FAILED');
  assert.equal(failure.text.includes('private-url-keychain-canary'), false);
});

test('revocation while opening a profile prevents the deferred write', timeout, async t => {
  let release, entered, writes = 0;
  const started = new Promise(resolve => { entered = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  const f = await fixture(t, { profileManager: { async open() {
    entered();
    await waiting;
    return { view() {}, addSource() { writes++; return 'should-not-write'; }, close() {} };
  } } });
  const token = (await f.pair((await f.issue('manage')).code)).json().token;
  const pending = f.call('/api/operations', { method: 'POST', token,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      operation: 'd'.repeat(32), action: 'source.add', data: { name: 'A', url: 'https://a.invalid' },
    }) });
  await started;
  assert.equal((await f.call('/api/session', { method: 'DELETE', token })).status, 200);
  release();
  assert.equal((await pending).status, 401);
  assert.equal(writes, 0);
});

test('revoking a session aborts an active refresh and its receipt is queryable without replay', timeout, async t => {
  let entered, capturedSignal, writes = 0;
  const started = new Promise(resolve => { entered = resolve; });
  const f = await fixture(t, { profileManager: { open() {
    return { view() {}, close() {}, refreshSource(_source, { signal }) {
      capturedSignal = signal;
      entered();
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
        writes++;
        reject(new Error('FETCH_CANCELLED'));
      }, { once: true }));
    } };
  } } });
  const token = (await f.pair((await f.issue('manage')).code)).json().token;
  const operation = 'e'.repeat(32);
  const pending = f.call('/api/operations', { method: 'POST', token,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation,
      action: 'source.refresh', data: { source: 'source', generation: 1 } }) });
  await started;
  const status = token => f.call('/api/operations/status', { method: 'POST', token,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation }) });
  assert.equal((await status(token)).json().outcome, 'pending');
  await f.call('/api/session', { method: 'DELETE', token });
  assert.equal((await pending).status, 401);
  assert.equal(capturedSignal.aborted, true);
  const renewed = (await f.pair((await f.issue('manage')).code)).json().token;
  assert.equal((await status(renewed)).json().error, 'FETCH_CANCELLED');
  assert.equal(writes, 1);
});

test('same command after a host restart has an unknown receipt and is never applied by status lookup', timeout, async t => {
  let writes = 0;
  const profileManager = { open() {
    return { view() {}, close() {}, addSource() { writes++; return 'source'; } };
  } };
  const operation = 'f'.repeat(32);
  const first = await fixture(t, { profileManager });
  const before = (await first.pair((await first.issue('manage')).code)).json().token;
  await first.call('/api/operations', { method: 'POST', token: before,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation,
      action: 'source.add', data: { name: 'Source', url: 'https://source.invalid' } }) });
  await first.service.close();
  const second = await fixture(t, { profileManager });
  const after = (await second.pair((await second.issue('manage')).code)).json().token;
  const receipt = await second.call('/api/operations/status', { method: 'POST', token: after,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation }) });
  assert.deepEqual(receipt.json(), { operation, outcome: 'unknown' });
  assert.equal(writes, 1);
});

test('configuration management scope cannot launch cores or change schedules', timeout, async t => {
  let opens = 0, backendOpens = 0;
  const f = await fixture(t, { profileManager: { open() { opens++; throw new Error('unopened'); } },
    backendFactory() { backendOpens++; throw new Error('unopened'); } });
  const token = (await f.pair((await f.issue('manage')).code)).json().token;
  for (const [action, data] of [
    ['exit.enable', { exit: 'e', generation: 1, confirm: true }],
    ['schedule.start', { confirm: true }],
    ['core.import', { archive: 'dGVzdA==', confirm: true }],
    ['core.download', { confirm: true }],
    ['runtime.reset', { confirm: true }],
  ]) {
    const response = await f.call('/api/operations', { method: 'POST', token,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        operation: '1'.repeat(32), action, data,
      }) });
    assert.equal(response.status, 403);
    assert.equal(response.json().error, 'operating_session_required');
  }
  assert.equal(opens, 0);
  assert.equal(backendOpens, 0);
});

test('operating scope uses one lazy optional backend and closes it before the profile', timeout, async t => {
  let opens = 0;
  const calls = [];
  const rows = { sources: [], nodes: [], groups: [], exits: [] };
  const store = { view: () => rows, close() { calls.push('close-profile'); } };
  const f = await fixture(t, { profileManager: { open() { return store; } }, backendFactory(actual) {
    assert.equal(actual, store); opens++;
    return { status: () => [], view: () => ({ safe: true }),
      execute(action, data) { calls.push(action); assert.equal(data.confirm, true); return { id: 'scheduler' }; },
      async close() { calls.push('close-backend'); } };
  } });
  assert.equal(opens, 0);
  const token = (await f.pair((await f.issue('operate')).code)).json().token;
  const profile = await f.call('/api/profile', { token });
  assert.equal(profile.json().runtimeObserved, true);
  assert.deepEqual(profile.json().backend, { safe: true });
  const response = await f.call('/api/operations', { method: 'POST', token,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      operation: '2'.repeat(32), action: 'schedule.start', data: { confirm: true },
    }) });
  assert.equal(response.json().outcome, 'completed');
  assert.equal(opens, 1);
  await f.service.close();
  assert.deepEqual(calls, ['schedule.start', 'close-backend', 'close-profile']);
});

test('download acknowledges before completion, survives that response closing and polls the same receipt without replay',timeout,async t=>{
  let release,entered,signalSeen,writes=0;
  const started=new Promise(resolve=>{entered=resolve;});
  const store={view:()=>({sources:[],nodes:[],groups:[],exits:[]}),close(){}};
  t.after(()=>release?.());
  const f=await fixture(t,{profileManager:{open:()=>store},backendFactory:()=>({
    status:()=>[],view:()=>({safe:true}),close(){},
    execute(action,_data,signal){
      assert.equal(action,'core.download');writes++;signalSeen=signal;entered();
      return new Promise(resolve=>{release=()=>resolve({id:'artifact'});});
    },
  })});
  const token=(await f.pair((await f.issue('operate')).code)).json().token;
  const command={operation:'d'.repeat(32),action:'core.download',data:{confirm:true}};
  const submit=()=>f.call('/api/operations',{method:'POST',token,headers:{'Content-Type':'application/json'},body:JSON.stringify(command)});
  const first=await submit();assert.equal(first.status,202);assert.equal(first.json().outcome,'pending');
  await started;assert.equal(signalSeen.aborted,false);
  const poll=()=>f.call('/api/operations/status',{method:'POST',token,headers:{'Content-Type':'application/json'},
    body:JSON.stringify({operation:command.operation})});
  assert.equal((await poll()).json().outcome,'pending');
  assert.equal((await submit()).status,202);assert.equal(writes,1);assert.equal(signalSeen.aborted,false);
  release();
  let result;
  for(let count=0;count<20;count++){
    result=(await poll()).json();if(result.outcome!=='pending')break;
  }
  assert.equal(result.outcome,'completed');assert.deepEqual(result.result,{id:'artifact'});
  assert.equal(writes,1);assert.equal(signalSeen.aborted,false);
});

test('node batch receipts expose incremental results and only the owning operating session can stop them',timeout,async t=>{
  let publish, signalSeen, release, calls=0;
  const entered=new Promise(resolve=>{release=resolve;});
  const row={id:'node/s/1/n',status:'passed',latencyMs:72,checkedAt:123,error:null};
  const store={view:()=>({sources:[],nodes:[],groups:[],exits:[]}),close(){}};
  const f=await fixture(t,{profileManager:{open:()=>store},backendFactory:()=>({
    status:()=>[],view:()=>({safe:true}),close(){},
    async execute(action,_data,signal,progress){
      assert.equal(action,'node.batch');calls++;signalSeen=signal;publish=progress;release();
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      return {id:'node-batch',results:[row],cancelled:true};
    },
  })});
  // This adapter has no process to clean up. Closing must remain idempotent.
  const owner=(await f.pair((await f.issue('operate')).code)).json().token;
  const other=(await f.pair((await f.issue('operate')).code)).json().token;
  const manage=(await f.pair((await f.issue('manage')).code)).json().token;
  const command={operation:'b'.repeat(32),action:'node.batch',data:{selected:[{source:'s',revision:1,node:'n'}]}};
  const call=(path,token,body)=>f.call(path,{method:'POST',token,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await call('/api/operations',owner,command)).status,202);
  await entered;publish(row);
  assert.equal(signalSeen.aborted,false);
  const first=await call('/api/operations/status',owner,{operation:command.operation,after:0});
  assert.deepEqual(first.json().progress,{total:1,after:0,completed:1,results:[row]});
  assert.deepEqual((await call('/api/operations/status',owner,{operation:command.operation,after:1})).json().progress.results,[]);
  assert.equal((await call('/api/operations/status',owner,{operation:command.operation,after:2})).status,400);
  assert.equal((await call('/api/operations/cancel',other,{operation:command.operation})).status,403);
  assert.equal((await call('/api/operations/cancel',manage,{operation:command.operation})).status,403);
  assert.equal(signalSeen.aborted,false);
  assert.equal((await call('/api/operations',owner,command)).status,202);assert.equal(calls,1);
  await call('/api/operations/cancel',owner,{operation:command.operation});
  assert.equal(signalSeen.aborted,true);
  let result;
  for(let count=0;count<20;count++){
    result=(await call('/api/operations/status',owner,{operation:command.operation,after:1})).json();
    if(result.outcome!=='pending')break;
  }
  assert.equal(result.outcome,'completed');assert.equal(result.result.cancelled,true);assert.equal(calls,1);
});
