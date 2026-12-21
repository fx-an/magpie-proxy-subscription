import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { createPageAuthorization, AUTH_ACCESS_TTL } from '../plugin/src/page-authorization.mjs';
import { startPageService } from '../plugin/src/page-service.mjs';
import { createMagpieProfileManager } from '../plugin/src/magpie-profile.mjs';
import { startMagpiePageHost } from '../plugin/src/page-host.mjs';
import { requestPagePairing } from '../plugin/src/page-pairing.mjs';

const timeout = { timeout: 120000 }, password = '1';
function request(base, path, { method = 'GET', headers = {}, json } = {}) {
  const url = new URL(base), data = json === undefined ? undefined : JSON.stringify(json);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: url.port, path, method,
      headers: { ...headers, ...(data === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }) } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('error', reject);
      res.on('end', () => { const text = Buffer.concat(chunks).toString(); resolve({ status: res.statusCode, headers: res.headers, text,
        json: () => JSON.parse(text) }); });
    });
    req.setTimeout(10000, () => req.destroy(new Error('test_timeout'))); req.on('error', reject); req.end(data);
  });
}
async function fixture(t, { initialize = true, openDelay = 0, accountConnector, bindingFactory } = {}) {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-auth-http-'), keys = new Map();
  const provider = { async read(id) { return keys.has(id) ? Buffer.from(keys.get(id)) : null; }, async create(id, value) { keys.set(id, Buffer.from(value)); } };
  let now = 1000000;
  const authorization = createPageAuthorization({ root, provider, now: () => now, accountConnector, canDisconnectAccounts: async () => true });
  if (initialize) await authorization.initialize(authorization.issueSetup().code, password);
  const profileManager = createMagpieProfileManager({ configDirectory: root, provider });
  const service = await startPageService({ authorization, bindingFactory, profileManager: { async open() {
    if (openDelay) await new Promise(resolve => setTimeout(resolve, openDelay));
    return profileManager.open();
  } }, now: () => now });
  t.after(async () => { await service.close(); rmSync(root, { recursive: true, force: true }); });
  const call = (path, options) => request(service.url, path, options);
  const login = async (browser = false, remember = false) => {
    const res = await call(`${browser ? '/browser' : ''}/api/auth/login`, { method: 'POST',
      headers: { Origin: browser ? service.url : 'null' }, json: { password, remember } });
    assert.equal(res.status, 200, res.text);
    return { ...res.json(), cookie: res.headers['set-cookie']?.[0]?.split(';')[0], cookieHeader: res.headers['set-cookie']?.[0] };
  };
  return { root, provider, authorization, service, call, login, advance(ms) { now += ms; } };
}
const embeddedHeaders = session => ({ Origin: 'null', Authorization: `Bearer ${session.token}` });
const browserHeaders = (f, session) => ({ Origin: f.service.url, Cookie: session.cookie, 'X-MPS-CSRF': session.csrf });
const addCommand = () => ({ operation: randomBytes(16).toString('hex'), action: 'source.add', data: { name: 'shared', url: 'https://catalog.invalid/sub' } });

