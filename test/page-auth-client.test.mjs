// UI protocol tests use a small DOM substitute. Actual browser acceptance is separate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const source = readFileSync(new URL('../plugin/service/auth-client.js', import.meta.url), 'utf8');
const json = value => ({ ok: true, json: async () => value });
const id = 'i'.repeat(43), access = 'a'.repeat(43), renewal = 'r'.repeat(43), csrf = 'c'.repeat(43);
async function flush() { for (let i = 0; i < 40; i++) await Promise.resolve(); }
async function fixture(fetch, { browser = false, initialized = true, hello = { service: '' }, accounts } = {}) {
  const elements = new Map(), handlers = new Map(), sent = [], timers = new Map();
  let timer = 0, context;
  function element() { return { hidden: false, disabled: false, checked: false, value: '', textContent: '', handlers: new Map(),
    focus() {}, addEventListener(type, fn) { this.handlers.set(type, fn); }, trigger(type, event) { return this.handlers.get(type)?.(event); } }; }
  const get = name => { if (!elements.has(name)) elements.set(name, element()); return elements.get(name); };
  const parent = { postMessage(message) {
    sent.push(message);
    queueMicrotask(() => handlers.get('message')?.({ source: parent,
      data: { magpie: 1, id: message.id, result: message.method === 'hello' ? hello : { ok: true } } }));
  } };
  context = { document: { body: { dataset: browser ? { transport: 'browser' } : {} }, getElementById: get },
    parent, URL, Object, Error, AbortController, Date, queueMicrotask,
    addEventListener(type, fn) { handlers.set(type, fn); },
    location: { href: `http://127.0.0.1:3477/${browser ? 'browser/' : ''}`, hash: '', pathname: browser ? '/browser/' : '/' },
    history: { replaceState() {} },
    setTimeout(fn) { timers.set(++timer, fn); return timer; }, clearTimeout(id) { timers.delete(id); },
    fetch: async (path, options) => {
      if (path === 'api/auth/accounts' && !accounts) return json({ available: false, connected: false, pending: false, state: 'disconnected' });
      if (path === 'api/auth/status') return json({ enabled: true, initialized, openInBrowser: false });
      return fetch(path, options);
    } };
  runInNewContext(source, context);
  await flush();
  return { get, sent, api: context.mpsAuthorization, timers, context,
    async login() { get('auth-password').value = 'synthetic-client-password'; await get('auth-login').trigger('click'); await flush(); } };
}
const embedded = () => ({ id, transport: 'embedded', token: access, renewal, accessExpires: Date.now() + 300000,
  expires: Date.now() + 86400000, openInBrowser: false, capabilities: ['profile.read', 'profile.manage', 'runtime.operate'] });
const browserSession = () => ({ id, transport: 'browser', csrf, expires: Date.now() + 86400000,
  openInBrowser: false, capabilities: ['profile.read', 'profile.manage'] });

test('embedded login clears password and injects actual Bearer without browser cookies', async () => {
  let f, observed;
  f = await fixture(async (path, options) => {
    if (path === 'api/auth/login') { observed = options; assert.equal(f.get('auth-password').value, ''); return json(embedded()); }
    throw new Error('unexpected');
  });
  let event; f.api.onChange(value => { event = value; });
  await f.login();
  assert.equal(event.id, id); assert.equal(f.api.active, true);
  const options = await f.api.options('api/operations', { method: 'POST', headers: { Authorization: `Bearer ${id}` } });
  assert.equal(options.headers.Authorization, `Bearer ${access}`);
  assert.equal(options.credentials, 'omit'); assert.equal(observed.credentials, 'omit');
  assert.equal(f.get('password-panel').hidden, true);
});

test('browser restores cookie session, uses CSRF and never exposes a renewal token to application headers', async () => {
  const f = await fixture(async path => { assert.equal(path, 'api/auth/session'); return json(browserSession()); }, { browser: true });
  assert.equal(f.api.active, true); assert.equal(f.get('remember-choice').hidden, true);
  const options = await f.api.options('api/operations', { method: 'POST', headers: { Authorization: `Bearer ${id}` } });
  assert.equal(options.headers.Authorization, undefined); assert.equal(options.headers['X-MPS-CSRF'], csrf);
  assert.equal(options.credentials, 'same-origin');
});

