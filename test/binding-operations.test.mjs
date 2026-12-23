import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openProfile } from '../plugin/index.mjs';
import { createMagpieAdmin } from '../plugin/src/magpie-admin.mjs';
import { createBindingOperations } from '../plugin/src/binding-operations.mjs';

const target = 'binding-controller@example.invalid';
const sibling = 'binding-sibling@example.invalid';
const externalProxy = 'socks5://original:private-password@original.example.invalid:1080';
async function fixture(t, original = null) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'mps-binding-operations-')));
  const key = new Uint8Array(32).fill(71);
  const handles = [];
  const open = async () => {
    const store = await openProfile(root, key);
    handles.push(store);
    return store;
  };
  const store = await open();
  t.after(() => { for (const handle of handles) handle.close(); rmSync(root, { recursive: true }); });
  const source = store.addSource('Synthetic', 'https://source.example.invalid/catalog');
  store.publish(store.beginRefresh(source), [{ name: 'Synthetic', protocol: 'socks5', connection: 'private-node' }]);
  const node = store.view().nodes[0];
  const selected = { source, revision: node.revision, node: node.id };
  const exitId = store.createExit('First', selected, 29111);
  const secondExit = store.createExit('Second', selected, 29112);
  let state = { id: 'codex', name: 'ChatGPT', chosen: [], headers: {},
    accountProxies: original ? { [target]: original } : {},
    account: { agent: 'codex', logins: [
      { user: target, agent: 'codex', on: true, active: true },
      { user: sibling, agent: 'codex', on: true, active: true },
    ] } };
  let mode = 'success', writes = 0, unavailable = false, timestamp = 1000;
  const admin = createMagpieAdmin({ baseUrl: 'http://127.0.0.1:3477', adminKey: 'private-test-admin-key',
    request: async (url, options) => {
      if (url.endsWith('/providers')) {
        if (unavailable) throw new Error('private read diagnostic');
        return { providers: [structuredClone(state)] };
      }
      writes++;
      const binding = store.findBinding({ provider: 'codex', identityKind: 'account-user', identityKey: target });
      assert.equal(binding.phase, 'applying');
      assert(binding.pending, 'intent must be durable before any remote save');
      if (mode === 'unchanged') throw Object.assign(new Error('private'), { code: 'ADMIN_SAVE_REJECTED' });
      state = { ...state, ...options.body };
      if (!Object.keys(state.accountProxies).length) delete state.accountProxies;
      if (mode === 'external') state.name = 'External edit';
      if (mode === 'lostRead') { unavailable = true; throw new Error('private lost response'); }
      if (mode === 'rejectAfter') throw Object.assign(new Error('private'), { code: 'ADMIN_SAVE_REJECTED' });
      return { ok: true };
    } });
  const operations = createBindingOperations({ store, admin, now: () => timestamp });
  const observed = await operations.observe(target);
  const draft = await operations.createDraft({ target, exitId, exitGeneration: 1, reviewedScope: observed.scope });
  return { root, store, admin, operations, draft, exitId, secondExit, open,
    writes: () => writes, setMode: value => { mode = value; },
    available: () => { unavailable = false; }, expire: () => { timestamp += 120001; },
    mutate: fn => fn(state) };
}

test('binding coordinator stages durable intent, binds, rebinds, restores inherit and releases', async t => {
  const f = await fixture(t);
  const preview = await f.operations.previewChange(f.draft.binding, 1, f.exitId, 1);
  const applied = await f.operations.apply(preview.preview, true);
  assert.equal(applied.outcome, 'confirmed');
  assert.equal(applied.phase, 'configObserved');
  assert.equal(applied.health, 'unverified');
  assert.equal(f.writes(), 1);
  const rebind = await f.operations.previewChange(applied.binding, applied.generation, f.secondExit, 1);
  const switched = await f.operations.apply(rebind.preview, true);
  assert.equal(switched.exit, f.secondExit);
  const restore = await f.operations.previewRestore(switched.binding, switched.generation);
  assert.equal(restore.restoresKind, 'inherit');
  const restored = await f.operations.apply(restore.preview, true);
  assert.equal(restored.outcome, 'confirmed');
  assert.equal(restored.phase, 'restored');
  assert.equal(f.writes(), 3);
  assert.equal((await f.operations.release(restored.binding, restored.generation, true)).status, 'released');
  for (const value of [preview, applied, rebind, switched, restore, restored]) {
    assert.doesNotMatch(JSON.stringify(value), /private-test-admin-key|private-node|http:\/\/magpie:/);
  }
});

