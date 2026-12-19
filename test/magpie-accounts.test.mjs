import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createMagpieAdmin } from '../plugin/src/magpie-admin.mjs';
import { createBindingOperations } from '../plugin/src/binding-operations.mjs';
import { createPageOperations } from '../plugin/src/page-operations.mjs';
import { openProfile } from '../plugin/index.mjs';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';

const user = 'same-user@example.invalid · Team';
const proxy = { kind: 'proxy', value: `http://magpie:${'b'.repeat(43)}@127.0.0.1:29111` };
function native(id) {
  return { id, name: `Synthetic ${id}`, chosen: [], noModels: false, bestInFamily: false,
    freeOnly: false, isolated: true, maxRPM: 17, accountProxies: {},
    account: { agent: id, logins: [
      { agent: id, user, on: true, active: false },
      { agent: id, user: 'sibling@example.invalid', on: true, active: true },
    ] } };
}
function fixtures() {
  const providers = ['codex', 'claude', 'gemini', 'copilot', 'chatgpt-api'].map(native);
  providers.push({ id: 'custom-keys', name: 'Synthetic API keys', chosen: [],
    noModels: false, bestInFamily: false, freeOnly: false, accountProxies: {},
    keyList: [{ id: '0123456789', on: true, active: false },
      { id: 'abcdef0123', on: false, active: false }],
  });
  const plugin = native('synthetic-plugin');
  plugin.account.builtin = 'synthetic-plugin';
  plugin.account.logins.forEach(row => { row.agent = 'plugin:synthetic-plugin'; });
  providers.push(plugin);
  return providers;
}
function api(providers = fixtures()) {
  const writes = [];
  const admin = createMagpieAdmin({ baseUrl: 'http://127.0.0.1:3425', adminKey: 'test-administration-key',
    request: async (url, options) => {
      if (url.endsWith('/providers')) return { providers: structuredClone(providers) };
      assert(url.endsWith('/provider/save'));
      writes.push(structuredClone(options.body));
      const row = providers.find(row => row.id === options.body.id);
      assert(row, 'save must retain the original provider identity');
      const { models, ...settings } = options.body;
      if (models !== undefined) assert.deepEqual(models, row.chosen);
      Object.assign(row, settings);
      return { ok: true };
    } });
  return { admin, providers, writes };
}
for (const id of ['codex', 'claude', 'gemini', 'copilot', 'chatgpt-api', 'custom-keys', 'synthetic-plugin']) {
  test(`${id} resolves its public identity, keeps sibling settings and restores through the same provider`, async () => {
    const f = api();
    const target = id === 'custom-keys' ? '0123456789' : user;
    const original = structuredClone(f.providers);
    const before = await f.admin.observe(target, undefined, id);
    assert.equal(before.provider, id);
    assert.equal(before.identityKind, id === 'custom-keys' ? 'key-id' : 'account-user');
    const preview = f.admin.previewProxy(before, proxy);
    const applied = await f.admin.saveProxy(before, proxy);
    assert.equal(applied.currentScope, preview.expectedScope);
    assert.deepEqual(applied.currentValue, proxy);
    assert.deepEqual(f.writes[0].models, []);
    assert.equal(Object.hasOwn(f.writes[0], 'keyList'), false);
    assert.equal(Object.hasOwn(f.writes[0], 'key'), false);
    await f.admin.saveProxy(applied, { kind: 'inherit' });
    assert.equal(f.writes.length, 2);
    assert(f.writes.every(row => row.id === id));
    assert.deepEqual(f.providers, original);
  });
}

test('unavailable, duplicate and fallback identities fail before any save', async () => {
  const cases = [
    rows => { rows[5].keyList[0].on = false; },
    rows => { rows[5].keyList.push(structuredClone(rows[5].keyList[0])); },
    rows => { rows[5].keyList[0].id = 'not-a-public-key-fingerprint'; },
  ];
  for (const mutate of cases) {
    const f = api();
    mutate(f.providers);
    await assert.rejects(f.admin.observe('0123456789', undefined, 'custom-keys'), /ADMIN_IDENTITY_/);
    assert.equal(f.writes.length, 0);
  }
  for (const mutate of [
    row => { row.account.builtin = 'unrelated-plugin'; },
    row => { row.account.logins[0].user = 'Signed in'; },
    row => { row.account.logins[0].user = 'API key …masked'; },
    row => { row.account.logins[0].user = 'same-user@example.invalid (2)'; },
    row => { row.account.logins[0].agent = 'plugin:unrelated-plugin'; },
  ]) {
    const f = api(), row = f.providers[6];
    mutate(row);
    await assert.rejects(f.admin.observe(row.account.logins[0].user, undefined, row.id), /ADMIN_/);
    assert.equal(f.writes.length, 0);
  }
});

test('native saves resubmit effective editor flags that the official handler resets when omitted', async () => {
  let state = { ...native('codex'), pinUpstream: true, unredacted: true, countFree: true,
    billing: 'payg', unlisted: true, fallback: ['synthetic-model'] };
  const original = structuredClone(state);
  const defaults = { pinUpstream: false, unredacted: false, countFree: false,
    billing: '', unlisted: false, fallback: [] };
  const admin = createMagpieAdmin({ baseUrl: 'http://127.0.0.1:3425', adminKey: 'test-admin-key',
    request: async (url, options) => {
      if (url.endsWith('/providers')) return { providers: [structuredClone(state)] };
      const { models, ...settings } = options.body;
      assert.deepEqual(models, []);
      state = { ...state, ...defaults, ...settings };
      return { ok: true };
    } });
  const applied = await admin.saveProxy(await admin.observe(user), proxy);
  await admin.saveProxy(applied, { kind: 'inherit' });
  assert.deepEqual(state, original);
});

test('encrypted coordinator preserves provider identity for every fresh read and restored reference release', async t => {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-multi-provider-');
  const store = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(42));
  const f = api();
  const bindings = createBindingOperations({ store, admin: f.admin });
  t.after(async () => { await bindings.close(); store.close(); rmSync(root, { recursive: true }); });
  const source = store.addSource('Synthetic', 'https://source.example.invalid');
  store.publishSubscription(store.beginRefresh(source), JSON.stringify({
    proxies: [{ name: 'Synthetic', type: 'socks5', server: 'proxy.invalid', port: 1080 }],
  }));
  const node = store.view().nodes[0];
  const exitId = store.createExit('Synthetic', { source, revision: node.revision, node: node.id }, 29111);
  const pages = createPageOperations({ store, bindings });
  let serial = 0;
  const execute = async (action, data) => pages.execute({
    operation: (++serial).toString(16).padStart(32, '0'), action, data,
  });
  const original = structuredClone(f.providers);
  for (const row of original) {
    const provider = row.id, target = row.keyList ? '0123456789' : user;
    const observed = await execute('account.observe', { target, provider });
    const draft = await execute('binding.create', { target, provider, exit: exitId,
      exitGeneration: 1, reviewedScope: observed.scope });
    const preview = await bindings.previewChange(draft.binding, draft.generation, exitId, 1);
    const applied = await bindings.apply(preview.preview, true);
    assert.equal(applied.outcome, 'confirmed');
    const restore = await bindings.previewRestore(applied.binding, applied.generation);
    const restored = await bindings.apply(restore.preview, true);
    assert.equal(restored.outcome, 'confirmed');
    assert.equal((await bindings.release(restored.binding, restored.generation, true)).status, 'released');
  }
  assert.deepEqual(f.providers, original);
  assert.equal(f.writes.length, original.length * 2);
});
