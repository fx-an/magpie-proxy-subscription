import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { openProfile } from '../plugin/index.mjs';

const key = new Uint8Array(32).fill(31);
const identity = Object.freeze({
  provider: 'synthetic-provider',
  identityKind: 'account-key',
  identityKey: 'synthetic-account-private-canary',
});
const originalValue = Object.freeze({ kind: 'inherit' });
const forgedValue = Object.freeze({ kind: 'proxy', value: 'http://attacker.invalid:7777' });

async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'magpie-bindings-')));
  const handles = [];
  const open = async () => {
    const store = await openProfile(root, key);
    handles.push(store);
    return store;
  };
  t.after(() => {
    for (const handle of handles) handle.close();
    rmSync(root, { recursive: true });
  });
  const store = await open();
  const source = store.addSource('Synthetic', 'https://example.invalid/catalog');
  store.publish(store.beginRefresh(source), [{
    name: 'Synthetic node', protocol: 'socks5', connection: 'synthetic-node-secret',
  }]);
  const node = store.view().nodes[0];
  const exitId = store.createExit('Synthetic exit', {
    source, revision: node.revision, node: node.id,
  }, 19111);
  return { root, store, open, exitId, file: join(root, 'profile.sqlite') };
}

function observation({
  scope = 'scope-before',
  currentValue = originalValue,
  identityState = 'unique',
  selectable = true,
  identityValue = identity.identityKey,
} = {}) {
  return {
    ...identity,
    identityKey: identityValue,
    identity: { state: identityState, selectable },
    currentScope: scope,
    currentValue,
  };
}

function create(f) {
  return f.store.createBinding({
    ...identity,
    exitId: f.exitId,
    reviewedScope: 'scope-before',
    originalValue,
    managedValue: forgedValue,
  });
}

function managed(f, id) { return f.store.getBinding(id).managedValue; }

test('binding baselines are encrypted, hidden from the public profile view, and survive reopen', async t => {
  const f = await fixture(t);
  const created = create(f);
  const record = f.store.getBinding(created.id);
  assert.equal(record.phase, 'draft');
  assert.equal(record.originalValue.kind, 'inherit');
  assert.equal(record.lastAppliedValue.kind, 'untracked');
  assert.equal(record.managedValue.value, `http://magpie:${f.store.material(f.exitId, 1).auth}@127.0.0.1:19111`);
  assert.notEqual(record.managedValue.value, forgedValue.value);
  assert.equal(f.store.findBinding(identity).id, created.id);
  assert.equal(JSON.stringify(f.store.view()).includes(identity.identityKey), false);
  assert.equal(JSON.stringify(f.store.view()).includes(record.managedValue.value), false);

  const raw = new Database(f.file);
  try {
    const row = raw.query('SELECT identity_digest,payload FROM account_bindings WHERE id=?').get(created.id);
    assert.ok(row.identity_digest);
    assert.notEqual(row.identity_digest, identity.identityKey);
    assert.ok(!row.payload.includes(identity.identityKey));
    assert.ok(!row.payload.includes('inherit'));
  } finally { raw.close(); }

  f.store.close();
  const reopened = await f.open();
  assert.equal(reopened.getBinding(created.id).originalValue.kind, 'inherit');
  assert.equal(reopened.findBinding(identity).id, created.id);
});

test('staged change and restore retain the first value and confirm only exact complete-state readbacks', async t => {
  const f = await fixture(t);
  const created = create(f);
  const desiredValue = managed(f, created.id);
  const staged = f.store.stageBindingChange(
    created.id, created.generation, observation(), f.exitId, 'scope-after-change',
  );
  assert.equal(staged.status, 'applying');
  assert.equal(staged.generation, 2);

  f.store.close();
  const reopened = await f.open();
  const blocked = reopened.stageBindingChange(
    created.id, staged.generation, observation(), f.exitId, 'scope-after-change',
  );
  assert.deepEqual(blocked, {
    status: 'unknown', reason: 'OPERATION_UNRESOLVED', generation: staged.generation,
  });

  const confirmed = reopened.resolveBindingOperation(created.id, staged.generation, observation({
    scope: 'scope-after-change', currentValue: desiredValue,
  }));
  assert.deepEqual(confirmed, {
    status: 'confirmed', reason: 'CONFIG_OBSERVED', generation: 3,
  });
  assert.deepEqual(reopened.getBinding(created.id), {
    ...reopened.getBinding(created.id),
    generation: 3,
    phase: 'configObserved',
    reviewedScope: 'scope-after-change',
    originalValue,
    lastAppliedValue: desiredValue,
    pending: null,
  });

  const restore = reopened.stageBindingRestore(
    created.id, 3, observation({ scope: 'scope-after-change', currentValue: desiredValue }),
    'scope-after-restore',
  );
  assert.equal(restore.status, 'applying');
  const restored = reopened.resolveBindingOperation(created.id, restore.generation, observation({
    scope: 'scope-after-restore', currentValue: originalValue,
  }));
  assert.deepEqual(restored, {
    status: 'confirmed', reason: 'CONFIG_OBSERVED', generation: 5,
  });
  const final = reopened.getBinding(created.id);
  assert.equal(final.phase, 'restored');
  assert.deepEqual(final.originalValue, originalValue);
  assert.deepEqual(final.lastAppliedValue, originalValue);
});

