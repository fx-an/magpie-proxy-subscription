// THROWAWAY P0-B. Cooperative, private-directory lock; no stale takeover.
import { constants } from 'node:fs';
import { lstat, realpath, mkdir, open, readFile, readdir, unlink, rmdir } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

export class LeaseError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;

export async function acquireLease(privateRoot) {
  if (!isAbsolute(privateRoot)) throw new LeaseError('PRIVATE_ROOT_REQUIRED');
  const root = resolve(privateRoot);
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || await realpath(root) !== root ||
      (process.platform !== 'win32' && (rootStat.mode & 0o077) !== 0)) throw new LeaseError('PRIVATE_ROOT_REQUIRED');
  const directory = join(root, 'core.lease');
  try { await mkdir(directory, { mode: 0o700 }); }
  catch (err) {
    if (err.code === 'EEXIST') throw new LeaseError('LEASE_HELD');
    throw err;
  }
  // Creating the directory is the atomic exclusion point. A partial write or
  // crash leaves it in place: subsequent callers must refuse, not inspect PIDs.
  const directoryStat = await lstat(directory);
  const record = join(directory, 'owner.json');
  const nonce = randomBytes(32).toString('base64url');
  const contents = JSON.stringify({ version: 1, nonce });
  const fd = await open(record, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let recordStat;
  try { await fd.writeFile(contents); await fd.sync(); recordStat = await fd.stat(); }
  finally { await fd.close(); }
  let state = 'held';
  return Object.freeze({
    async release() {
      if (state !== 'held') throw new LeaseError(state === 'released' ? 'LEASE_ALREADY_RELEASED' : 'LEASE_NOT_RELEASABLE');
      state = 'releasing';
      try {
        // All parties must obey the no-takeover protocol. These identity checks
        // detect observed replacement/corruption; they are not an unlinkat-style
        // defense against a malicious same-user filesystem race.
        const nowRoot = await lstat(root);
        const nowDir = await lstat(directory);
        const nowRecord = await lstat(record);
        if (!sameFile(nowRoot, rootStat) || !sameFile(nowDir, directoryStat) || !nowDir.isDirectory() ||
            !nowRecord.isFile() || nowRecord.isSymbolicLink() || !sameFile(nowRecord, recordStat) ||
            await readFile(record, 'utf8') !== contents ||
            (await readdir(directory)).join(',') !== 'owner.json') throw new LeaseError('LEASE_OWNERSHIP_LOST');
        await unlink(record);
        // No recursive removal: an unexpected entry or replacement fails closed.
        await rmdir(directory);
        state = 'released';
      } catch (err) {
        state = 'invalid';
        throw err instanceof LeaseError ? err : new LeaseError('LEASE_OWNERSHIP_LOST');
      }
    },
  });
}
