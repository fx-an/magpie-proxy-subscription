// THROWAWAY Darwin/Bun mechanism candidate; cooperative same-UID private directory.
// No unlink, LOCK_UN, PID takeover or fallback to a different lease mechanism.
import assert from 'node:assert/strict';
import { constants, openSync, closeSync, fstatSync, lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { dlopen, FFIType } from 'bun:ffi';

assert.equal(process.platform, 'darwin', 'Kernel-fd candidate requires Darwin');
const library = dlopen('/usr/lib/libSystem.B.dylib', {
  flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
}); // A failed FFI load fails module loading; never silently downgrade.

export function acquireKernelDescriptor(root) {
  assert.ok(isAbsolute(root) && realpathSync(root) === root);
  const directory = lstatSync(root);
  assert.ok(directory.isDirectory() && !directory.isSymbolicLink());
  assert.equal(directory.uid, process.getuid());
  assert.equal(directory.mode & 0o777, 0o700);
  const fd = openSync(join(root, 'core.kernel-lease'), constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  let closed = false;
  const close = () => { if (!closed) { closeSync(fd); closed = true; } };
  try {
    const stat = fstatSync(fd);
    assert.ok(stat.isFile());
    assert.equal(stat.uid, process.getuid());
    assert.equal(stat.mode & 0o777, 0o600);
    assert.equal(stat.nlink, 1);
    if (library.symbols.flock(fd, 2 | 4) !== 0) {
      const error = new Error('KERNEL_LEASE_UNAVAILABLE');
      error.code = 'KERNEL_LEASE_UNAVAILABLE';
      throw error; // Busy/other flock failure both refuse; do not guess errno.
    }
    return { fd, inode: stat.ino, device: stat.dev, close };
  } catch (error) { close(); throw error; }
}