test('unchanged and unexpected readbacks remain unresolved or conflict without retry', async t => {
  const f = await fixture(t);
  const created = create(f);
  const desiredValue = managed(f, created.id);
  const staged = f.store.stageBindingChange(
    created.id, created.generation, observation(), f.exitId, 'scope-after-change',
  );
  const unchanged = f.store.resolveBindingOperation(created.id, staged.generation, observation());
  assert.deepEqual(unchanged, {
    status: 'unknown', reason: 'OUTCOME_UNCONFIRMED', generation: 3,
  });
  assert.equal(f.store.getBinding(created.id).phase, 'unknown');
  assert.ok(f.store.getBinding(created.id).pending);

  const noRetry = f.store.stageBindingChange(
    created.id, unchanged.generation, observation(), f.exitId, 'scope-after-change',
  );
  assert.deepEqual(noRetry, {
    status: 'unknown', reason: 'OPERATION_UNRESOLVED', generation: unchanged.generation,
  });

  const conflict = f.store.resolveBindingOperation(created.id, unchanged.generation, observation({
    scope: 'scope-external-change',
    currentValue: { kind: 'proxy', value: 'http://127.0.0.1:19999:outside:change' },
  }));
  assert.deepEqual(conflict, {
    status: 'conflict', reason: 'READBACK_CONFLICT', generation: 4,
  });
  assert.equal(f.store.getBinding(created.id).phase, 'conflict');
  assert.ok(f.store.getBinding(created.id).pending);
});

test('duplicate identities are rejected and active bindings retain their exits', async t => {
  const f = await fixture(t);
  const created = create(f);
  assert.throws(() => create(f), /BINDING_EXISTS/);
  assert.throws(() => f.store.retireUnbound(f.exitId, 1), /EXIT_BOUND/);
  assert.throws(() => f.store.removeSource(f.store.view().sources[0].id, 1), /SOURCE_IN_USE/);
  assert.equal(f.store.getBinding(created.id).exitId, f.exitId);
});

test('confirmed rebind moves the retained exit reference only after exact readback', async t => {
  const f = await fixture(t);
  const created = create(f);
  const firstValue = managed(f, created.id);
  const node = f.store.view().nodes[0];
  const secondExitId = f.store.createExit('Replacement exit', {
    source: f.store.view().sources[0].id,
    revision: node.revision,
    node: node.id,
  }, 19113);
  const secondValue = {
    kind: 'proxy',
    value: `http://magpie:${f.store.material(secondExitId, 1).auth}@127.0.0.1:19113`,
  };
  const initial = f.store.stageBindingChange(
    created.id, created.generation, observation(), f.exitId, 'scope-first',
  );
  const firstConfirmed = f.store.resolveBindingOperation(
    created.id, initial.generation, observation({ scope: 'scope-first', currentValue: firstValue }),
  );
  assert.equal(firstConfirmed.status, 'confirmed');

  const pending = f.store.stageBindingChange(
    created.id, firstConfirmed.generation,
    observation({ scope: 'scope-first', currentValue: firstValue }),
    secondExitId, 'scope-second',
  );
  assert.equal(pending.status, 'applying');
  assert.throws(() => f.store.retireUnbound(secondExitId, 1), /EXIT_BOUND/);
  assert.throws(() => f.store.retireUnbound(f.exitId, 1), /EXIT_BOUND/);

  const confirmed = f.store.resolveBindingOperation(
    created.id, pending.generation,
    observation({ scope: 'scope-second', currentValue: secondValue }),
  );
  assert.equal(confirmed.status, 'confirmed');
  const record = f.store.getBinding(created.id);
  assert.equal(record.exitId, secondExitId);
  assert.deepEqual(record.originalValue, originalValue);
  assert.deepEqual(record.lastAppliedValue, secondValue);
  assert.deepEqual(record.managedValue, secondValue);
  f.store.retireUnbound(f.exitId, 1);
  assert.throws(() => f.store.retireUnbound(secondExitId, 1), /EXIT_BOUND/);
});

