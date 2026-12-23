import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createMagpieAdmin } from '../plugin/src/magpie-admin.mjs';

const proxyValue = `http://magpie:${'a'.repeat(43)}@127.0.0.1:29111`;
const provider = {
  id: 'codex', name: 'ChatGPT', chat: 'https://chatgpt.com/backend-api/codex', responses: '',
  anthropic: '', gemini: '', headers: {}, fallback: [], unlisted: false,
  noModels: false, bestInFamily: false, freeOnly: false, pinUpstream: false,
  unredacted: false, countFree: false, billing: 'plan', chosen: [],
  accountProxies: {},
  account: { agent: 'codex', logins: [
    { user: 'team-user@example.invalid · Team', agent: 'codex', token: false, accessOnly: false, paused: false, lapsed: '', active: true, on: true },
    { user: 'other@example.invalid', agent: 'codex', token: false, accessOnly: false, paused: false, lapsed: '', active: true, on: true },
  ] },
  egress: { via: 'unobserved' }, edited: 1,
};
function fixture(t, state = structuredClone(provider)) {
  const calls = [];
  const admin = createMagpieAdmin({ baseUrl: 'http://127.0.0.1:3477', adminKey: 'temporary-admin-key',
    request: async (url, options) => {
      calls.push({ url, options: structuredClone(options) });
      if (url.endsWith('/providers')) return { providers: [state] };
      if (url.endsWith('/provider/save')) {
        state = { ...state, ...options.body, accountProxies: options.body.accountProxies,
          account: state.account, chosen: [], egress: state.egress, edited: 2 };
        return { ok: true };
      }
      throw new Error('unexpected');
    } });
  t.after(() => calls.splice(0));
  return { admin, calls, state: () => state };
}

test('observe returns one normalized Codex identity and a redacted proxy value', async t => {
  const f = fixture(t);
  const observation = await f.admin.observe('TEAM-USER@EXAMPLE.INVALID · TEAM');
  assert.deepEqual(observation.identity, { state: 'unique', selectable: true });
  assert.equal(observation.identityKey, 'team-user@example.invalid · team');
  assert.deepEqual(observation.currentValue, { kind: 'inherit' });
  assert.equal(JSON.stringify(observation).includes('temporary-admin-key'), false);
  assert.equal(JSON.stringify(observation).includes('access_token'), false);
  assert.equal(f.calls[0].options.token, 'temporary-admin-key');
});

test('saveProxy rechecks fresh scope, preserves public fields, and reads back the result', async t => {
  const f = fixture(t);
  const before = await f.admin.observe('team-user@example.invalid · Team');
  const preview = f.admin.previewProxy(before, { kind: 'proxy', value: proxyValue });
  assert.notEqual(preview.expectedScope, before.currentScope);
  assert.equal(f.calls.length, 1);
  const after = await f.admin.saveProxy(before, { kind: 'proxy', value: proxyValue });
  assert.deepEqual(after.currentValue, { kind: 'proxy', value: proxyValue });
  assert.equal(after.currentScope, preview.expectedScope);
  const save = f.calls.find(call => call.url.endsWith('/provider/save'));
  assert(save);
  assert.deepEqual(save.options.body, {
    ...Object.fromEntries(['id', 'name', 'chat', 'responses', 'anthropic', 'gemini', 'headers',
      'fallback', 'unlisted', 'noModels', 'bestInFamily', 'freeOnly', 'pinUpstream',
      'unredacted', 'countFree', 'billing'].map(key => [key, provider[key]])),
    models: [],
    accountProxies: { 'team-user@example.invalid · team': proxyValue },
  });
});

