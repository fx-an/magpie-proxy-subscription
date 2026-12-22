import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { createManagedProfile, openManagedProfile, backupProfile, restoreProfile } from '../plugin/src/managed.mjs';
import { createDefaultProxy } from '../plugin/src/default-proxy.mjs';
import { createLocalAccountConnection } from '../plugin/src/page-account-connection.mjs';
import { validatePageOperation, requiresOperatingScope } from '../plugin/src/page-operations.mjs';

async function fixture(t) {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-default-'), keys = new Map(), handles = [];
  const provider = { create(id, key) { keys.set(id, Buffer.from(key)); }, read(id) { return Buffer.from(keys.get(id)); } };
  const track = store => { handles.push(store); return store; };
  const store = track(await createManagedProfile(root, 'main', provider));
  t.after(() => { for (const h of handles) h.close(); rmSync(root, { recursive: true, force: true }); });
  const source = store.addSource('Synthetic', 'https://source.invalid/list');
  store.publishSubscription(store.beginRefresh(source), 'http://edge.invalid:80#A\nhttp://other.invalid:80#B');
  const ids = store.view().nodes.map((node, index) => store.createExit(node.name,
    { source, revision: node.revision, node: node.id }, 24001 + index));
  let native = 'http://owner:synthetic-original-secret@old.invalid:1234', readFailure = false, failWrite = '', afterWrite;
  const writes = [], starts = [], runtime = [];
  const connector = {
    async readDefaultProxy() { if (readFailure) throw new Error('raw secret error'); return native; },
    async writeDefaultProxy(value) {
      writes.push(value);
      if (failWrite === 'before') throw new Error('raw output');
      native = value; afterWrite?.();
      if (failWrite === 'after') throw new Error('lost acknowledgement');
    },
  };
  const openManager = (selected = store) => createDefaultProxy({ store: selected, connector,
    status: () => runtime,
    async enable(id, generation) {
      starts.push(id);
      let exit = selected.view().exits.find(row => row.id === id);
      assert.equal(exit.generation, generation);
      if (!exit.enabled) selected.setEnabled(id, generation, true);
      exit = selected.view().exits.find(row => row.id === id);
      runtime.splice(0, runtime.length, ...runtime.filter(row => row.exit !== id),
        { exit: id, generation: exit.generation, state: 'running', ingress: 'forwarding' });
      return { outcome: 'completed' };
    },
  });
  const manager = openManager();
  const set = id => manager.set(manager.view().generation, id, store.view().exits.find(row => row.id === id).generation);
  return { root, store, provider, ids, manager, connector, writes, starts, runtime, set, openManager,
    get native() { return native; }, set native(value) { native = value; },
    set readFailure(value) { readFailure = value; }, set failWrite(value) { failWrite = value; },
    afterWrite(fn) { afterWrite = fn; },
    async reopen() { return track(await openManagedProfile(root, 'main', provider)); },
    async restore() {
      const file = await backupProfile(root, 'main', provider, root);
      await restoreProfile(root, 'copy', provider, file);
      return track(await openManagedProfile(root, 'copy', provider));
    },
  };
}

test('default proxy saves only the native global setting, protects its exit and keeps credentials out of public state', async t => {
  const f = await fixture(t), original = f.native;
  await f.set(f.ids[0]);
  const state = f.store.readDefaultProxy(), exit = f.store.view().exits[0];
  assert.equal(state.original, original); assert.equal(state.phase, 'active');
  assert.equal(state.managed, f.native); assert.equal(f.manager.view().running, true);
  assert.equal(f.writes.length, 1);
  for (const serialized of [JSON.stringify(f.manager.view()), JSON.stringify(f.store.view()), readFileSync(join(f.root, 'main', 'profile.sqlite')).toString('latin1')]) {
    assert(!serialized.includes('synthetic-original-secret'));
    assert(!serialized.includes(state.managed));
  }
  assert.throws(() => f.store.setEnabled(exit.id, exit.generation, false), /DEFAULT_PROXY_IN_USE/);
  assert.throws(() => f.store.retireUnbound(exit.id, exit.generation), /DEFAULT_PROXY_IN_USE/);
});

test('switching defaults preserves the first original value and restoring leaves running exits intact', async t => {
  const f = await fixture(t), original = f.native;
  await f.set(f.ids[0]); await f.set(f.ids[1]);
  assert.equal(f.store.readDefaultProxy().original, original);
  assert.equal(f.manager.view().exit, f.ids[1]);
  const before = f.store.view().exits;
  await f.manager.restore(f.manager.view().generation);
  assert.equal(f.native, original); assert.equal(f.store.readDefaultProxy(), null);
  assert.deepEqual(f.store.view().exits, before); assert.equal(f.writes.length, 3);
  assert.equal(f.runtime.length, 2);
});