test('browser document has a separate framing policy while legacy opaque page stays sandboxed', timeout, async t => {
  const f = await fixture(t);
  const embedded = await f.call('/'), browser = await f.call('/browser/');
  assert.match(embedded.headers['content-security-policy'], /sandbox allow-scripts/);
  assert.doesNotMatch(browser.headers['content-security-policy'], /sandbox/);
  assert.match(browser.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.match(browser.text, /data-transport="browser"/);
  assert.equal((await f.call('/browser/', { headers: { 'Sec-Fetch-Dest': 'iframe' } })).status, 403);
  assert.equal((await f.call('/browser/', { headers: { Origin: 'null' } })).status, 403);
});

test('private initialization CLI cannot be called by browser or anonymous HTTP', timeout, async t => {
  const f = await fixture(t, { initialize: false });
  assert.equal((await f.call('/api/auth/status')).json().initialized, false);
  assert.equal((await f.call('/internal/pairing', { method: 'POST', headers: { 'X-MPS-Pairing-Scope': 'setup' } })).status, 401);
  const issued = await f.call('/internal/pairing', { method: 'POST', headers: { Authorization: `Bearer ${f.service.issuer}`, 'X-MPS-Pairing-Scope': 'setup' } });
  assert.equal(issued.status, 200, issued.text);
  assert.equal((await f.call('/api/auth/setup', { method: 'POST', headers: { Origin: 'null' }, json: { code: issued.json().code, password } })).status, 200);
  assert.equal((await f.call('/api/auth/setup', { method: 'POST', headers: { Origin: 'null' }, json: { code: issued.json().code, password } })).status, 401);
  assert.equal((await f.call('/browser/internal/pairing', { method: 'POST', headers: { Origin: f.service.url } })).status, 404);
});

test('embedded login uses explicit access credentials and renews without exposing browser cookies', timeout, async t => {
  const f = await fixture(t), session = await f.login();
  assert.equal(session.cookie, undefined);
  assert.equal((await f.call('/api/profile', { headers: embeddedHeaders(session) })).status, 200);
  f.advance(AUTH_ACCESS_TTL);
  assert.equal((await f.call('/api/profile', { headers: embeddedHeaders(session) })).status, 401);
  const next = await f.call('/api/auth/renew', { method: 'POST', headers: { Origin: 'null' }, json: { renewal: session.renewal } });
  assert.equal(next.status, 200, next.text);
  assert.equal(next.json().id, session.id);
  assert.equal((await f.call('/api/profile', { headers: embeddedHeaders(next.json()) })).status, 200);
});

test('browser login stores only an HttpOnly cookie, requires exact Origin and CSRF for writes', timeout, async t => {
  const f = await fixture(t), session = await f.login(true, true);
  assert.equal(session.renewal, undefined);
  assert.equal(session.token, undefined);
  assert.match(session.cookieHeader, /HttpOnly; SameSite=Strict; Max-Age=2592000/);
  assert.equal((await f.call('/browser/api/profile', { headers: { Cookie: session.cookie } })).status, 200);
  const path = '/browser/api/auth/preferences', json = { openInBrowser: true };
  for (const headers of [{ Cookie: session.cookie }, { ...browserHeaders(f, session), Origin: 'null' },
    { ...browserHeaders(f, session), Origin: 'http://127.0.0.1:9' }, { Origin: f.service.url, Cookie: session.cookie },
    { ...browserHeaders(f, session), 'Sec-Fetch-Site': 'same-site' }]) {
    assert.equal((await f.call(path, { method: 'POST', headers, json })).status, 403);
  }
  assert.equal((await f.call(path, { method: 'POST', headers: browserHeaders(f, session), json })).status, 200);
  assert.equal((await f.call('/api/auth/status')).json().openInBrowser, true);
});

test('browser cookies cannot authenticate embedded endpoints, Bearer cannot authenticate browser endpoints', timeout, async t => {
  const f = await fixture(t), browser = await f.login(true), embedded = await f.login();
  assert.equal((await f.call('/api/profile', { headers: { Cookie: browser.cookie, Origin: 'null' } })).status, 401);
  assert.equal((await f.call('/browser/api/profile', { headers: { Authorization: `Bearer ${embedded.token}`, Origin: f.service.url } })).status, 401);
  assert.equal((await f.call('/api/profile', { headers: { Origin: 'null', Authorization: `Bearer authorization-${browser.id}` } })).status, 401);
  await f.call('/api/profile', { headers: embeddedHeaders(embedded) });
  assert.equal((await f.call('/api/profile', { headers: { Origin: 'null', Authorization: `Bearer authorization-${embedded.id}` } })).status, 401);
});

test('both transports share business data but cannot claim or replay another page operation', timeout, async t => {
  const f = await fixture(t), embedded = await f.login(), browser = await f.login(true);
  const command = addCommand();
  const write = await f.call('/api/operations', { method: 'POST', headers: embeddedHeaders(embedded), json: command });
  assert.equal(write.status, 200, write.text); assert.equal(write.json().outcome, 'completed');
  const view = await f.call('/browser/api/profile', { headers: { Cookie: browser.cookie } });
  assert.equal(view.json().sources.length, 1);
  for (const [path, json] of [['/browser/api/operations/status', { operation: command.operation }], ['/browser/api/operations', command]])
    assert.equal((await f.call(path, { method: 'POST', headers: browserHeaders(f, browser), json })).status, 403);
  const original = await f.call('/api/operations/status', { method: 'POST', headers: embeddedHeaders(embedded), json: { operation: command.operation } });
  assert.equal(original.json().outcome, 'completed');
});

test('password capabilities do not silently grant account management', timeout, async t => {
  const f = await fixture(t), session = await f.login();
  const command = { operation: randomBytes(16).toString('hex'), action: 'account.observe', data: { target: 'synthetic@example.invalid' } };
  assert.equal((await f.call('/api/operations', { method: 'POST', headers: embeddedHeaders(session), json: command })).status, 403);
});

test('logout revokes only this page while global logout rechecks password and clears browser cookie', timeout, async t => {
  const f = await fixture(t), embedded = await f.login(), browser = await f.login(true);
  assert.equal((await f.call('/api/session', { method: 'DELETE', headers: embeddedHeaders(embedded) })).status, 200);
  assert.equal((await f.call('/api/auth/renew', { method: 'POST', headers: { Origin: 'null' }, json: { renewal: embedded.renewal } })).status, 401);
  assert.equal((await f.call('/browser/api/auth/session', { headers: { Cookie: browser.cookie } })).status, 200);
  const logout = await f.call('/browser/api/auth/logout-all', { method: 'POST', headers: browserHeaders(f, browser), json: { password, confirm: true } });
  assert.equal(logout.status, 200, logout.text);
  assert.match(logout.headers['set-cookie'][0], /Max-Age=0/);
  assert.equal((await f.call('/browser/api/auth/session', { headers: { Cookie: browser.cookie } })).status, 401);
});

test('private host setup issuance integrates with the unchanged handoff format', timeout, async t => {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-auth-host-'), keys = new Map();
  const provider = { async read(id) { return keys.has(id) ? Buffer.from(keys.get(id)) : null; }, async create(id, value) { keys.set(id, Buffer.from(value)); } };
  const host = await startMagpiePageHost({ localAccess: false, configDirectory: root, port: 0, authorizationProvider: provider });
  t.after(async () => { await host.close(); rmSync(root, { recursive: true, force: true }); });
  const issued = await requestPagePairing(host.handoffPath, { scope: 'setup' });
  assert.equal(issued.scope, 'setup');
  const result = await request(host.url, '/api/auth/setup', { method: 'POST', json: { code: issued.code, password } });
  assert.equal(result.status, 200, result.text);
  assert.equal((await request(host.url, '/api/auth/status')).json().initialized, true);
});

test('thirty-day browser session cannot overflow the operation deadline timer', timeout, async t => {
  const f = await fixture(t, { openDelay: 35 }), browser = await f.login(true, true);
  const response = await f.call('/browser/api/operations', { method: 'POST', headers: browserHeaders(f, browser), json: addCommand() });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.json().outcome, 'completed');
});