test('remember checkbox applies only to browser login and is sent explicitly', async () => {
  const bodies = [];
  const f = await fixture(async (path, options) => {
    if (path === 'api/auth/session') return { ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) };
    bodies.push(JSON.parse(options.body)); return json(browserSession());
  }, { browser: true });
  f.get('auth-remember').checked = true;
  await f.login();
  assert.equal(bodies[0].remember, true);
  assert.equal(f.get('auth-password').value, '');
});

test('opening mode is temporary before login, then persists through an authenticated request', async () => {
  const calls = [];
  const f = await fixture(async (path, options) => {
    calls.push({ path, options });
    if (path === 'api/auth/login') return json(embedded());
    assert.equal(path, 'api/auth/preferences');
    assert.equal(options.headers.Authorization, `Bearer ${access}`);
    return json(JSON.parse(options.body));
  });
  f.get('open-in-browser').checked = true;
  await f.get('open-in-browser').trigger('change');
  assert.equal(calls.length, 0);
  await f.login();
  assert.equal(calls[1].path, 'api/auth/preferences');
  assert.equal(JSON.parse(calls[1].options.body).openInBrowser, true);
});

test('browser opening sends official bridge request on click with a fixed loopback target and no credentials', async () => {
  const f = await fixture(async () => { throw new Error('unexpected'); });
  f.get('browser-fallback').hidden = false;
  f.get('browser-address').textContent = 'old fallback';
  f.get('open-in-browser').checked = true;
  f.get('open-management').trigger('click');
  const sent = f.sent.at(-1);
  assert.equal(sent.method, 'url.open');
  assert.equal(sent.params.url, 'http://127.0.0.1:3477/browser/#prefer-browser');
  assert.equal(JSON.stringify(sent).includes(access), false);
  await flush();
  assert.equal(f.get('browser-fallback').hidden, true);
  assert.equal(f.get('browser-address').textContent, '');
});

test('changing the opening preference clears obsolete browser fallback details', async () => {
  const f = await fixture(async () => { throw new Error('unexpected'); });
  f.get('browser-fallback').hidden = false;
  f.get('browser-address').textContent = 'old fallback';
  await f.get('open-in-browser').trigger('change');
  assert.equal(f.get('browser-fallback').hidden, true);
  assert.equal(f.get('browser-address').textContent, '');
  assert.equal(f.get('auth-status').textContent, '');
});

test('remote Magpie Web cannot open the viewers loopback service', async () => {
  const f = await fixture(async () => { throw new Error('unexpected'); }, { hello: { service: 'https://host.invalid/_magpie/service/' } });
  assert.equal(f.get('open-in-browser').disabled, true);
  f.get('open-in-browser').checked = true; f.get('open-management').trigger('click');
  assert.equal(f.sent.some(message => message.method === 'url.open'), false);
});

test('initial password setup clears inputs before request and does not silently enable remember login', async () => {
  let f; const requests = [];
  f = await fixture(async (path, options) => {
    requests.push({ path, data: JSON.parse(options.body) });
    assert.equal(f.get('auth-setup-code').value, '');
    assert.equal(f.get('auth-setup-password').value, '');
    return json(path === 'api/auth/setup' ? { initialized: true } : embedded());
  }, { initialized: false });
  assert.equal(f.get('password-panel').hidden, true);
  f.get('auth-setup-code').value = 's'.repeat(43);
  f.get('auth-setup-password').value = f.get('auth-password-confirm').value = 'synthetic-setup-password';
  await f.get('auth-setup').trigger('click');
  assert.equal(requests[0].path, 'api/auth/setup'); assert.equal(requests[1].data.remember, false);
});

test('successful logout clears in-memory credentials, failed logout discloses uncertainty', async () => {
  let failed = false;
  const f = await fixture(async path => {
    if (path === 'api/auth/login') return json(embedded());
    assert.equal(path, 'api/session');
    if (failed) throw new Error('offline');
    return json({ disconnected: true });
  });
  await f.login(); await f.api.logout();
  assert.equal(f.api.active, false); assert.match(f.get('auth-status').textContent, /已退出当前页面/);
  await f.login(); failed = true; await f.api.logout();
  assert.equal(f.api.active, false); assert.match(f.get('auth-status').textContent, /尚未确认/);
});