test('outside changes prevent restore and switch, and release preserves the outside setting without writes', async t => {
  const f = await fixture(t); await f.set(f.ids[0]);
  f.native = 'direct';
  await assert.rejects(f.set(f.ids[1]), /DEFAULT_PROXY_CONFLICT/);
  await assert.rejects(f.manager.restore(f.manager.view().generation), /DEFAULT_PROXY_REVIEW_REQUIRED/);
  assert.equal(f.native, 'direct'); assert.equal(f.writes.length, 1);
  await f.manager.release(f.manager.view().generation);
  assert.equal(f.store.readDefaultProxy(), null); assert.equal(f.native, 'direct');
  assert.equal(f.writes.length, 1);
});

test('a lost write acknowledgement is confirmed by native readback without repeating the write', async t => {
  const f = await fixture(t); f.failWrite = 'after';
  await f.set(f.ids[0]);
  assert.equal(f.manager.view().phase, 'active'); assert.equal(f.writes.length, 1);
});

test('a write that never applied remains unresolved and is never replayed on restart', async t => {
  const f = await fixture(t), original = f.native; f.failWrite = 'before';
  await assert.rejects(f.set(f.ids[0]), /DEFAULT_PROXY_UNAVAILABLE/);
  assert.equal(f.store.readDefaultProxy().desired !== null, true);
  await f.openManager().initialize();
  assert.equal(f.native, original); assert.equal(f.writes.length, 1);
  await f.manager.release(f.manager.view().generation);
  assert.equal(f.store.readDefaultProxy(), null);
});

test('unavailable readback persists unknown state, later read-only reconciliation confirms it', async t => {
  const f = await fixture(t);
  f.afterWrite(() => { f.readFailure = true; });
  await assert.rejects(f.set(f.ids[0]), /DEFAULT_PROXY_UNAVAILABLE/);
  assert.equal(f.store.readDefaultProxy().phase, 'unknown');
  await assert.rejects(f.set(f.ids[1]), /DEFAULT_PROXY_REVIEW_REQUIRED/);
  f.readFailure = false;
  await f.manager.reconcile(f.manager.view().generation);
  assert.equal(f.manager.view().phase, 'active'); assert.equal(f.writes.length, 1);
});

test('restoring with a lost acknowledgement is confirmed without duplicate writes', async t => {
  const f = await fixture(t), original = f.native;
  await f.set(f.ids[0]); f.failWrite = 'after';
  await f.manager.restore(f.manager.view().generation);
  assert.equal(f.native, original); assert.equal(f.store.readDefaultProxy(), null);
  assert.equal(f.writes.length, 2);
});

test('restart resumes the same exit only after the native value matches and performs no native write', async t => {
  const f = await fixture(t); await f.set(f.ids[0]); f.runtime.length = 0;
  const before = f.store.view().exits;
  const next = f.openManager(await f.reopen()); await next.initialize();
  assert.equal(next.view().running, true); assert.equal(f.writes.length, 1);
  assert.deepEqual(f.store.view().exits, before);
  f.native = 'direct'; f.runtime.length = 0;
  const outside = f.openManager(); const starts = f.starts.length; await outside.initialize();
  assert.equal(f.starts.length, starts); assert.equal(outside.view().phase, 'conflict');
  assert.equal(f.native, 'direct'); assert.equal(f.writes.length, 1);
});

test('restored backups require explicit review and never automatically write native settings or start a core', async t => {
  const f = await fixture(t); await f.set(f.ids[0]);
  const copy = await f.restore(), next = f.openManager(copy), starts = f.starts.length;
  assert.equal(copy.readDefaultProxy().needsReview, true);
  await next.initialize();
  assert.equal(f.starts.length, starts); assert.equal(f.writes.length, 1);
  await assert.rejects(next.restore(next.view().generation), /DEFAULT_PROXY_REVIEW_REQUIRED/);
  await next.reconcile(next.view().generation);
  assert.equal(next.view().needsReview, false); assert.equal(f.writes.length, 1);
});