test('account wizard requires password and confirmation and upgrades the same session without exposing credentials', timeout, async t => {
  let creates = 0, closed = 0;
  const privateKey = 'k'.repeat(43);
  const connector = { async prepare() { return { name: 'synthetic-owned', adminKey: privateKey, baseUrl: 'http://127.0.0.1:3425' }; },
    async connect(intent) { creates++; return { ...intent, id: 'synthetic-key', owned: true }; },
    async verify() { return { baseUrl: 'http://127.0.0.1:3425' }; }, async remove() {} };
  const bindingFactory = ({ adminKey }) => {
    assert.equal(adminKey, privateKey);
    return { async observe() { return { provider: 'codex', identityKey: 'synthetic', currentKind: 'inherit' }; },
      createDraft() {}, previewChange() {}, previewRestore() {}, apply() {}, reconcile() {}, release() {}, close() { closed++; } };
  };
  const f = await fixture(t, { accountConnector: connector, bindingFactory }), session = await f.login();
  for (const json of [{ password, confirm: false }, { password, confirm: true, baseUrl: 'http://evil.invalid' }])
    assert.equal((await f.call('/api/auth/accounts/connect', { method: 'POST', headers: embeddedHeaders(session), json })).status, 400);
  const connected = await f.call('/api/auth/accounts/connect', { method: 'POST', headers: embeddedHeaders(session), json: { password, confirm: true } });
  assert.equal(connected.status, 200, connected.text); assert.equal(creates, 1);
  const identity = await f.call('/api/auth/session', { headers: embeddedHeaders(session) });
  assert.equal(identity.json().capabilities.includes('accounts.bind'), true);
  assert.equal(identity.text.includes(privateKey), false);
  const command = { operation: randomBytes(16).toString('hex'), action: 'account.observe', data: { target: 'synthetic@example.invalid' } };
  const observed = await f.call('/api/operations', { method: 'POST', headers: embeddedHeaders(session), json: command });
  assert.equal(observed.status, 200, observed.text); assert.equal(observed.json().outcome, 'completed');
  assert.equal(observed.text.includes(privateKey), false);
  assert.equal((await f.call('/api/operations', { method: 'POST', headers: embeddedHeaders(session), json: addCommand() })).json().outcome, 'completed');
  assert.equal((await f.call('/api/auth/accounts/disconnect', { method: 'POST', headers: embeddedHeaders(session), json: { password, confirm: true } })).status, 200);
  assert.equal(closed, 1);
  assert.equal((await f.call('/api/operations', { method: 'POST', headers: embeddedHeaders(session), json: { ...command, operation: randomBytes(16).toString('hex') } })).status, 403);
});

