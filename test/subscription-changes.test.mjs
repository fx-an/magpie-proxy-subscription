import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openProfile } from '../plugin/index.mjs';
import { publicState } from '../plugin/src/public-state.mjs';
import { subscriptionChange } from '../plugin/src/subscription-changes.mjs';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';

async function fixture(t) {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-subscription-changes-');
  const store = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(52));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const source = store.addSource('Synthetic', 'https://catalog.invalid/?secret=private-source');
  const publish = nodes => store.publishSubscription(store.beginRefresh(source), JSON.stringify({ proxies: nodes }));
  const node = { name: 'Selected', type: 'socks5', server: 'private-server.invalid', port: 1080, password: 'private-node', username: 'synthetic' };
  publish([node]);
  const initial = store.view().nodes[0];
  const id = store.createExit('Saved proxy', { source, revision: initial.revision, node: initial.id }, 23579);
  return { store, source, publish, node, id, exit: () => store.view().exits.find(row => row.id === id) };
}

test('unchanged connection across subscription revisions needs no update', async t => {
  const f = await fixture(t), before = f.exit(), material = f.store.material(f.id, 1);
  f.publish([f.node]);
  assert.deepEqual(f.exit(), before);
  assert.deepEqual(f.store.material(f.id, 1), material);
});

test('a renamed node is recognized by connection identity without rewriting the snapshot', async t => {
  const f = await fixture(t), before = f.exit();
  f.publish([{ ...f.node, name: 'Renamed' }]);
  const next = f.exit();
  assert.equal(next.subscriptionChange.kind, 'renamed');
  assert.equal(next.subscriptionChange.candidate.name, 'Renamed');
  assert.equal(next.needsReview, false);
  for (const field of ['revision', 'node', 'port', 'generation', 'nodeName']) assert.equal(next[field], before[field]);
});

test('changed parameters produce only an explicit same-name candidate', async t => {
  const f = await fixture(t), before = f.store.material(f.id, 1);
  f.publish([{ ...f.node, password: 'replacement-private-node' }]);
  assert.equal(f.exit().subscriptionChange.kind, 'changed');
  assert.equal(f.exit().subscriptionChange.candidate.node, f.store.view().nodes[0].id);
  assert.equal(f.exit().needsReview, true);
  assert.deepEqual(f.store.material(f.id, 1), before);
  const state = JSON.stringify(publicState(f.store, { status: () => [] }));
  for (const secret of ['private-node', 'private-server.invalid', 'private-source', 'replacement-private-node'])
    assert.equal(state.includes(secret), false);
});

test('removed nodes and duplicate names require manual selection', async t => {
  const f = await fixture(t);
  f.publish([{ ...f.node, name: 'Other', port: 1081 }]);
  assert.equal(f.exit().subscriptionChange.kind, 'removed');
  assert.equal(f.exit().subscriptionChange.candidate, null);
  f.publish([{ ...f.node, port: 1081 }, { ...f.node, port: 1082 }]);
  assert.equal(f.exit().subscriptionChange.kind, 'ambiguous');
  assert.equal(f.exit().subscriptionChange.candidate, null);
});

test('failed refresh retains the latest successful change evidence and an edited URL waits for new data', async t => {
  const f = await fixture(t);
  f.publish([{ ...f.node, port: 1081 }]);
  const before = f.exit().subscriptionChange;
  assert.throws(() => f.publish([]), /INVALID_NODE_COUNT/);
  assert.deepEqual(f.exit().subscriptionChange, before);
  const source = f.store.view().sources[0];
  f.store.updateSource(f.source, source.generation, source.name, 'https://replacement.invalid/new');
  assert.equal(f.exit().subscriptionChange.kind, 'pending');
  assert.equal(f.exit().subscriptionChange.candidate, null);
});

test('explicit snapshot replacement clears the warning and preserves port and authentication', async t => {
  const f = await fixture(t), before = f.store.material(f.id, 1);
  f.publish([{ ...f.node, port: 1081 }]);
  const candidate = f.exit().subscriptionChange.candidate;
  f.store.replaceSnapshot(f.id, 1, { source: candidate.source, revision: candidate.revision, node: candidate.node });
  assert.equal(f.exit().subscriptionChange, undefined);
  assert.equal(f.exit().port, 23579);
  assert.equal(f.store.material(f.id, 2).auth, before.auth);
  assert.notEqual(f.store.material(f.id, 2).connection, before.connection);
  assert.throws(() => f.store.replaceSnapshot(f.id, 1, candidate), /STALE_EXIT/);
});

test('old candidates cannot be applied after another successful refresh', async t => {
  const f = await fixture(t), before = f.store.material(f.id, 1);
  f.publish([{ ...f.node, port: 1081 }]);
  const { source, revision, node } = f.exit().subscriptionChange.candidate;
  f.publish([{ ...f.node, port: 1082 }]);
  assert.throws(() => f.store.replaceSnapshot(f.id, 1, { source, revision, node }), /STALE_CATALOG/);
  assert.deepEqual(f.store.material(f.id, 1), before);
});

test('same names from another source never become candidates', () => {
  const old = { source: 'first', revision: 1, node: 'old', nodeName: 'Selected' };
  assert.equal(subscriptionChange(old, 2, [{ source: 'second', revision: 2, id: 'other', name: 'Selected' }]).kind, 'removed');
});

test('change evidence counts affected active bindings and the default proxy without exposing identities', async t => {
  const f = await fixture(t);
  const identity = { provider: 'synthetic-provider', identityKind: 'account-key', identityKey: 'private-account' };
  const created = f.store.createBinding({ ...identity, exitId: f.id, reviewedScope: 'before', originalValue: { kind: 'inherit' } });
  const observation = (scope, currentValue) => ({ ...identity, currentScope: scope, currentValue,
    identity: { state: 'unique', selectable: true } });
  const staged = f.store.stageBindingChange(created.id, 1, observation('before', { kind: 'inherit' }), f.id, 'after');
  const managed = f.store.getBinding(created.id).managedValue;
  f.store.resolveBindingOperation(created.id, staged.generation, observation('after', managed));
  f.store.writeDefaultProxy(0, { exitId: f.id, pendingExitId: null, original: 'direct', managed: managed.value,
    desired: null, phase: 'active', needsReview: false, restoring: false });
  const binding = f.store.getBinding(created.id), defaults = f.store.readDefaultProxy();
  f.publish([{ ...f.node, port: 1081 }]);
  assert.equal(f.exit().subscriptionChange.accounts, 1);
  assert.equal(f.exit().subscriptionChange.defaultProxy, true);
  assert.deepEqual(f.store.getBinding(created.id), binding);
  assert.deepEqual(f.store.readDefaultProxy(), defaults);
  assert.equal(JSON.stringify(publicState(f.store, { status: () => [] })).includes('private-account'), false);
});
