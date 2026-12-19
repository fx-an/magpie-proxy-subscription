// Explicit authorized live-account acceptance. Creates one temporary local
// administration key using the official CLI, runs the installed native page,
// then revokes only that key and deletes its private file. Never run by CI.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const [binary, baseUrl, target, config] = process.argv.slice(2);
assert(binary?.startsWith('/') && baseUrl && target && config?.startsWith('/') &&
  process.argv.length === 6, 'explicit binary, gateway URL, authorized target and real config directory required');
assert.equal(realpathSync(config), config);
const root = realpathSync(mkdtempSync(join(tmpdir(), 'mps-live-native-key-')));
const name = `mps-native-validation-${randomBytes(8).toString('hex')}`;
const key = randomBytes(32).toString('base64url');
const file = join(root, 'admin.key');
const receipt = join(root, 'proof.json');
const configFile = join(config, 'caller-keys.json');
writeFileSync(file, key, { mode: 0o600 });
const keys = () => JSON.parse(readFileSync(configFile, 'utf8'));
const cli = (...args) => execFileSync(binary, ['gateway-key', ...args], {
  env: process.env, encoding: 'utf8', timeout: 30000,
  ...(args[0] === 'add' ? { input: `${key}\n` } : {}),
});
const proof = { root, mode: 'explicit-live-native-key-owner', childSucceeded: false };
let id;
console.log(`Temporary live-native key receipt ${receipt}`);
try {
  cli('add', name, '--key', '-');
  const created = keys().filter(row => row.name === name);
  assert.equal(created.length, 1);
  id = created[0].id;
  proof.keyId = id;
  writeFileSync(receipt, JSON.stringify(proof, null, 2), { mode: 0o600 });
  cli('admin', id, 'local');
  const child = spawn(process.execPath, [
    fileURLToPath(new URL('./page-installed-accounts.mjs', import.meta.url)),
    binary, '--live', baseUrl, file, target,
  ], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { text += chunk; });
  const [code] = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (...args) => resolve(args));
  });
  console.log(text);
  proof.childSucceeded = code === 0;
  assert.equal(code, 0, 'LIVE_NATIVE_VALIDATION_REQUIRES_REVIEW');
} finally {
  // Recover this unique test-created key after a lost CLI acknowledgement.
  if (!id && existsSync(configFile)) {
    const created = keys().filter(row => row.name === name);
    assert(created.length <= 1);
    id = created[0]?.id;
  }
  if (id) {
    cli('remove', id);
    assert.equal(keys().some(row => row.id === id), false);
    proof.managementKeyRevoked = true;
  }
  if (existsSync(file)) unlinkSync(file);
  assert.equal(existsSync(file), false);
  proof.managementKeyFileDeleted = true;
  writeFileSync(receipt, JSON.stringify(proof, null, 2), { mode: 0o600 });
  console.log('PASS temporary live-native management key revoked and private file deleted');
}
