import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { dlopen, FFIType } from 'bun:ffi';

// Darwin flock lifetime follows the open file description. Each store has a
// unique owner. Never recycle a pathname or guess liveness from PID or age.
const libc = dlopen('/usr/lib/libSystem.B.dylib', {
  flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
});
const pattern = /^refresh-[a-f0-9-]{36}\.lock$/;
function lock(path, create) {
  const flags = constants.O_RDWR | constants.O_NOFOLLOW | (create ? constants.O_CREAT | constants.O_EXCL : 0);
  const fd = openSync(path, flags, 0o600);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid() || (st.mode & 0o777) !== 0o600)
      throw new Error('UNSAFE_REFRESH_LOCK');
    if (libc.symbols.flock(fd, 2 | 4) === 0) return fd; // LOCK_EX | LOCK_NB
  } catch (error) { closeSync(fd); throw error; }
  closeSync(fd);
  return null; // Busy or indeterminate. Never cancel on this evidence.
}

// Call under BEGIN IMMEDIATE, as with creation of a new owner. A missing
// marker is conclusive only within this private, cooperative profile directory.
export function recoverRefreshes(db, directory) {
  const owners = new Set(db.query("SELECT DISTINCT owner FROM sources WHERE status='fetching'").all().map(r => r.owner));
  for (const name of readdirSync(directory)) if (pattern.test(name)) owners.add(name);
  let recovered = 0;
  for (const owner of owners) {
    if (!pattern.test(owner)) throw new Error('INVALID_REFRESH_OWNER');
    const path = join(directory, owner);
    let fd;
    try { fd = lock(path, false); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (fd === null) continue;
    try {
      recovered += db.query(`UPDATE sources SET status='error',last_error='INTERRUPTED',owner=NULL
        WHERE status='fetching' AND owner=?`).run(owner).changes;
      if (fd !== undefined) unlinkSync(path);
    } finally { if (fd !== undefined) closeSync(fd); }
  }
  return recovered;
}

export function refreshOwner(directory) {
  const name = `refresh-${randomUUID()}.lock`;
  const path = join(directory, name);
  let fd;
  return {
    name,
    acquire() {
      if (fd === undefined) {
        const handle = lock(path, true);
        if (handle === null) throw new Error('REFRESH_LOCK_UNAVAILABLE');
        fd = handle;
      }
      return name;
    },
    close() {
      if (fd === undefined) return;
      // Only the serialized recovery pass removes released markers.
      closeSync(fd);
      fd = undefined;
    },
  };
}