test('saveProxy removes only the target mapping when restoring inherit', async t => {
  const state = structuredClone(provider);
  state.accountProxies = {
    'team-user@example.invalid · team': 'http://magpie:old@127.0.0.1:29111',
    'other@example.invalid': 'http://external:keep@127.0.0.1:29999',
  };
  const f = fixture(t, state);
  const before = await f.admin.observe('team-user@example.invalid · Team');
  await f.admin.saveProxy(before, { kind: 'inherit' });
  const save = f.calls.find(call => call.url.endsWith('/provider/save'));
  assert.deepEqual(save.options.body.accountProxies, {
    'other@example.invalid': 'http://external:keep@127.0.0.1:29999',
  });
});

test('saveProxy reads back after an error response and confirms a persisted target without replay', async t => {
  let state = structuredClone(provider);
  let writes = 0, reads = 0;
  const admin = createMagpieAdmin({ baseUrl: 'http://127.0.0.1:3477', adminKey: 'temporary-admin-key',
    request: async (url, options) => {
      if (url.endsWith('/providers')) { reads++; return { providers: [state] }; }
      if (url.endsWith('/provider/save')) {
        writes++;
        state = { ...state, ...options.body, accountProxies: options.body.accountProxies,
          account: state.account, chosen: [], egress: state.egress, edited: 2 };
        throw Object.assign(new Error('discarded server diagnostic'), { code: 'ADMIN_SAVE_REJECTED' });
      }
      throw new Error('unexpected');
    } });
  const before = await admin.observe('team-user@example.invalid · Team');
  const after = await admin.saveProxy(before,
    { kind: 'proxy', value: proxyValue });
  assert.deepEqual(after.currentValue,
    { kind: 'proxy', value: proxyValue });
  assert.equal(writes, 1);
  assert.equal(reads, 3);
});

test('malformed, ambiguous or unsupported DTOs fail closed before save', async t => {
  for (const mutate of [
    value => { value.account.logins.push({ user: 'TEAM-USER@EXAMPLE.INVALID · TEAM', agent: 'codex' }); },
    value => { value.unknownField = true; },
    value => { value.accountProxies = { 'unknown@example.invalid': 'http://x' }; },
    value => { value.chosen = ['codex/gpt-6.3-astra']; },
  ]) {
    const state = structuredClone(provider); mutate(state);
    const f = fixture(t, state);
    await assert.rejects(f.admin.observe('team-user@example.invalid · Team'), /ADMIN_/);
    assert.equal(f.calls.some(call => call.url.endsWith('/provider/save')), false);
  }
});

test('fresh read conflict blocks provider/save and authorization errors stay fixed', async t => {
  let reads = 0;
  const f = fixture(t);
  const admin = createMagpieAdmin({ baseUrl: 'http://127.0.0.1:3477', adminKey: 'temporary-admin-key',
    request: async url => {
      if (url.endsWith('/providers')) {
        reads++;
        return { providers: [{ ...structuredClone(provider),
          accountProxies: reads > 1 ? { 'team-user@example.invalid · team': 'external' } : {} }] };
      }
      throw new Error('save must not happen');
    } });
  const before = await admin.observe('team-user@example.invalid · Team');
  await assert.rejects(admin.saveProxy(before, { kind: 'proxy', value: 'http://magpie:x@127.0.0.1:29111' }), /ADMIN_READBACK_CONFLICT/);
});

test('readback refuses unrelated changes even when the target proxy matches after success or failure', async () => {
  for (const rejected of [false, true]) {
    for (const mutate of [
      state => { state.name = 'External rename'; },
      state => { state.accountProxies['other@example.invalid'] = 'http://other.invalid:8080'; },
    ]) {
      let state = structuredClone(provider), writes = 0;
      const admin = createMagpieAdmin({ baseUrl: 'http://127.0.0.1:3477', adminKey: 'test-key',
        request: async (url, options) => {
          if (url.endsWith('/providers')) return { providers: [state] };
          writes++;
          state = { ...state, ...options.body };
          mutate(state);
          if (rejected) throw Object.assign(new Error('private'), { code: 'ADMIN_SAVE_REJECTED' });
          return { ok: true };
        } });
      const before = await admin.observe('team-user@example.invalid · Team');
      await assert.rejects(admin.saveProxy(before, { kind: 'proxy', value: proxyValue }),
        /ADMIN_READBACK_CONFLICT/);
      assert.equal(writes, 1);
    }
  }
});

