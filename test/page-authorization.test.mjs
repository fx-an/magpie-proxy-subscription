import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { createPageAuthorization, AUTH_ACCESS_TTL, AUTH_DOCUMENT_TTL, AUTH_REMEMBER_TTL } from '../plugin/src/page-authorization.mjs';
import { openAuthorizationStore } from '../plugin/src/page-auth-store.mjs';

const password = 'synthetic-management-password-9283';
const timeout = { timeout: 120000 };
function fixture(t) {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-page-auth-'), keys = new Map();
  let now = 1000000, reads = 0, creates = 0;
  const provider = { async read(id) { reads++; return keys.has(id) ? Buffer.from(keys.get(id)) : null; },
    async create(id, value) { creates++; if (keys.has(id)) throw new Error('exists'); keys.set(id, Buffer.from(value)); } };
  const managers = [];
  const open = () => {
    const auth = createPageAuthorization({ root, provider, now: () => now }); managers.push(auth); return auth;
  };
  t.after(async () => { for (const auth of managers) await auth.close(); rmSync(root, { recursive: true, force: true }); });
  return { root, keys, provider, open, advance(ms) { now += ms; }, stats() { return { reads, creates }; } };
}
async function initialized(t) {
  const f = fixture(t), auth = f.open(), setup = auth.issueSetup();
  await auth.initialize(setup.code, password);
  return { ...f, auth };
}

