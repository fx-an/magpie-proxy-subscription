// Explicit live-account acceptance. Never run by bun test or CI.
// Requires a caller-supplied, already authorized private management-key file.
// Saves once to an owned rejecting loopback listener and restores the reviewed
// original only while the complete observed provider state remains ours.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { readPairingAdminKey } from '../plugin/src/page-pairing.mjs';
import { createMagpieProfileManager } from '../plugin/src/magpie-profile.mjs';
import { createMagpieAdmin } from '../plugin/src/magpie-admin.mjs';
import { createBindingOperations } from '../plugin/src/binding-operations.mjs';

const [baseUrl, keyFile, target] = process.argv.slice(2);
assert(baseUrl && keyFile && target && process.argv.length === 5,
  'explicit base URL, private key file and complete live target are required');
const root = temporaryPrivateDirectory(tmpdir(), 'mps-live-binding-profile-');
const realAdmin = createMagpieAdmin({ baseUrl, adminKey: readPairingAdminKey(keyFile) });
const original = await realAdmin.observe(target);
const proof = { root, mode: 'explicit-live-account-backend', health: 'unverified',
  checks: [], saveEntries: { change: 0, restore: 0 }, restored: false };
const record = check => { proof.checks.push(check); console.log(`PASS ${check}`); };
const same = (a, b) => a.kind === b.kind && (a.kind !== 'proxy' || a.value === b.value);
record('live target is uniquely selectable through the official Management API');
const sockets = new Set();
const listener = createServer(socket => {
  sockets.add(socket);
  socket.on('error', () => {});
  socket.once('close', () => sockets.delete(socket));
  socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  socket.setTimeout(250, () => socket.destroy());
});
listener.listen(0, '127.0.0.1');
await once(listener, 'listening');
const manager = createMagpieProfileManager({ configDirectory: root });
let store, operations, failure;
const identity = { provider: original.provider, identityKind: original.identityKind, identityKey: original.identityKey };
const admin = { ...realAdmin,
  saveProxy(...args) { proof.saveEntries.change++; return realAdmin.saveProxy(...args); },
  saveRestore(...args) { proof.saveEntries.restore++; return realAdmin.saveRestore(...args); },
};
async function restoreAndRelease() {
  let row = store.findBinding(identity);
  if (!row) return;
  if (row.pending) {
    await operations.reconcile(row.id, row.generation);
    row = store.getBinding(row.id);
  }
  if (row.phase === 'configObserved' && !row.pending) {
    const preview = await operations.previewRestore(row.id, row.generation);
    const restored = await operations.apply(preview.preview, true);
    if (restored.outcome !== 'confirmed') throw new Error('LIVE_RESTORE_REQUIRES_REVIEW');
    row = store.getBinding(row.id);
  }
  if (row.pending || !['draft', 'restored'].includes(row.phase))
    throw new Error('LIVE_RESTORE_REQUIRES_REVIEW');
  const observed = await realAdmin.observe(target);
  if (!same(observed.currentValue, original.currentValue) || observed.currentScope !== original.currentScope)
    throw new Error('LIVE_RESTORE_REQUIRES_REVIEW');
  const released = await operations.release(row.id, row.generation, true);
  if (released.status !== 'released') throw new Error('LIVE_RELEASE_REQUIRES_REVIEW');
  proof.restored = true;
}
try {
  store = await manager.open();
  operations = createBindingOperations({ store, admin });
  const source = store.addSource('Live acceptance fixture', 'https://example.invalid/live-acceptance');
  store.publishSubscription(store.beginRefresh(source), JSON.stringify({
    proxies: [{ name: 'Synthetic unreachable node', type: 'socks5', server: 'proxy.invalid', port: 1080 }],
  }));
  const node = store.view().nodes[0];
  const exitId = store.createExit('Rejecting acceptance exit', {
    source, revision: node.revision, node: node.id,
  }, listener.address().port);
  const draft = await operations.createDraft({ target, exitId, exitGeneration: 1,
    reviewedScope: original.currentScope });
  const preview = await operations.previewChange(draft.binding, draft.generation, exitId, 1);
  const beforeWrite = await realAdmin.observe(target);
  assert(same(beforeWrite.currentValue, original.currentValue) &&
    beforeWrite.currentScope === original.currentScope, 'live preview must not change the account');
  record('encrypted draft and preview leave the live account unchanged');
  const applied = await operations.apply(preview.preview, true);
  proof.applied = applied;
  if (applied.outcome !== 'confirmed') throw new Error('LIVE_BINDING_REQUIRES_REVIEW');
  const row = store.getBinding(draft.binding);
  const observed = await realAdmin.observe(target);
  assert(same(observed.currentValue, row.managedValue) &&
    observed.currentScope === row.reviewedScope, 'complete live save readback mismatch');
  record('one staged binding is confirmed by exact target and complete visible provider readback');
  await restoreAndRelease();
  record('reviewed original proxy and complete visible provider state restored and local binding released');
} catch (error) {
  failure = new Error(/^[A-Z][A-Z0-9_]{0,63}$/.test(error?.message ?? '')
    ? error.message : 'LIVE_VALIDATION_FAILED');
  proof.error = failure.message;
} finally {
  if (store && operations && !proof.restored) {
    try { await restoreAndRelease(); }
    catch { proof.recoveryRequired = true; }
  }
  let retained;
  try { retained = store?.findBinding(identity); } catch { proof.recoveryRequired = true; }
  await operations?.close();
  store?.close();
  for (const socket of sockets) socket.destroy();
  await new Promise(resolve => listener.close(resolve));
  const refPath = join(manager.root, 'default/key.ref');
  if (!retained && !proof.recoveryRequired && existsSync(refPath)) {
    const name = readFileSync(refPath, 'utf8');
    assert(/^[a-f0-9-]{36}$/.test(name), 'invalid test-owned profile key reference');
    const item = { service: 'magpie-proxy-subscription.profile.v1', name };
    await Bun.secrets.delete(item);
    assert.equal(await Bun.secrets.get(item), null);
    proof.testCredentialDeleted = true;
  } else if (retained) proof.recoveryRequired = true;
  writeFileSync(join(root, 'proof.json'), JSON.stringify(proof, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(proof, null, 2));
}
if (proof.recoveryRequired) throw new Error('LIVE_RESTORE_REQUIRES_REVIEW');
if (failure) throw failure;