test('inherit restoration compares the same expected scope when Magpie omits the empty map', async () => {
  let state = structuredClone(provider);
  state.accountProxies = { 'team-user@example.invalid · team': proxyValue };
  const admin = createMagpieAdmin({ baseUrl: 'http://127.0.0.1:3477', adminKey: 'test-key',
    request: async (url, options) => {
      if (url.endsWith('/providers')) return { providers: [state] };
      state = { ...state, ...options.body };
      delete state.accountProxies;
      return { ok: true };
    } });
  const before = await admin.observe('team-user@example.invalid · Team');
  const preview = admin.previewProxy(before, { kind: 'inherit' });
  const after = await admin.saveProxy(before, { kind: 'inherit' });
  assert.equal(after.currentScope, preview.expectedScope);
  assert.deepEqual(after.currentValue, { kind: 'inherit' });
});

test('duplicate providers and explicit null proxy maps are refused', async () => {
  for (const providers of [
    [structuredClone(provider), structuredClone(provider)],
    [{ ...structuredClone(provider), accountProxies: null }],
  ]) {
    const admin = createMagpieAdmin({ baseUrl: 'http://127.0.0.1:3477', adminKey: 'test-key',
      request: async () => ({ providers }) });
    await assert.rejects(admin.observe('team-user@example.invalid · Team'), /ADMIN_UNSUPPORTED_DTO/);
  }
});

test('proxy validation rejects URL decorations, remote hosts and invalid ports before any save', async t => {
  const f = fixture(t);
  const before = await f.admin.observe('team-user@example.invalid · Team');
  for (const value of [
    `http://magpie:${'a'.repeat(43)}@evil.invalid/path/@127.0.0.1:29111`,
    `${proxyValue}/`, `${proxyValue}?x=1`, `${proxyValue}#secret`,
    proxyValue.replace(':29111', ':65536'), proxyValue.replace(':29111', ':1023'),
    proxyValue.replace('@127.0.0.1', '@localhost'), 'http://magpie:short@127.0.0.1:29111',
  ]) {
    assert.throws(() => f.admin.previewProxy(before, { kind: 'proxy', value }), /ADMIN_UNSUPPORTED_DTO/);
    await assert.rejects(f.admin.saveProxy(before, { kind: 'proxy', value }), /ADMIN_UNSUPPORTED_DTO/);
  }
  assert.equal(f.calls.some(call => call.url.endsWith('/provider/save')), false);
});

test('aborting a real loopback request closes its socket and does not leave the transport running', async t => {
  const server = createServer(() => {});
  let requestArrived;
  const arrived = new Promise(resolve => { requestArrived = resolve; });
  let closed;
  const socketClosed = new Promise(resolve => { closed = resolve; });
  server.on('request', requestArrived);
  server.on('connection', socket => socket.once('close', closed));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const controller = new AbortController();
  const admin = createMagpieAdmin({ baseUrl: `http://127.0.0.1:${server.address().port}`,
    adminKey: 'test-key' });
  const pending = admin.observe('team-user@example.invalid · Team', controller.signal);
  const rejected = assert.rejects(pending, /ADMIN_TIMEOUT/);
  await arrived;
  controller.abort();
  await rejected;
  let timer;
  try {
    await Promise.race([socketClosed, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('request socket did not close')), 3000);
    })]);
  } finally { clearTimeout(timer); }
});

