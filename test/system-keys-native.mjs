// Explicit local OS credential experiment. Creates one random test-owned item,
// uses no existing account credentials, and deletes that exact item on exit.
// Never imported or run by the ordinary backend suite.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { createMagpieProfileManager } from '../plugin/src/magpie-profile.mjs';
import { backupProfile, restoreProfile, openManagedProfile, systemKeys } from '../plugin/src/managed.mjs';

assert(['darwin', 'linux', 'win32'].includes(process.platform));
assert.equal(typeof Bun.secrets?.delete, 'function', 'OS secret deletion API required before creation');
const root = temporaryPrivateDirectory(tmpdir(), 'mps-system-keys-');
const provider = systemKeys(Object.fromEntries(['get', 'set'].map(method => [method, async options => {
  try { return await Bun.secrets[method](options); }
  catch (error) {
    const message = String(error.message).replaceAll(options.value ?? '\0', '[redacted]');
    console.error(`OS credential ${method} failed`, error.code ?? error.name, message);
    throw error;
  }
}])));
const manager = createMagpieProfileManager({ configDirectory: root, provider });
const profile = join(manager.root, 'default');
const refPath = join(profile, 'key.ref');
const handles = [];
let reference, primaryError;
const checks = [];
const record = message => { checks.push(message); console.log(`PASS ${message}`); };
try {
  const store = await manager.open();
  handles.push(store);
  reference = readFileSync(refPath, 'utf8');
  assert.match(reference, /^[0-9a-f-]{36}$/);
  const source = store.addSource('System credential test', 'https://catalog.invalid/?token=synthetic');
  store.publishSubscription(store.beginRefresh(source), JSON.stringify({
    proxies: [{ name: 'Test Node', type: 'socks5', server: 'proxy.invalid', port: 1080 }],
  }));
  const identity = createHash('sha256').update(store.controlToken()).digest('hex');
  record('managed profile created using a fresh real OS credential item');
  store.close();
  const script = `
    import assert from 'node:assert/strict';
    import { createHash } from 'node:crypto';
    import { createMagpieProfileManager } from ${JSON.stringify(new URL('../plugin/src/magpie-profile.mjs', import.meta.url).href)};
    const store = await createMagpieProfileManager({ configDirectory: process.env.MPS_TEST_CONFIG }).open();
    try {
      assert.equal(store.view().sources.length, 1);
      assert.equal(store.view().nodes.length, 1);
      assert.equal(createHash('sha256').update(store.controlToken()).digest('hex'), process.env.MPS_TEST_IDENTITY);
      console.log('reopened');
    } finally { store.close(); }
  `;
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script], {
      env: { ...process.env, MPS_TEST_CONFIG: root, MPS_TEST_IDENTITY: identity },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let text = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
    child.stdout.setEncoding('utf8').on('data', chunk => { text += chunk; });
    child.stderr.resume();
    child.on('error', reject);
    child.on('close', code => {
      clearTimeout(timer);
      code === 0 && text.trim() === 'reopened' ? resolve() : reject(new Error('OS_KEY_REOPEN_FAILED'));
    });
  });
  record('new Bun process reopened the same profile and control identity from the OS credential store');
  const backup = await backupProfile(manager.root, 'default', provider, root);
  const restored = await restoreProfile(manager.root, 'restored', provider, backup);
  // restoreProfile returns the destination path, opening remains explicit.
  assert(restored);
  const reopened = await openManagedProfile(manager.root, 'restored', provider);
  handles.push(reopened);
  assert.notEqual(createHash('sha256').update(reopened.controlToken()).digest('hex'), identity);
  assert.equal(reopened.view().nodes.length, 1);
  record('encrypted backup restored using the OS credential with a new independent control identity');
} catch (error) {
  primaryError = error;
} finally {
  for (const handle of handles) handle.close();
  // Creation can lose its acknowledgement. The exact random key.ref is the
  // only item this experiment may touch during cleanup.
  if (!reference && existsSync(refPath)) reference = readFileSync(refPath, 'utf8');
  if (reference) {
    assert.match(reference, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await Bun.secrets.delete({ service: 'magpie-proxy-subscription.profile.v1', name: reference });
    assert.equal(await provider.read(reference), null);
    record('only the experiment-owned OS credential item was deleted and readback confirms absence');
  }
  const report = { platform: process.platform, arch: process.arch, bun: Bun.version, checks,
    passed: !primaryError, temporaryDirectory: root };
  writeFileSync(process.env.MPS_KEY_PROOF ?? new URL('../runtime/system-keys-native-proof.json', import.meta.url),
    JSON.stringify(report, null, 2), { mode: 0o600 });
  rmSync(root, { recursive: true, force: true });
}
if (primaryError) throw primaryError;