test('restore uses only the encrypted original external proxy while new arbitrary destinations stay blocked', async t => {
  const f = await fixture(t, externalProxy);
  const observed = await f.admin.observe(target);
  assert.throws(() => f.admin.previewProxy(observed, { kind: 'proxy', value: externalProxy }), /ADMIN_UNSUPPORTED_DTO/);
  const preview = await f.operations.previewChange(f.draft.binding, 1, f.exitId, 1);
  const applied = await f.operations.apply(preview.preview, true);
  const restore = await f.operations.previewRestore(applied.binding, applied.generation);
  assert.equal(restore.restoresKind, 'proxy');
  assert.doesNotMatch(JSON.stringify(restore), /private-password|original\.example\.invalid/);
  const restored = await f.operations.apply(restore.preview, true);
  assert.equal(restored.outcome, 'confirmed');
  assert.equal((await f.admin.observe(target)).currentValue.value, externalProxy);
  assert.equal(f.store.getBinding(restored.binding).originalValue.value, externalProxy);
});

test('consumed or expired previews, missing confirmation and stale exit generations cannot replay writes', async t => {
  const f = await fixture(t);
  const preview = await f.operations.previewChange(f.draft.binding, 1, f.exitId, 1);
  await assert.rejects(f.operations.apply(preview.preview, false), /BINDING_CONFIRM_REQUIRED/);
  assert.equal(f.writes(), 0);
  f.expire();
  await assert.rejects(f.operations.apply(preview.preview, true), /BINDING_PREVIEW_EXPIRED/);
  const next = await f.operations.previewChange(f.draft.binding, 1, f.exitId, 1);
  const result = await f.operations.apply(next.preview, true);
  assert.equal(result.outcome, 'confirmed');
  await assert.rejects(f.operations.apply(next.preview, true), /BINDING_PREVIEW_EXPIRED/);
  await assert.rejects(f.operations.previewChange(result.binding, result.generation, f.exitId, 99), /STALE_EXIT/);
  assert.equal(f.writes(), 1);
});

test('a server error after persistence is confirmed by complete readback without a second save', async t => {
  const f = await fixture(t);
  f.setMode('rejectAfter');
  const preview = await f.operations.previewChange(f.draft.binding, 1, f.exitId, 1);
  const applied = await f.operations.apply(preview.preview, true);
  assert.equal(applied.outcome, 'confirmed');
  assert.equal(f.writes(), 1);
  assert.equal(f.store.getBinding(applied.binding).pending, null);
});

test('lost responses survive profile reopen and explicit reconciliation never resends the save', async t => {
  const f = await fixture(t);
  f.setMode('lostRead');
  const preview = await f.operations.previewChange(f.draft.binding, 1, f.exitId, 1);
  const applied = await f.operations.apply(preview.preview, true);
  assert.equal(applied.outcome, 'unknown');
  assert.equal(applied.pending, true);
  assert.equal(f.writes(), 1);
  await f.operations.close();
  f.store.close();
  const reopened = await f.open();
  const operations = createBindingOperations({ store: reopened, admin: f.admin });
  await assert.rejects(operations.apply(preview.preview, true), /BINDING_PREVIEW_EXPIRED/);
  f.available();
  const resolved = await operations.reconcile(applied.binding, applied.generation);
  assert.equal(resolved.outcome, 'confirmed');
  assert.equal(resolved.pending, false);
  assert.equal(f.writes(), 1);
});

test('external setting changes and unchanged failed saves remain conflict or unknown without retries', async t => {
  for (const [mode, outcome] of [['external', 'conflict'], ['unchanged', 'unknown']]) {
    const f = await fixture(t);
    f.setMode(mode);
    const preview = await f.operations.previewChange(f.draft.binding, 1, f.exitId, 1);
    const applied = await f.operations.apply(preview.preview, true);
    assert.equal(applied.outcome, outcome);
    assert.equal(applied.pending, true);
    const blocked = await f.operations.previewChange(applied.binding, applied.generation, f.exitId, 1);
    const blockedResult = await f.operations.apply(blocked.preview, true);
    assert.equal(blockedResult.outcome, 'unknown');
    assert.equal(blockedResult.phase, applied.phase);
    assert.equal(f.writes(), 1);
    await assert.rejects(f.operations.release(applied.binding, applied.generation, true));
  }
});

test('cancellation before apply and external changes before a reviewed save do not write the account', async t => {
  const f = await fixture(t);
  const preview = await f.operations.previewChange(f.draft.binding, 1, f.exitId, 1);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(f.operations.apply(preview.preview, true, controller.signal), /OPERATION_CANCELLED/);
  const fresh = await f.operations.previewChange(f.draft.binding, 1, f.exitId, 1);
  f.mutate(state => { state.name = 'Changed elsewhere'; });
  const result = await f.operations.apply(fresh.preview, true);
  assert.equal(result.outcome, 'conflict');
  assert.equal(f.writes(), 0);
});