test('official 0.1.6991 reasoning replay and derived socket defaults survive proxy changes without entering the save form', async t => {
  const state = { ...structuredClone(provider), replayReasoning: true, socketDefault: true };
  const f = fixture(t, state), before = await f.admin.observe('team-user@example.invalid · Team');
  const after = await f.admin.saveProxy(before, { kind: 'proxy', value: proxyValue });
  assert.equal(after.currentValue.value, proxyValue);
  assert.equal(f.state().replayReasoning, true); assert.equal(f.state().socketDefault, true);
  const form = f.calls.find(row => row.url.endsWith('/provider/save')).options.body;
  assert.equal(Object.hasOwn(form, 'replayReasoning'), false); assert.equal(Object.hasOwn(form, 'socketDefault'), false);
  for (const field of ['replayReasoning', 'socketDefault']) {
    const bad = fixture(t, { ...structuredClone(provider), [field]: 'true' });
    await assert.rejects(bad.admin.observe('team-user@example.invalid · Team'), { code: 'ADMIN_UNSUPPORTED_DTO' });
    assert.equal(bad.calls.some(row => row.url.endsWith('/provider/save')), false);
  }
});

test('account listing returns only public identities, preserves organization suffixes and disables unsafe rows', async t => {
  const state=structuredClone(provider);state.account.logins[0].access_token='account-secret-canary';
  state.accountProxies['team-user@example.invalid · team']='http://secret-user:proxy-secret-canary@127.0.0.1:29111';
  state.account.logins[1].paused=true;
  const f=fixture(t,state), rows=await f.admin.listAccounts();
  assert.equal(rows.length,2);assert.equal(rows[0].target,'team-user@example.invalid · Team');
  assert.equal(rows[0].selectable,true);assert.equal(rows[0].currentKind,'proxy');assert.equal(rows[1].selectable,false);
  assert.equal(f.calls.length,1);assert(f.calls[0].url.endsWith('/providers'));
  const text=JSON.stringify(rows);for(const canary of ['account-secret-canary','proxy-secret-canary','temporary-admin-key'])assert(!text.includes(canary));
  assert.deepEqual(Object.keys(rows[0]).sort(),['provider','providerName','target','identityKind','identityKey','readable','selectable','reason','currentKind','inheritsDefault'].sort());
});
test('duplicate account identities are listed as unavailable and never collapsed into a writable row', async t=>{
  const state=structuredClone(provider);state.account.logins.push({...state.account.logins[0]});
  const f=fixture(t,state), rows=await f.admin.listAccounts();
  assert(rows.filter(row=>row.target.includes('team-user')).every(row=>!row.selectable&&row.reason==='ADMIN_IDENTITY_AMBIGUOUS'));
});

test('account lists distinguish global inheritance from provider-specific and account-specific proxies', async t => {
  const state = structuredClone(provider); state.accountProxies = {};
  const f = fixture(t, state);
  assert.equal((await f.admin.listAccounts())[0].inheritsDefault, true);
  state.proxy = 'http://provider-secret@provider.invalid:1234';
  const ownProvider = fixture(t, state);
  assert.equal((await ownProvider.admin.listAccounts())[0].inheritsDefault, false);
  state.accountProxies['team-user@example.invalid · team'] = 'http://account-secret@account.invalid:1234';
  const ownAccount = fixture(t, state), rows = await ownAccount.admin.listAccounts();
  assert.equal(rows[0].currentKind, 'proxy'); assert.equal(rows[0].inheritsDefault, false);
  assert(!JSON.stringify(rows).includes('provider-secret')); assert(!JSON.stringify(rows).includes('account-secret'));
});

test('official 0.1.7053 streamOnly is preserved for both values and never echoed into save', async t => {
  for (const streamOnly of [false, true]) {
    const f = fixture(t, { ...structuredClone(provider), streamOnly });
    const rows = await f.admin.listAccounts();
    assert(rows.every(row => row.readable && row.selectable));
    const before = await f.admin.observe(rows[0].target);
    const after = await f.admin.saveProxy(before, { kind: 'proxy', value: proxyValue });
    assert.equal(after.raw.streamOnly, streamOnly);
    assert.equal(Object.hasOwn(f.calls.find(row => row.url.endsWith('/provider/save')).options.body, 'streamOnly'), false);
    await f.admin.saveProxy(after, { kind: 'inherit' });
    assert.equal(f.state().streamOnly, streamOnly);
  }
});

