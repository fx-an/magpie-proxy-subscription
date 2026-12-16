import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync,
  readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertPrivateDirectory, assertPrivateFile, createPrivateDirectory } from './filesystem.mjs';

const same = (a, b) => a.dev === b.dev && a.ino === b.ino;

// A crash leaves this lease in place. There is deliberately no PID-based
// takeover, stale-directory deletion, detached supervisor or implicit recovery.
export function acquireRuntimeOwner(root) {
  assertPrivateDirectory(root);
  const directory = join(root, 'runtime.owner');
  try { createPrivateDirectory(directory); }
  catch { throw new Error('RUNTIME_OWNER_UNAVAILABLE'); }
  const rootStat = lstatSync(root), directoryStat = lstatSync(directory);
  const record = join(directory, 'owner.json');
  const text = JSON.stringify({ version: 1, nonce: randomBytes(32).toString('base64url') });
  let fd, recordStat;
  try {
    fd = openSync(record, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    writeFileSync(fd, text); fsyncSync(fd);
    recordStat = fstatSync(fd); assertPrivateFile(record, recordStat);
  } catch { throw new Error('RUNTIME_OWNER_UNAVAILABLE'); }
  finally { if (fd !== undefined) closeSync(fd); }
  let released = false;
  return Object.freeze({
    release() {
      if (released) return;
      try {
        assertPrivateDirectory(root); assertPrivateDirectory(directory);
        const nowRecord = lstatSync(record);
        assertPrivateFile(record, nowRecord);
        if (!same(rootStat, lstatSync(root)) || !same(directoryStat, lstatSync(directory)) ||
            !same(recordStat, nowRecord) || nowRecord.size !== Buffer.byteLength(text) ||
            readFileSync(record, 'utf8') !== text ||
            readdirSync(directory).join(',') !== 'owner.json') throw new Error();
        unlinkSync(record); rmdirSync(directory);
        released = true;
      } catch { throw new Error('RUNTIME_OWNERSHIP_LOST'); }
    },
  });
}
