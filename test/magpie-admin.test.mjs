import test from 'node:test';
import assert from 'node:assert/strict';
import { createMagpieAdmin } from '../plugin/src/magpie-admin.mjs';

const provider = {
  id: 'codex', name: 'ChatGPT', chat: 'https://chatgpt.com/backend-api/codex', responses: '',
  anthropic: '', gemini: '', headers: {}, fallback: [], unlisted: false,
  noModels: false, bestInFamily: false, freeOnly: false, pinUpstream: false,
  unredacted: false, countFree: false, billing: 'plan', chosen: [],
  accountProxies: {},
  account: { agent: 'codex', logins: [
    { user: 'anfengx@gmail.com · Team', agent: 'codex', token: false, accessOnly: false, paused: false, lapsed: '', active: true, on: true },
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
  const observation = await f.admin.observe('ANFENGX@GMAIL.COM · TEAM');
  assert.deepEqual(observation.identity, { state: 'unique', selectable: true });
  assert.equal(observation.identityKey, 'anfengx@gmail.com · team');
  assert.deepEqual(observation.currentValue, { kind: 'inherit' });
  assert.equal(JSON.stringify(observation).includes('temporary-admin-key'), false);
  assert.equal(JSON.stringify(observation).includes('access_token'), false);
  assert.equal(f.calls[0].options.token, 'temporary-admin-key');
});

test('saveProxy rechecks fresh scope, preserves public fields, and reads back the result', async t => {
  const f = fixture(t);
  const before = await f.admin.observe('anfengx@gmail.com · Team');
  const after = await f.admin.saveProxy(before, { kind: 'proxy', value: 'http://magpie:auth@127.0.0.1:29111' });
  assert.deepEqual(after.currentValue, { kind: 'proxy', value: 'http://magpie:auth@127.0.0.1:29111' });
  const save = f.calls.find(call => call.url.endsWith('/provider/save'));
  assert(save);
  assert.deepEqual(save.options.body, {
    id: 'codex',
    accountProxies: { 'anfengx@gmail.com · team': 'http://magpie:auth@127.0.0.1:29111' },
  });
});

test('saveProxy removes only the target mapping when restoring inherit', async t => {
  const state = structuredClone(provider);
  state.accountProxies = {
    'anfengx@gmail.com · team': 'http://magpie:old@127.0.0.1:29111',
    'other@example.invalid': 'http://external:keep@127.0.0.1:29999',
  };
  const f = fixture(t, state);
  const before = await f.admin.observe('anfengx@gmail.com · Team');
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
  const before = await admin.observe('anfengx@gmail.com · Team');
  const after = await admin.saveProxy(before,
    { kind: 'proxy', value: 'http://magpie:auth@127.0.0.1:29111' });
  assert.deepEqual(after.currentValue,
    { kind: 'proxy', value: 'http://magpie:auth@127.0.0.1:29111' });
  assert.equal(writes, 1);
  assert.equal(reads, 3);
});

test('malformed, ambiguous or unsupported DTOs fail closed before save', async t => {
  for (const mutate of [
    value => { value.account.logins.push({ user: 'ANFENGX@GMAIL.COM · TEAM', agent: 'codex' }); },
    value => { value.unknownField = true; },
    value => { value.accountProxies = { 'unknown@example.invalid': 'http://x' }; },
    value => { value.chosen = ['codex/gpt-6.3-astra']; },
  ]) {
    const state = structuredClone(provider); mutate(state);
    const f = fixture(t, state);
    await assert.rejects(f.admin.observe('anfengx@gmail.com · Team'), /ADMIN_/);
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
          accountProxies: reads > 1 ? { 'anfengx@gmail.com · team': 'external' } : {} }] };
      }
      throw new Error('save must not happen');
    } });
  const before = await admin.observe('anfengx@gmail.com · Team');
  await assert.rejects(admin.saveProxy(before, { kind: 'proxy', value: 'http://magpie:x@127.0.0.1:29111' }), /ADMIN_READBACK_CONFLICT/);
});