test('disconnect-only profile access remains service-owned and closes exactly once', timeout, async t => {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-auth-owner-'), keys = new Map();
  const provider = { async read(id) { return keys.has(id) ? Buffer.from(keys.get(id)) : null; }, async create(id, value) { keys.set(id, Buffer.from(value)); } };
  let opens = 0, closes = 0;
  const host = await startMagpiePageHost({ localAccess: false, configDirectory: root, port: 0, authorizationProvider: provider,
    profileManager: { async open() { opens++; return { view() {}, hasBindings() { return false; }, close() { closes++; } }; } },
    accountConnector: { async prepare() { return { name: 'synthetic' }; }, async connect(intent) { return intent; }, async verify() {}, async remove() {} } });
  t.after(async () => { await host.close(); rmSync(root, { recursive: true, force: true }); });
  const ticket = await requestPagePairing(host.handoffPath, { scope: 'setup' });
  assert.equal((await request(host.url, '/api/auth/setup', { method: 'POST', json: { code: ticket.code, password } })).status, 200);
  const login = await request(host.url, '/api/auth/login', { method: 'POST', json: { password, remember: false } });
  const session = login.json(), options = { method: 'POST', headers: embeddedHeaders(session), json: { password, confirm: true } };
  assert.equal((await request(host.url, '/api/auth/accounts/connect', options)).status, 200);
  assert.equal(opens, 0);
  assert.equal((await request(host.url, '/api/auth/accounts/disconnect', options)).status, 200);
  assert.equal(opens, 1); assert.equal(closes, 0);
  await host.close(); await host.close(); assert.equal(closes, 1);
});