test('stale default generations and cancellation reject writes before preparing native operations', async t => {
  const f = await fixture(t); await f.set(f.ids[0]);
  await assert.rejects(f.manager.set(0, f.ids[1], 1), /STALE_DEFAULT_PROXY/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(f.manager.restore(f.manager.view().generation, controller.signal), /OPERATION_CANCELLED/);
  assert.equal(f.writes.length, 1);
  await assert.rejects(f.manager.release(f.manager.view().generation), /DEFAULT_PROXY_IN_USE/);
});

test('fixed settings CLI adapter verifies the config directory and never accepts a page-selected key', async t => {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-default-cli-'); t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = []; let native = '';
  const connector = createLocalAccountConnection({ configDirectory: root, address: '127.0.0.1:3425',
    async run(args) {
      calls.push(args);
      if (args[0] === 'data') return `files: ${root}\n`;
      assert.equal(args[0], 'settings'); assert.equal(args[2], 'proxy');
      if (args[1] === 'get') return JSON.stringify(native);
      native = args[3]; return 'sensitive output suppressed';
    },
  });
  assert.equal(await connector.readDefaultProxy(), '');
  await connector.writeDefaultProxy('direct'); assert.equal(await connector.readDefaultProxy(), 'direct');
  assert.deepEqual(calls.filter(args => args[0] === 'settings'), [
    ['settings', 'get', 'proxy', '--json'], ['settings', 'set', 'proxy', 'direct'], ['settings', 'get', 'proxy', '--json'],
  ]);
  const wrong = createLocalAccountConnection({ configDirectory: root, address: '127.0.0.1:3425', run: async () => 'files: /\n' });
  await assert.rejects(wrong.writeDefaultProxy('direct'), /ACCOUNT_CONFIGURATION_MISMATCH/);
});

test('page commands grant default changes only operating scope and reject arbitrary settings payloads', () => {
  const command = (action, data) => ({ operation: 'a'.repeat(32), action, data });
  assert.equal(requiresOperatingScope('default.set'), true);
  validatePageOperation(command('default.set', { generation: 0, exit: 'saved-exit', exitGeneration: 1, confirm: true }));
  for (const extra of [{ url: 'http://injected.invalid' }, { key: 'pluginProxy' }, { executable: '/bin/sh' }])
    assert.throws(() => validatePageOperation(command('default.set', { generation: 0, exit: 'saved-exit', exitGeneration: 1, confirm: true, ...extra })));
  assert.throws(() => validatePageOperation(command('default.restore', { generation: 1, confirm: false })));
});

test('removing and re-enabling a default never reuses an old operation generation', async t => {
  const f = await fixture(t); await f.set(f.ids[0]); const old = f.manager.view().generation;
  await f.manager.restore(old); await f.set(f.ids[1]);
  assert(f.manager.view().generation > old);
  await assert.rejects(f.manager.restore(old), /STALE_DEFAULT_PROXY/);
  assert.equal(f.writes.length, 3);
});

test('an unresolved default switch protects both old and pending exits until readback is reconciled', async t => {
  const f = await fixture(t); await f.set(f.ids[0]);
  f.afterWrite(() => { f.readFailure = true; });
  await assert.rejects(f.set(f.ids[1]), /DEFAULT_PROXY_UNAVAILABLE/);
  assert.equal(f.manager.view().pendingExit, f.ids[1]);
  for (const exit of f.store.view().exits)
    assert.throws(() => f.store.setEnabled(exit.id, exit.generation, false), /DEFAULT_PROXY_IN_USE/);
  f.readFailure = false; await f.manager.reconcile(f.manager.view().generation);
  assert.equal(f.manager.view().exit, f.ids[1]);
  assert.equal(f.writes.length, 2);
});

test('a switch that never applied keeps the previous default usable and allows a later explicit restore', async t => {
  const f = await fixture(t), original = f.native; await f.set(f.ids[0]); const managed = f.native;
  f.failWrite = 'before';
  await assert.rejects(f.set(f.ids[1]), /DEFAULT_PROXY_NOT_APPLIED/);
  assert.equal(f.native, managed); assert.equal(f.manager.view().phase, 'active');
  assert.equal(f.manager.view().exit, f.ids[0]); assert.equal(f.manager.view().pending, false);
  f.failWrite = ''; await f.manager.restore(f.manager.view().generation);
  assert.equal(f.native, original); assert.equal(f.manager.view().phase, 'unset');
});

test('failed restore keeps ownership and explicit reconciliation of an interrupted unapplied switch never writes', async t => {
  const f = await fixture(t); await f.set(f.ids[0]); f.failWrite = 'before';
  await assert.rejects(f.manager.restore(f.manager.view().generation), /DEFAULT_PROXY_NOT_APPLIED/);
  assert.equal(f.manager.view().phase, 'active');
  f.failWrite = ''; const before = f.store.readDefaultProxy();
  const { generation, ...record } = before;
  const { managedBindingValue } = await import('../plugin/src/binding-records.mjs');
  const target = f.store.view().exits.find(row => row.id === f.ids[1]);
  const desired = managedBindingValue(target.port, f.store.material(target.id, target.generation).auth).value;
  f.store.writeDefaultProxy(generation, { ...record, phase: 'applying', pendingExitId: target.id, desired });
  const restarted = f.openManager(); await restarted.initialize();
  assert.equal(restarted.view().phase, 'conflict'); assert.equal(restarted.view().pending, true);
  const writes = f.writes.length; await restarted.reconcile(restarted.view().generation);
  assert.equal(restarted.view().phase, 'active'); assert.equal(restarted.view().exit, f.ids[0]);
  assert.equal(restarted.view().pending, false); assert.equal(f.writes.length, writes);
});
