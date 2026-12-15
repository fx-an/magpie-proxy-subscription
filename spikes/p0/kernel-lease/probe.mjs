// THROWAWAY Darwin/Bun-only mechanism probe, NOT a replacement product lease.
// No real core, network, daemon, PID takeover, unlink or unlock operation.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { constants, openSync, closeSync, fstatSync, lstatSync, mkdtempSync, chmodSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { dlopen, FFIType } from 'bun:ffi';

assert.equal(process.platform, 'darwin', 'This probe only covers Darwin flock');
const self = fileURLToPath(import.meta.url);
const runtime = fileURLToPath(new URL('../../../runtime/', import.meta.url)).replace(/\/$/, '');
const lib = dlopen('/usr/lib/libSystem.B.dylib', { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } });
const LOCK_EX_NB = 2 | 4;
async function until(check, timeout = 4000) {
  const end = performance.now() + timeout;
  do { const value = check(); if (value) return value; await delay(10); } while (performance.now() < end);
  throw new Error('Owned fixture deadline exceeded');
}
function ownedRoot(path) {
  assert.equal(dirname(resolve(path)), runtime);
  assert.match(basename(path), /^p0-kernel-lease-[A-Za-z0-9]+$/);
  const st = lstatSync(path);
  assert.ok(st.isDirectory() && !st.isSymbolicLink());
  assert.equal(st.uid, process.getuid());
  assert.equal(st.mode & 0o777, 0o700);
  return path;
}
function descriptor(root) {
  const fd = openSync(join(root, 'lease'), constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  const st = fstatSync(fd);
  assert.ok(st.isFile()); assert.equal(st.uid, process.getuid()); assert.equal(st.mode & 0o777, 0o600);
  return fd;
}
const mode = process.argv[2];
if (mode === 'fake-core') {
  const root = ownedRoot(process.argv[3]), nonce = process.argv[4];
  // Deliberately do not close/unlock fd 3. Only process exit may release it.
  const st = fstatSync(3);
  assert.ok(st.isFile()); assert.equal(st.ino, lstatSync(join(root, 'lease')).ino);
  writeFileSync(join(root, 'ready'), JSON.stringify({ nonce, inode: st.ino }) + '\n', { flag: 'wx', mode: 0o600 });
  await until(() => existsSync(join(root, 'stop')) && readFileSync(join(root, 'stop'), 'utf8') === nonce, 10000);
  process.exit(0);
} else if (mode === 'owner') {
  const root = ownedRoot(process.argv[3]), nonce = process.argv[4];
  const fd = descriptor(root);
  assert.equal(lib.symbols.flock(fd, LOCK_EX_NB), 0);
  const child = spawn(process.execPath, [self, 'fake-core', root, nonce], {
    // Extra numeric stdio duplicates this open-file description into child fd3.
    stdio: ['ignore', 'ignore', 'ignore', fd], env: {}, detached: false,
  });
  await once(child, 'spawn');
  closeSync(fd); // Close only: LOCK_UN here would also unlock the child's copy.
  const proof = await until(() => {
    if (!existsSync(join(root, 'ready'))) return;
    const text = readFileSync(join(root, 'ready'), 'utf8');
    if (!text.endsWith('\n')) return; // Do not parse between create and write.
    return JSON.parse(text);
  });
  assert.equal(proof.nonce, nonce);
  process.stdout.write(JSON.stringify({ parentDescriptorClosed: true, inode: proof.inode }) + '\n');
  await once(child, 'exit');
} else {
  assert.equal(mode, undefined, 'Only this fixed fake-core fixture is executable');
  const root = ownedRoot(mkdtempSync(join(runtime, 'p0-kernel-lease-')));
  chmodSync(root, 0o700);
  const nonce = randomUUID();
  let owner, contender;
  try {
    owner = spawn(process.execPath, [self, 'owner', root, nonce], { stdio: ['ignore', 'pipe', 'pipe'], env: {}, detached: false });
    let stdout = '', stderr = '';
    owner.stdout.on('data', data => { stdout += data; }); owner.stderr.on('data', data => { stderr += data; });
    const proof = await until(() => {
      if (owner.exitCode !== null || owner.signalCode !== null) throw new Error('Owned launcher exited: ' + stderr);
      if (stdout.includes('\n')) return JSON.parse(stdout.split('\n')[0]);
    });
    assert.equal(proof.parentDescriptorClosed, true);
    contender = descriptor(root);
    assert.equal(fstatSync(contender).ino, proof.inode);
    assert.equal(lib.symbols.flock(contender, LOCK_EX_NB), -1, 'Live fake core must exclude another owner');
    const exited = once(owner, 'exit');
    assert.equal(owner.kill('SIGKILL'), true); // Only the ChildProcess we spawned.
    const [, signal] = await exited; assert.equal(signal, 'SIGKILL');
    assert.equal(lib.symbols.flock(contender, LOCK_EX_NB), -1, 'Owner death must not release its still-live child lock');
    writeFileSync(join(root, 'stop'), nonce, { flag: 'wx', mode: 0o600 });
    await until(() => lib.symbols.flock(contender, LOCK_EX_NB) === 0);
    assert.equal(lstatSync(join(root, 'lease')).ino, proof.inode, 'Never unlink or replace the lease inode');
    console.log({ fakeOnly: true, extraDescriptorInherited: true, parentClosedItsCopy: true,
      contenderExcluded: true, ownerCrashStillExcluded: true, coreExitAllowsReacquire: true, inodeUnchanged: true });
  } finally {
    // Fixed files in our verified mkdtemp root only; no process-name/PID search.
    if (!existsSync(join(root, 'stop'))) writeFileSync(join(root, 'stop'), nonce, { flag: 'wx', mode: 0o600 });
    if (owner && owner.exitCode === null && owner.signalCode === null) {
      const exited = once(owner, 'exit'); owner.kill('SIGTERM'); await exited;
    }
    if (contender !== undefined) closeSync(contender);
    lib.close();
  }
}
