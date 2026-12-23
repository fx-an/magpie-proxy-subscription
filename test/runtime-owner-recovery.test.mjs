import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireRuntimeOwner } from '../plugin/src/runtime-owner.mjs';
import { createPrivateDirectory, temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';

function fixture(t) {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-owner-recovery-'), leases = [];
  t.after(() => { for (const lease of leases) lease.abandon(); rmSync(root, { recursive: true, force: true }); });
  return { root, acquire() { const lease = acquireRuntimeOwner(root); leases.push(lease); return lease; } };
}
async function worker(t, root) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./runtime-owner-worker.mjs', import.meta.url)), root],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, BUN_INSTALL_AUTO: 'disable' } });
  const done = new Promise(resolve => child.once('close', resolve));
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await done; });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.resume();
  const end = Date.now() + 10000;
  while (!output.includes('ready\n') && child.exitCode === null && child.signalCode === null) {
    if (Date.now() > end) throw new Error('TEST_OWNER_TIMEOUT');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return { child, done, ready: output.includes('ready\n') };
}

test('runtime lock persists after close and serializes independent handles in one process', t => {
  const f = fixture(t), first = f.acquire();
  assert.throws(() => f.acquire(), /RUNTIME_OWNER_UNAVAILABLE/);
  first.release();
  assert.equal(existsSync(join(f.root, 'runtime.lock.sqlite')), true);
  assert.equal(existsSync(join(f.root, 'runtime.owner')), false);
  f.acquire().release();
  assert.deepEqual(readdirSync(f.root), ['runtime.lock.sqlite']);
});

test('SIGKILL releases the OS lock and exactly one of two replacement processes wins', { timeout: 120000 }, async t => {
  const f = fixture(t), old = await worker(t, f.root);
  assert.equal(old.ready, true);
  const before = readFileSync(join(f.root, 'runtime.owner/owner.json'));
  old.child.kill('SIGKILL'); await old.done;
  const replacements = await Promise.all([worker(t, f.root), worker(t, f.root)]);
  assert.equal(replacements.filter(row => row.ready).length, 1);
  assert.throws(() => f.acquire(), /RUNTIME_OWNER_UNAVAILABLE/);
  const history = readdirSync(f.root).filter(name => name.startsWith('recovered-owner-'));
  assert.equal(history.length, 1);
  assert.deepEqual(readFileSync(join(f.root, history[0], 'owner.json')), before);
  for (const row of replacements) {
    if (row.ready) row.child.kill('SIGKILL');
    await row.done;
  }
});

test('interruption preserves work material and a fresh owner cannot be released by the old handle', t => {
  const f = fixture(t), old = f.acquire();
  const stage = join(f.root, 'core-runtime-preserved');
  createPrivateDirectory(stage);
  writeFileSync(join(stage, 'config.json'), 'private-synthetic-material', { mode: 0o600 });
  const before = readFileSync(join(f.root, 'runtime.owner/owner.json'));
  old.abandon();
  const replacement = f.acquire(), current = readFileSync(join(f.root, 'runtime.owner/owner.json'));
  assert.notDeepEqual(current, before);
  assert.throws(() => old.release(), /RUNTIME_OWNERSHIP_LOST/);
  assert.deepEqual(readFileSync(join(f.root, 'runtime.owner/owner.json')), current);
  assert.equal(readFileSync(join(stage, 'config.json'), 'utf8'), 'private-synthetic-material');
  replacement.release();
});

test('legacy owners, unknown contents and malformed records remain untouched', t => {
  for (const kind of ['legacy', 'unknown', 'malformed']) {
    const f = fixture(t), directory = join(f.root, 'runtime.owner');
    createPrivateDirectory(directory);
    const text = kind === 'malformed' ? '{' : JSON.stringify({ version: kind === 'legacy' ? 1 : 2, nonce: 'a'.repeat(43) });
    writeFileSync(join(directory, 'owner.json'), text, { mode: 0o600 });
    if (kind === 'unknown') writeFileSync(join(directory, 'unknown'), 'preserved', { mode: 0o600 });
    assert.throws(() => f.acquire(), /RUNTIME_OWNER_UNAVAILABLE/);
    assert.equal(readFileSync(join(directory, 'owner.json'), 'utf8'), text);
    assert.equal(readdirSync(f.root).some(name => name.startsWith('recovered-owner-')), false);
  }
});

test('a substituted database or symlink never becomes an ownership authority', t => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'runtime.lock.sqlite'), 'unrelated-data', { mode: 0o600 });
  assert.throws(() => f.acquire(), /RUNTIME_OWNER_UNAVAILABLE/);
  assert.equal(readFileSync(join(f.root, 'runtime.lock.sqlite'), 'utf8'), 'unrelated-data');
  if (process.platform !== 'win32') {
    const g = fixture(t), target = join(g.root, 'target');
    writeFileSync(target, '', { mode: 0o600 });
    symlinkSync(target, join(g.root, 'runtime.lock.sqlite'));
    assert.throws(() => g.acquire(), /RUNTIME_OWNER_UNAVAILABLE/);
    assert.equal(readFileSync(target, 'utf8'), '');
  }
});