test('public authorization status and issuing setup stay free of credential access', timeout, async t => {
  const f = fixture(t), auth = f.open();
  assert.deepEqual(auth.status(), { initialized: false });
  assert.deepEqual(auth.presentation(), { openInBrowser: false });
  const ticket = auth.issueSetup();
  assert.match(ticket.code, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(f.stats(), { reads: 0, creates: 0 });
  await assert.rejects(auth.initialize('x'.repeat(43), password), /invalid_setup/);
  assert.deepEqual(f.stats(), { reads: 0, creates: 0 });
});

test('setup is bounded, one-time and cannot be reused or reissued after initialization', timeout, async t => {
  const f = fixture(t), auth = f.open();
  let ticket = auth.issueSetup();
  await assert.rejects(auth.initialize(ticket.code, ''), /password_requirements/);
  f.advance(120000);
  await assert.rejects(auth.initialize(ticket.code, password), /invalid_setup/);
  ticket = auth.issueSetup();
  const result = await Promise.allSettled([auth.initialize(ticket.code, password), auth.initialize(ticket.code, password)]);
  assert.equal(result.filter(value => value.status === 'fulfilled').length, 1);
  assert.deepEqual(auth.status(), { initialized: true });
  assert.throws(() => auth.issueSetup(), /already_initialized/);
  await assert.rejects(auth.initialize(ticket.code, password), /invalid_setup/);
});

test('passwords have no minimum length or composition requirement and preserve exact input', timeout, async t => {
  for (const value of ['1', 'a', '中', ' a ', 'a'.repeat(1024)]) {
    const f = fixture(t), auth = f.open();
    await auth.initialize(auth.issueSetup().code, value);
    await assert.rejects(auth.login(`${value}x`, 'embedded'), /invalid_login/);
    const embedded = await auth.login(value, 'embedded');
    const browser = await auth.login(value, 'browser');
    assert.equal((await auth.authenticate(embedded.token, 'embedded')).id, embedded.id);
    assert.equal((await auth.authenticate(browser.renewal, 'browser')).id, browser.id);
    await auth.close();
    const reopened = f.open();
    assert.equal((await reopened.login(value, 'embedded')).transport, 'embedded');
  }
});

test('empty, non-string, oversized and null-byte passwords are rejected before saving credentials', timeout, async t => {
  const f = fixture(t), auth = f.open();
  const ticket = auth.issueSetup();
  for (const value of ['', null, undefined, 123, 'a\u0000b', 'a'.repeat(1025), '中'.repeat(342)])
    await assert.rejects(auth.initialize(ticket.code, value), /password_requirements/);
  assert.deepEqual(f.stats(), { reads: 0, creates: 0 });
  assert.deepEqual(auth.status(), { initialized: false });
  await auth.initialize(ticket.code, '1');
  assert.equal((await auth.login('1', 'embedded')).transport, 'embedded');
});

test('password is Argon2id and disk contains no plaintext password, sessions or account keys', timeout, async t => {
  const f = await initialized(t);
  const login = await f.auth.login(password, 'embedded');
  const bytes = readFileSync(join(f.root, 'authorization', 'authorization.sqlite')).toString('latin1');
  for (const value of [password, login.token, login.renewal, 'argon2id']) assert.equal(bytes.includes(value), false);
  const db = await openAuthorizationStore({ root: f.root, provider: f.provider });
  assert.match(db.read().password, /^\$argon2id\$/);
  assert.deepEqual(db.read().capabilities, ['profile.manage', 'profile.read', 'runtime.operate']);
  db.close();
});

test('password checks have bounded attempts without revoking an existing legitimate session', timeout, async t => {
  const f = await initialized(t);
  const session = await f.auth.login(password, 'embedded');
  for (let i = 0; i < 5; i++) await assert.rejects(f.auth.login('wrong-password-1234', 'embedded'), /invalid_login/);
  await assert.rejects(f.auth.login(password, 'embedded'), /login_rate_limit/);
  assert.equal((await f.auth.authenticate(session.token, 'embedded')).id, session.id);
  f.advance(60000);
  assert.equal((await f.auth.login(password, 'embedded')).transport, 'embedded');
});

test('embedded access is short-lived, renewal crosses restart and absolute expiry is enforced', timeout, async t => {
  const f = await initialized(t);
  const first = await f.auth.login(password, 'embedded');
  assert.equal((await f.auth.authenticate(first.token, 'embedded')).id, first.id);
  f.advance(AUTH_ACCESS_TTL);
  await assert.rejects(f.auth.authenticate(first.token, 'embedded'), /unauthorized/);
  const next = await f.auth.renew(first.renewal);
  assert.notEqual(next.token, first.token);
  assert.equal(next.id, first.id);
  assert.equal(next.expires, first.expires);
  await f.auth.close();
  const reopened = f.open();
  await assert.rejects(reopened.authenticate(next.token, 'embedded'), /unauthorized/);
  const resumed = await reopened.renew(first.renewal);
  assert.equal(resumed.id, first.id);
  f.advance(AUTH_DOCUMENT_TTL);
  await assert.rejects(reopened.renew(first.renewal), /unauthorized/);
});

test('browser and embedded credentials cannot cross transports and CSRF is checked', timeout, async t => {
  const f = await initialized(t);
  const embedded = await f.auth.login(password, 'embedded');
  const browser = await f.auth.login(password, 'browser', true);
  assert.equal(browser.expires - embedded.expires, AUTH_REMEMBER_TTL - AUTH_DOCUMENT_TTL);
  assert.equal((await f.auth.authenticate(browser.renewal, 'browser', browser.csrf)).id, browser.id);
  await assert.rejects(f.auth.authenticate(browser.renewal, 'browser', 'x'.repeat(43)), /invalid_csrf/);
  await assert.rejects(f.auth.authenticate(embedded.renewal, 'browser'), /unauthorized/);
  await assert.rejects(f.auth.authenticate(browser.renewal, 'embedded'), /unauthorized/);
  await assert.rejects(f.auth.renew(browser.renewal), /unauthorized/);
  await assert.rejects(f.auth.login(password, 'embedded', true), /invalid_login/);
});

test('presentation is saved only by an authenticated session, shared after reopen, logout isolates sessions', timeout, async t => {
  const f = await initialized(t);
  const first = await f.auth.login(password, 'embedded');
  const second = await f.auth.login(password, 'browser');
  await assert.rejects(f.auth.preferences('unknown', true), /unauthorized/);
  await f.auth.preferences(first.id, true);
  assert.deepEqual(f.auth.presentation(), { openInBrowser: true });
  await f.auth.logout(first.id);
  await assert.rejects(f.auth.renew(first.renewal), /unauthorized/);
  await assert.rejects(f.auth.authenticate(first.token, 'embedded'), /unauthorized/);
  assert.equal((await f.auth.authenticate(second.renewal, 'browser', second.csrf)).id, second.id);
  await f.auth.close();
  const reopened = f.open();
  assert.deepEqual(reopened.presentation(), { openInBrowser: true });
  await reopened.authenticate(second.renewal, 'browser');
  assert.deepEqual(reopened.presentation(), { openInBrowser: true });
});

test('unavailable system credentials never cause a new key or anonymous fallback', timeout, async t => {
  const f = await initialized(t);
  await f.auth.close(); f.keys.clear();
  const reopened = f.open();
  await assert.rejects(reopened.login(password, 'embedded'), /authorization_unavailable/);
  assert.deepEqual(reopened.status(), { initialized: true });
  assert.equal(f.stats().creates, 1);
});

test('unsafe reference and database permissions are rejected on reopen', timeout, async t => {
  const f = await initialized(t); await f.auth.close();
  if (process.platform !== 'win32') {
    const ref = join(f.root, 'authorization', 'key.ref'); chmodSync(ref, 0o644);
    await assert.rejects(f.open().login(password, 'embedded'), /authorization_unavailable/);
    chmodSync(ref, 0o600);
  }
  writeFileSync(join(f.root, 'authorization', 'key.ref'), '../../foreign');
  await assert.rejects(f.open().login(password, 'embedded'), /authorization_unavailable/);
});

test('private password recovery invalidates every session while keeping authorized capabilities', timeout, async t => {
  const f = await initialized(t), embedded = await f.auth.login(password, 'embedded'), browser = await f.auth.login(password, 'browser', true);
  const recovery = f.auth.issueSetup(['profile.read'], true);
  const next = '2';
  await f.auth.initialize(recovery.code, next);
  await assert.rejects(f.auth.renew(embedded.renewal), /unauthorized/);
  await assert.rejects(f.auth.authenticate(browser.renewal, 'browser'), /unauthorized/);
  await assert.rejects(f.auth.login(password, 'embedded'), /invalid_login/);
  assert.deepEqual((await f.auth.login(next, 'embedded')).capabilities, embedded.capabilities);
});

test('global logout rechecks password and revokes both transports', timeout, async t => {
  const f = await initialized(t), embedded = await f.auth.login(password, 'embedded'), browser = await f.auth.login(password, 'browser', true);
  await assert.rejects(f.auth.logoutAll(embedded.id, 'wrong-password-1234'), /invalid_login/);
  assert.equal((await f.auth.authenticate(browser.renewal, 'browser')).id, browser.id);
  await f.auth.logoutAll(embedded.id, password);
  await assert.rejects(f.auth.authenticate(browser.renewal, 'browser'), /unauthorized/);
  await assert.rejects(f.auth.renew(embedded.renewal), /unauthorized/);
});
