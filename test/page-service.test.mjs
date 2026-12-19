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

const timeout = { timeout: 120000 };
function request(base, path = '/', { method = 'GET', token, origin, host, headers = {}, body } = {}) {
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
    req.setTimeout(4000, () => req.destroy(new Error('TEST_REQUEST_TIMEOUT')));
    req.on('error', reject);
    req.end(body);
  });
}
async function fixture(t) {
  let time = 1000000;
  const service = await startPageService({ now: () => time });
  t.after(() => service.close());
  const call = (path, options) => request(service.url, path, options);
  const issue = async () => {
    const res = await call('/internal/pairing', { method: 'POST', token: service.issuer });
    assert.equal(res.status, 200);
    return res.json();
  };
  const pair = async code => call('/api/pair', {
    method: 'POST', origin: 'null', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  return { service, call, issue, pair, advance(ms) { time += ms; } };
}

test('default plugin initialization stays inert and all page resources are package-relative', timeout, async () => {
  assert.deepEqual(await entry.server({}, {}), {});
  const html = readFileSync(new URL('../plugin/page/index.html', import.meta.url), 'utf8');
  assert.match(html, /src="_magpie\/bridge\.js"/);
  assert.match(html, /src="bootstrap\.js"/);
  assert.doesNotMatch(html, /<script\s*>/);
  const js = readFileSync(new URL('../plugin/page/bootstrap.js', import.meta.url), 'utf8');
  assert.doesNotMatch(js, /options\.set/);
});

test('public shell and assets contain no issuer or pairing/session material', timeout, async t => {
  const f = await fixture(t);
  const issued = await f.issue();
  const paired = (await f.pair(issued.code)).json();
  for (const path of ['/', '/app.js', '/style.css']) {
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

test('opaque-origin preflights permit only the three fixed credentialed operations', timeout, async t => {
  const f = await fixture(t);
  for (const [path, method, header] of [
    ['/api/pair', 'POST', 'content-type'], ['/api/state', 'GET', 'authorization'],
    ['/api/session', 'DELETE', 'authorization'],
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
  assert.match(js, /credentials: 'omit'/);
  assert.match(js, /redirect: 'error'/);
});