test('closing waits for an in-flight save and refuses new previews without abandoning its intent', async t => {
  const f = await fixture(t);
  let entered, resume;
  const arrived = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  const admin = { ...f.admin, async saveProxy(...args) {
    entered();
    await gate;
    return f.admin.saveProxy(...args);
  } };
  const operations = createBindingOperations({ store: f.store, admin });
  const preview = await operations.previewChange(f.draft.binding, 1, f.exitId, 1);
  const applying = operations.apply(preview.preview, true);
  await arrived;
  let ended = false;
  const closing = operations.close().then(() => { ended = true; });
  await Promise.resolve();
  assert.equal(ended, false);
  assert.equal(f.store.getBinding(f.draft.binding).phase, 'applying');
  await assert.rejects(operations.observe(target), /BINDING_OPERATIONS_CLOSED/);
  resume();
  assert.equal((await applying).outcome, 'confirmed');
  await closing;
  assert.equal(ended, true);
  assert.equal(f.writes(), 1);
});

test('two profile handles cannot submit concurrent whole-map saves for sibling accounts', async t => {
  const f = await fixture(t);
  const otherStore = await f.open();
  const other = createBindingOperations({ store: otherStore, admin: f.admin });
  const observed = await other.observe(sibling);
  const siblingDraft = await other.createDraft({ target: sibling, exitId: f.secondExit,
    exitGeneration: 1, reviewedScope: observed.scope });
  let entered, resume;
  const arrived = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  const admin = { ...f.admin, async saveProxy(...args) {
    entered(); await gate; return f.admin.saveProxy(...args);
  } };
  const first = createBindingOperations({ store: f.store, admin });
  const preview = await first.previewChange(f.draft.binding, 1, f.exitId, 1);
  const otherPreview = await other.previewChange(siblingDraft.binding, 1, f.secondExit, 1);
  const applying = first.apply(preview.preview, true);
  await arrived;
  try {
    const refused = await other.apply(otherPreview.preview, true);
    assert.equal(refused.outcome, 'unknown');
    assert.equal(refused.reason, 'PROVIDER_OPERATION_UNRESOLVED');
    assert.equal(refused.phase, 'draft');
    assert.equal(f.writes(), 0);
  } finally { resume(); }
  assert.equal((await applying).outcome, 'confirmed');
  assert.equal(f.writes(), 1);
  await first.close();
  await other.close();
});

test('account list joins only matching local bindings and returns no stored proxy credentials',async t=>{
  const f=await fixture(t,externalProxy), list=await f.operations.list();
  assert.equal(list.accounts.length,2);assert.equal(list.accounts.find(row=>row.target===target).bindingState.binding,f.draft.binding);
  assert.equal(list.accounts.find(row=>row.target===sibling).bindingState,null);
  for(const secret of ['private-password','private-test-admin-key','private-node'])assert(!JSON.stringify(list).includes(secret));
});

test('read-only future DTOs retain matching bindings and detect external proxy changes without exposing values', async t => {
  const f = await fixture(t);
  const preview = await f.operations.previewChange(f.draft.binding, 1, f.exitId, 1);
  await f.operations.apply(preview.preview, true);
  const writes = f.writes();
  f.mutate(state => { state.futureSetting = 'private-future-setting'; });
  let row = (await f.operations.list()).accounts.find(row => row.target === target);
  assert.equal(row.readable, true); assert.equal(row.selectable, false);
  assert.equal(row.currentKind, 'proxy'); assert.equal(row.bindingState.currentMatches, true);
  assert.equal(row.bindingState.binding, f.draft.binding);
  f.mutate(state => { state.accountProxies[target] = externalProxy; });
  row = (await f.operations.list()).accounts.find(row => row.target === target);
  assert.equal(row.currentKind, 'proxy'); assert.equal(row.bindingState.currentMatches, false);
  assert.doesNotMatch(JSON.stringify(row), /private-password|private-future-setting|http:\/\/magpie:/);
  f.mutate(state => { delete state.accountProxies[target]; });
  row = (await f.operations.list()).accounts.find(row => row.target === target);
  assert.equal(row.currentKind, 'inherit'); assert.equal(row.bindingState.currentMatches, false);
  assert.equal(f.writes(), writes);
});

test('ambiguous identities never inherit a saved binding even when public names match', async t => {
  const f = await fixture(t);
  f.mutate(state => { state.account.logins.push({ ...state.account.logins[0], user: target.toUpperCase() }); });
  const rows = (await f.operations.list()).accounts.filter(row => row.target.toLowerCase() === target);
  assert.equal(rows.length, 2);
  assert(rows.every(row => !row.readable && !row.selectable && row.bindingState === null));
  assert.equal(f.writes(), 0);
});