test('embedded access renewal updates wire credentials while keeping the business session identity stable', async () => {
  let renewals = 0;
  const f = await fixture(async path => {
    if (path === 'api/auth/login') return json({ ...embedded(), accessExpires: Date.now() + 1000 });
    assert.equal(path, 'api/auth/renew'); renewals++;
    return json({ ...embedded(), token: 'n'.repeat(43) });
  });
  let events = 0; f.api.onChange(() => events++);
  await f.login();
  const [first, second] = await Promise.all([f.api.options('api/state'), f.api.options('api/profile')]);
  assert.equal(renewals, 1); assert.equal(events, 1);
  assert.equal(first.headers.Authorization, `Bearer ${'n'.repeat(43)}`);
  assert.equal(second.headers.Authorization, first.headers.Authorization);
});

test('account wizard requires fresh consent, clears its password and refreshes the same session capabilities', async () => {
  let connected = false, writes = 0, f;
  const identity = () => ({ ...embedded(), capabilities: [...embedded().capabilities, ...(connected ? ['accounts.bind'] : [])] });
  f = await fixture(async (path, options) => {
    if (path === 'api/auth/login' || path === 'api/auth/session') return json(identity());
    if (path === 'api/auth/accounts') return json({ available: true, connected, pending: false, state: connected ? 'connected' : 'disconnected' });
    assert.equal(path, 'api/auth/accounts/connect'); writes++;
    assert.equal(f.get('account-auth-password').value, '');
    assert.deepEqual(JSON.parse(options.body), { password: 'synthetic-account-password', confirm: true });
    connected = true; return json({ connected: true });
  }, { accounts: true });
  await f.login(); assert.equal(f.get('accounts-connection').hidden, false);
  f.get('account-auth-password').value = 'synthetic-account-password';
  await f.get('account-auth-connect').trigger('click'); assert.equal(writes, 0);
  f.get('account-auth-password').value = 'synthetic-account-password'; f.get('account-auth-confirm').checked = true;
  let update; f.api.onChange(value => { update = value; });
  await f.get('account-auth-connect').trigger('click');
  assert.equal(writes, 1); assert.equal(update.id, id); assert(update.capabilities.includes('accounts.bind'));
  assert.equal(f.get('account-auth-connect').hidden, true); assert.equal(f.get('account-auth-disconnect').hidden, false);
  assert.equal(f.get('account-auth-confirm').checked, false);
});

test('lost account connection response reads pending status and never retries the creation automatically', async () => {
  let pending = false, writes = 0;
  const f = await fixture(async path => {
    if (path === 'api/auth/login' || path === 'api/auth/session') return json(embedded());
    if (path === 'api/auth/accounts') return json({ available: true, connected: false, pending, state: pending ? 'pending' : 'disconnected' });
    assert.equal(path, 'api/auth/accounts/connect'); writes++; pending = true; throw new Error('lost response');
  }, { accounts: true });
  await f.login(); f.get('account-auth-password').value = 'synthetic-account-password'; f.get('account-auth-confirm').checked = true;
  await f.get('account-auth-connect').trigger('click'); await flush();
  assert.equal(writes, 1); assert.equal(f.get('account-auth-connect').hidden, true);
  assert.equal(f.get('account-auth-reconcile').hidden, false); assert.equal(f.get('account-auth-clear').hidden, false);
  assert.equal(f.get('account-auth-password').value, '');
  await f.get('account-auth-refresh').trigger('click'); assert.equal(writes, 1);
});

test('refresh propagates account capability changes from another page without changing this page login', async () => {
  let connected = false, last;
  const f = await fixture(async path => {
    if (path === 'api/auth/accounts') return json({ available: true, connected, pending: false, state: connected ? 'connected' : 'disconnected' });
    return json({ ...embedded(), accountGeneration: connected ? 1 : 2,
      capabilities: [...embedded().capabilities, ...(connected ? ['accounts.bind'] : [])] });
  }, { accounts: true });
  await f.login(); f.api.onChange(value => { last = value; });
  connected = true; await f.get('account-auth-refresh').trigger('click');
  assert.equal(last.id, id); assert(last.capabilities.includes('accounts.bind'));
  connected = false; await f.get('account-auth-refresh').trigger('click');
  assert.equal(last.id, id); assert(!last.capabilities.includes('accounts.bind'));
  assert.equal(f.api.active, true);
});