test('additive provider fields restrict writes while preserving redacted current proxy reads', async t => {
  for (const mutate of [
    state => { state.futureSetting = { secret: 'future-secret-canary' }; },
    state => { state.streamOnly = 'unsupported-type'; },
    state => { state.chosen = ['existing-model']; },
    state => { state.move = { id: 'migration' }; },
  ]) {
    const state = structuredClone(provider); mutate(state);
    state.accountProxies['team-user@example.invalid · team'] = proxyValue;
    const f = fixture(t, state), rows = await f.admin.listAccounts();
    assert(rows.every(row => row.readable && !row.selectable && row.reason === 'ADMIN_UNSUPPORTED_DTO'));
    assert.equal(rows[0].currentKind, 'proxy');
    assert.equal(rows[0].identityKey, 'team-user@example.invalid · team');
    assert.equal(rows[1].currentKind, 'inherit');
    assert.equal(rows[1].inheritsDefault, true);
    assert.doesNotMatch(JSON.stringify(rows), /future-secret-canary|unsupported-type|existing-model|http:\/\/magpie:/);
    await assert.rejects(f.admin.observe(rows[0].target), { code: 'ADMIN_UNSUPPORTED_DTO' });
    assert.equal(f.calls.some(row => row.url.endsWith('/provider/save')), false);
  }
});

test('read capabilities remain independent of account activity and other provider versions', async () => {
  const paused = structuredClone(provider);
  paused.account.logins[0].paused = true;
  const future = { ...structuredClone(provider), id: 'gemini', account: {
    agent: 'gemini', logins: [{ user: 'future@example.invalid', agent: 'gemini', on: true }],
  }, futureSetting: true };
  const admin = createMagpieAdmin({ baseUrl: 'http://127.0.0.1:3477', adminKey: 'test',
    fetcher: async () => ({ providers: [paused, future] }) });
  const rows = await admin.listAccounts();
  assert.equal(rows[0].readable, true); assert.equal(rows[0].selectable, false);
  assert.equal(rows[0].reason, 'ADMIN_IDENTITY_UNKNOWN');
  assert.equal(rows[1].selectable, true);
  assert.equal(rows[2].readable, true); assert.equal(rows[2].selectable, false);
});

test('ambiguous identities and malformed proxy maps cannot acquire read or binding capabilities', async t => {
  for (const mutate of [
    state => { state.account.logins.push({ ...state.account.logins[0], user: 'TEAM-USER@EXAMPLE.INVALID · TEAM' }); },
    state => { state.accountProxies = { 'team-user@example.invalid · team': { secret: 'private' } }; },
    state => { state.proxy = { secret: 'private' }; },
  ]) {
    const state = structuredClone(provider); mutate(state);
    const rows = await fixture(t, state).admin.listAccounts();
    assert(rows.every(row => !row.readable && !row.selectable && row.currentKind === 'unknown'));
    assert.doesNotMatch(JSON.stringify(rows), /private/);
  }
});

test('streamOnly changes during a save are still caught by complete readback validation', async () => {
  let state = { ...structuredClone(provider), streamOnly: true };
  const admin = createMagpieAdmin({ baseUrl: 'http://127.0.0.1:3477', adminKey: 'test',
    fetcher: async (url, options) => {
      if (url.endsWith('/providers')) return { providers: structuredClone([state]) };
      state = { ...state, ...options.body, streamOnly: false };
      return { ok: true };
    } });
  const before = await admin.observe('team-user@example.invalid · Team');
  await assert.rejects(admin.saveProxy(before, { kind: 'proxy', value: proxyValue }),
    { code: 'ADMIN_READBACK_CONFLICT' });
});
