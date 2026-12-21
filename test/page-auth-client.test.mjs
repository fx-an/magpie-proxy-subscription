// UI protocol tests use a small DOM substitute. Actual browser acceptance is separate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const source = readFileSync(new URL('../plugin/service/auth-client.js', import.meta.url), 'utf8');
const json = value => ({ ok: true, json: async () => value });
const id = 'i'.repeat(43), access = 'a'.repeat(43), renewal = 'r'.repeat(43), csrf = 'c'.repeat(43);
async function flush() { for (let i = 0; i < 40; i++) await Promise.resolve(); }
async function fixture(fetch, { browser = false, passwordless = true, hello = { service: '' }, accounts, statusFailure = false } = {}) {
  const elements = new Map(), handlers = new Map(), sent = [], timers = new Map();
  let timer = 0, context, removedTicket = false, reloads = 0;
  const calls = []; const ticket = 't'.repeat(43), themeProperties = new Map(), style = {
    setProperty(name,value) { themeProperties.set(name,value); },
    removeProperty(name) { themeProperties.delete(name); },
  };
  function element() { return { hidden: false, disabled: false, checked: false, value: '', textContent: '', handlers: new Map(),
    focus() {}, addEventListener(type, fn) { this.handlers.set(type, fn); }, trigger(type, event) { return this.handlers.get(type)?.(event); } }; }
  const get = name => { if (!elements.has(name)) elements.set(name, element()); return elements.get(name); };
  const parent = { postMessage(message) {
    sent.push(message);
    queueMicrotask(() => handlers.get('message')?.({ source: parent,
      data: { magpie: 1, id: message.id, result: message.method === 'hello' ? hello : { ok: true } } }));
  } };
  context = { document: { documentElement: { style }, body: { dataset: browser ? { transport: 'browser' } : {} }, getElementById: get,
      querySelector(selector) { assert.equal(selector, 'meta[name="mps-page-ticket"]'); return { content: ticket, remove() { removedTicket = true; } }; } },
    parent, URL, Object, Error, AbortController, Date, queueMicrotask, CSS: { supports: (kind,value) => kind === 'color' && /^(#[\da-f]{3,8}|(?:rgb|var|url)\(.+\))$/i.test(value) },
    addEventListener(type, fn) { handlers.set(type, fn); },
    location: { href: `http://127.0.0.1:3477/${browser ? 'browser/' : ''}`, hash: '', pathname: browser ? '/browser/' : '/', reload() { reloads++; } },
    history: { replaceState() {} },
    setTimeout(fn) { timers.set(++timer, fn); return timer; }, clearTimeout(id) { timers.delete(id); },
    fetch: async (path, options) => {
      calls.push({path, options});
      if (path === 'api/auth/accounts' && !accounts) return json({ available: false, connected: false, pending: false, state: 'disconnected' });
      if (path === 'api/auth/status' && statusFailure) throw new Error('offline');
      if (path === 'api/auth/status') return json({ enabled: true, passwordless, openInBrowser: false });
      return fetch(path, options);
    } };
  runInNewContext(source, context);
  await flush();
  return { get, sent, api: context.mpsAuthorization, timers, context, calls, style, themeProperties,
    message(data, source=parent) { handlers.get('message')?.({ source, data }); },
    get removedTicket() { return removedTicket; }, get reloads() { return reloads; }, async login() { await flush(); } };
}
const embedded = () => ({ id, transport: 'embedded', token: access, renewal, accessExpires: Date.now() + 300000,
  expires: Date.now() + 86400000, openInBrowser: false, capabilities: ['profile.read', 'profile.manage', 'runtime.operate'] });
const browserSession = () => ({ id, transport: 'browser', csrf, expires: Date.now() + 86400000,
  openInBrowser: false, capabilities: ['profile.read', 'profile.manage'] });

test('embedded document consumes its ticket once, removes it from the DOM and uses Bearer without cookies', async () => {
  let observed;
  const f = await fixture(async (path, options) => {
    assert.equal(path, 'api/auth/open'); observed = options;
    assert.deepEqual(JSON.parse(options.body), { ticket: 't'.repeat(43) }); return json(embedded());
  });
  let event; f.api.onChange(value => { event = value; });
  assert.equal(event.id, id); assert.equal(f.api.active, true); assert.equal(f.removedTicket, true);
  const options = await f.api.options('api/operations', { method: 'POST', headers: { Authorization: `Bearer ${id}` } });
  assert.equal(options.headers.Authorization, `Bearer ${access}`);
  assert.equal(options.credentials, 'omit'); assert.equal(observed.credentials, 'omit');
  assert.equal(f.get('auth-reconnect').hidden, true);
  assert.equal(f.calls.filter(call => call.path === 'api/auth/open').length, 1);
  assert(!f.calls.some(call => /login|setup/.test(call.path)));
});

test('embedded page follows the host initial theme and subsequent theme changes through colour tokens only', async () => {
  const f = await fixture(async () => json(embedded()), { hello: { service:'',dark:true,
    tokens:{bg:'#19191d',card:'#222226',fg:'#eee',accent:'#a5b4fc','accent-fg':'#14142a',font:'url(https://outside.invalid)'} } });
  assert.equal(f.style.colorScheme,'dark');assert.equal(f.themeProperties.get('--page'),'#19191d');
  assert.equal(f.themeProperties.get('--accent'),'#a5b4fc');assert.equal(f.themeProperties.has('--font'),false);
  f.message({magpie:1,event:'theme',data:{dark:false,tokens:{bg:'#f4f4f6',accent:'#4f46e5'}}});
  assert.equal(f.style.colorScheme,'light');assert.equal(f.themeProperties.get('--page'),'#f4f4f6');
  assert.equal(f.themeProperties.has('--surface'),false);
  f.message({magpie:1,event:'theme',data:{dark:true,tokens:{bg:'#000'}}},{});
  assert.equal(f.style.colorScheme,'light');assert.equal(f.themeProperties.get('--page'),'#f4f4f6');
  f.message({magpie:1,event:'theme',data:{dark:true,tokens:{bg:'url(https://outside.invalid)',card:'var(--foreign)'}}});
  assert.equal(f.themeProperties.has('--page'),false);assert.equal(f.themeProperties.has('--surface'),false);
});

test('standalone browser ignores host theme messages and keeps system appearance', async () => {
  const f = await fixture(async () => json(browserSession()), {browser:true});
  f.message({magpie:1,event:'theme',data:{dark:true,tokens:{bg:'#000'}}});
  assert.equal(f.style.colorScheme,undefined);assert.equal(f.themeProperties.size,0);
});

test('browser restores cookie session and uses CSRF without exposing renewal credentials', async () => {
  const f = await fixture(async path => { assert.equal(path, 'api/auth/session'); return json(browserSession()); }, { browser: true });
  assert.equal(f.api.active, true);
  const options = await f.api.options('api/operations', { method: 'POST', headers: { Authorization: `Bearer ${id}` } });
  assert.equal(options.headers.Authorization, undefined); assert.equal(options.headers['X-MPS-CSRF'], csrf);
  assert.equal(options.credentials, 'same-origin');
  assert(!f.calls.some(call => call.path === 'api/auth/open'));
});

test('browser without a cookie opens with its document ticket and no password or remember option', async () => {
  const bodies = [];
  const f = await fixture(async (path, options) => {
    if (path === 'api/auth/session') return { ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) };
    assert.equal(path, 'api/auth/open'); bodies.push(JSON.parse(options.body)); return json(browserSession());
  }, { browser: true });
  assert.equal(f.api.active, true); assert.deepEqual(bodies, [{ ticket: 't'.repeat(43) }]);
});

test('opening preference persists through an authenticated request', async () => {
  const calls = [];
  const f = await fixture(async (path, options) => {
    if (path === 'api/auth/open') return json(embedded());
    calls.push({ path, options }); assert.equal(path, 'api/auth/preferences');
    assert.equal(options.headers.Authorization, `Bearer ${access}`); return json(JSON.parse(options.body));
  });
  f.get('open-in-browser').checked = true; await f.get('open-in-browser').trigger('change');
  assert.equal(calls.length, 1); assert.deepEqual(JSON.parse(calls[0].options.body), { openInBrowser: true });
});

test('browser opening sends official bridge request on click with a fixed loopback target and no credentials', async () => {
  const f = await fixture(async (path, options) => json(path === 'api/auth/open' ? embedded() : JSON.parse(options.body)));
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
  const f = await fixture(async (path, options) => json(path === 'api/auth/open' ? embedded() : JSON.parse(options.body)));
  f.get('browser-fallback').hidden = false;
  f.get('browser-address').textContent = 'old fallback';
  await f.get('open-in-browser').trigger('change');
  assert.equal(f.get('browser-fallback').hidden, true);
  assert.equal(f.get('browser-address').textContent, '');
  assert.match(f.get('auth-status').textContent, /打开方式已保存/);
});

test('remote Magpie Web cannot open the viewers loopback service', async () => {
  const f = await fixture(async () => json(embedded()), { hello: { service: 'https://host.invalid/_magpie/service/' } });
  assert.equal(f.get('open-in-browser').disabled, true);
  f.get('open-in-browser').checked = true; f.get('open-management').trigger('click');
  assert.equal(f.sent.some(message => message.method === 'url.open'), false);
});

test('unavailable automatic connection offers explicit reload without retrying the ticket', async () => {
  let writes = 0;
  const f = await fixture(async () => { writes++; throw new Error('offline'); });
  assert.equal(f.api.active, false); assert.equal(writes, 1);
  assert.match(f.get('auth-status').textContent, /连接未完成/);
  await f.get('auth-reconnect').trigger('click'); assert.equal(f.reloads, 1); assert.equal(writes, 1);
});

test('legacy service keeps the advanced pairing form without resurrecting password inputs', async () => {
  const f = await fixture(async () => { throw new Error('unexpected'); }, { passwordless: false });
  assert.equal(f.get('authorization-panel').hidden, true); assert.equal(f.get('legacy-pairing').hidden, false);
});

test('successful logout clears in-memory credentials, failed logout discloses uncertainty', async () => {
  let failed = false;
  const f = await fixture(async path => {
    if (path === 'api/auth/open') return json(embedded());
    assert.equal(path, 'api/session');
    if (failed) throw new Error('offline');
    return json({ disconnected: true });
  });
  await f.login(); await f.api.logout();
  assert.equal(f.api.active, false); assert.match(f.get('auth-status').textContent, /已断开当前页面/);
  failed = true; await f.api.logout();
  assert.equal(f.api.active, false); assert.match(f.get('auth-status').textContent, /尚未确认/);
});

test('embedded access renewal updates wire credentials while keeping the business session identity stable', async () => {
  let renewals = 0;
  const f = await fixture(async path => {
    if (path === 'api/auth/open') return json({ ...embedded(), accessExpires: Date.now() + 1000 });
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

test('account wizard requires fresh consent and refreshes the same session capabilities without a password', async () => {
  let connected = false, writes = 0, f;
  const identity = () => ({ ...embedded(), capabilities: [...embedded().capabilities, ...(connected ? ['accounts.bind'] : [])] });
  f = await fixture(async (path, options) => {
    if (path === 'api/auth/open' || path === 'api/auth/session') return json(identity());
    if (path === 'api/auth/accounts') return json({ available: true, connected, pending: false, state: connected ? 'connected' : 'disconnected' });
    assert.equal(path, 'api/auth/accounts/connect'); writes++;
    assert.deepEqual(JSON.parse(options.body), { confirm: true });
    connected = true; return json({ connected: true });
  }, { accounts: true });
  await f.login(); assert.equal(f.get('accounts-connection').hidden, false);
  await f.get('account-auth-connect').trigger('click'); assert.equal(writes, 0);
  f.get('account-auth-confirm').checked = true;
  let update; f.api.onChange(value => { update = value; });
  await f.get('account-auth-connect').trigger('click');
  assert.equal(writes, 1); assert.equal(update.id, id); assert(update.capabilities.includes('accounts.bind'));
  assert.equal(f.get('account-auth-connect').hidden, true); assert.equal(f.get('account-auth-disconnect').hidden, false);
  assert.equal(f.get('account-auth-confirm').checked, false);
});

test('lost account connection response reads pending status and never retries the creation automatically', async () => {
  let pending = false, writes = 0;
  const f = await fixture(async path => {
    if (path === 'api/auth/open' || path === 'api/auth/session') return json(embedded());
    if (path === 'api/auth/accounts') return json({ available: true, connected: false, pending, state: pending ? 'pending' : 'disconnected' });
    assert.equal(path, 'api/auth/accounts/connect'); writes++; pending = true; throw new Error('lost response');
  }, { accounts: true });
  await f.login(); f.get('account-auth-confirm').checked = true;
  await f.get('account-auth-connect').trigger('click'); await flush();
  assert.equal(writes, 1); assert.equal(f.get('account-auth-connect').hidden, true);
  assert.equal(f.get('account-auth-reconcile').hidden, false); assert.equal(f.get('account-auth-clear').hidden, false);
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

test('disconnecting all pages requires confirmation and sends no password', async () => {
  let writes = 0;
  const f = await fixture(async (path, options) => {
    if (path === 'api/auth/open') return json(embedded());
    assert.equal(path, 'api/auth/logout-all'); writes++; assert.deepEqual(JSON.parse(options.body), {confirm:true}); return json({disconnected:true});
  });
  await f.get('auth-revoke-all').trigger('click'); assert.equal(writes, 0);
  f.get('auth-revoke-confirm').checked = true; await f.get('auth-revoke-all').trigger('click');
  assert.equal(writes, 1); assert.equal(f.api.active, false); assert.equal(f.get('auth-revoke-confirm').checked, false);
});

test('failed initial status reveals the reconnect action instead of leaving an empty hidden panel', async () => {
  const f = await fixture(async () => { throw new Error('unexpected'); }, {browser:true, statusFailure:true});
  assert.equal(f.get('authorization-panel').hidden, false); assert.equal(f.get('auth-reconnect').hidden, false);
  assert.equal(f.get('open-management').hidden, true); assert.match(f.get('auth-status').textContent, /连接未完成/);
});