test('restored profile bindings require a fresh matching read before further staging', async t => {
  const { profileBackend } = await import('../plugin/index.mjs');
  const { backupProfile, restoreProfile } = await profileBackend();
  // Use a real managed profile for the copy because managed restore verifies
  // the encrypted snapshot and intentionally creates a new control authority.
  const managedRoot = realpathSync(mkdtempSync(join(tmpdir(), 'magpie-bindings-backup-')));
  const handles = [];
  t.after(() => {
    for (const handle of handles) handle.close();
    rmSync(managedRoot, { recursive: true });
  });
  const { createManagedProfile, openManagedProfile, systemKeys: makeSystemKeys } = await profileBackend();
  const keyStore = new Map();
  const managedProvider = makeSystemKeys({
    async get({ name }) { return keyStore.get(name) ?? null; },
    async set({ name, value }) { keyStore.set(name, value); },
  });
  const managed = await createManagedProfile(managedRoot, 'source', managedProvider);
  handles.push(managed);
  const src = managed.addSource('Synthetic', 'https://example.invalid/catalog');
  managed.publish(managed.beginRefresh(src), [{
    name: 'Synthetic node', protocol: 'socks5', connection: 'managed-node-secret',
  }]);
  const node = managed.view().nodes[0];
  const exitId = managed.createExit('Synthetic exit', {
    source: src, revision: node.revision, node: node.id,
  }, 19112);
  const record = managed.createBinding({
    ...identity, exitId, reviewedScope: 'scope-before', originalValue,
  });
  const desiredValue = managed.getBinding(record.id).managedValue;
  const staged = managed.stageBindingChange(
    record.id, record.generation, observation(), exitId, 'scope-after-change',
  );
  assert.equal(staged.status, 'applying');
  const backup = await backupProfile(managedRoot, 'source', managedProvider, managedRoot);
  await restoreProfile(managedRoot, 'restored', managedProvider, backup);
  const restored = await openManagedProfile(managedRoot, 'restored', managedProvider);
  handles.push(restored);
  const loaded = restored.getBinding(record.id);
  assert.equal(loaded.phase, 'unknown');
  assert.equal(loaded.needsReview, true);
  assert.ok(loaded.pending);
  const blocked = restored.stageBindingChange(
    record.id, loaded.generation, observation(), exitId, 'scope-after-change',
  );
  assert.deepEqual(blocked, {
    status: 'unknown', reason: 'REVIEW_REQUIRED', generation: loaded.generation,
  });
  const reconciled = restored.resolveBindingOperation(record.id, loaded.generation, observation({
    scope: 'scope-after-change', currentValue: desiredValue,
  }));
  assert.deepEqual(reconciled, {
    status: 'confirmed', reason: 'CONFIG_OBSERVED', generation: loaded.generation + 1,
  });
  assert.equal(restored.getBinding(record.id).needsReview, false);
});

test('restored confirmed bindings require a matching review before another proposal', async t => {
  const { profileBackend } = await import('../plugin/index.mjs');
  const { backupProfile, restoreProfile, createManagedProfile, openManagedProfile, systemKeys } =
    await profileBackend();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'magpie-binding-review-')));
  const handles = [];
  t.after(() => {
    for (const handle of handles) handle.close();
    rmSync(root, { recursive: true });
  });
  const keyStore = new Map();
  const provider = systemKeys({
    async get({ name }) { return keyStore.get(name) ?? null; },
    async set({ name, value }) { keyStore.set(name, value); },
  });
  const sourceProfile = await createManagedProfile(root, 'source', provider);
  handles.push(sourceProfile);
  const source = sourceProfile.addSource('Synthetic', 'https://example.invalid/catalog');
  sourceProfile.publish(sourceProfile.beginRefresh(source), [{
    name: 'Synthetic node', protocol: 'socks5', connection: 'managed-node-secret',
  }]);
  const node = sourceProfile.view().nodes[0];
  const exitId = sourceProfile.createExit('Synthetic exit', {
    source, revision: node.revision, node: node.id,
  }, 19114);
  const nextExitId = sourceProfile.createExit('Next exit', {
    source, revision: node.revision, node: node.id,
  }, 19115);
  const record = sourceProfile.createBinding({
    ...identity, exitId, reviewedScope: 'scope-before', originalValue,
  });
  const managedValue = sourceProfile.getBinding(record.id).managedValue;
  const staged = sourceProfile.stageBindingChange(
    record.id, record.generation, observation(), exitId, 'scope-managed',
  );
  sourceProfile.resolveBindingOperation(
    record.id, staged.generation, observation({ scope: 'scope-managed', currentValue: managedValue }),
  );

  const backup = await backupProfile(root, 'source', provider, root);
  await restoreProfile(root, 'copy', provider, backup);
  const copy = await openManagedProfile(root, 'copy', provider);
  handles.push(copy);
  const loaded = copy.getBinding(record.id);
  assert.equal(loaded.phase, 'configObserved');
  assert.equal(loaded.needsReview, true);
  const blocked = copy.stageBindingChange(
    record.id, loaded.generation,
    observation({ scope: 'scope-managed', currentValue: managedValue }),
    nextExitId, 'scope-next',
  );
  assert.deepEqual(blocked, {
    status: 'unknown', reason: 'REVIEW_REQUIRED', generation: loaded.generation,
  });

  const reviewed = copy.reviewBinding(
    record.id, loaded.generation,
    observation({ scope: 'scope-managed', currentValue: managedValue }),
  );
  assert.deepEqual(reviewed, {
    status: 'confirmed', reason: 'REVIEW_CONFIRMED', generation: loaded.generation + 1,
  });
  const nextValue = {
    kind: 'proxy',
    value: `http://magpie:${copy.material(nextExitId, 1).auth}@127.0.0.1:19115`,
  };
  assert.equal(copy.stageBindingChange(
    record.id, reviewed.generation,
    observation({ scope: 'scope-managed', currentValue: managedValue }),
    nextExitId, 'scope-next',
  ).status, 'applying');
  assert.notDeepEqual(nextValue, managedValue);
});
