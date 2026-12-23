import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync,
  readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { assertPrivateDirectory, assertPrivateFile, createPrivateDirectory } from './filesystem.mjs';

const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
const application = 0x4d505352;
// Keep the connection strongly reachable until explicit release, even if a
// caller drops its lease handle. Losing a JS handle must not release ownership
// while the process can still have running cores.
const held = new Map();

// Keep this database at a stable inode, including after a graceful close.
// SQLite releases its OS locks on process death. PID reuse, timestamps and
// whether a local port happens to answer are not evidence of ownership.
function acquireLock(root) {
  const path = join(root, 'runtime.lock.sqlite');
  if (held.has(path)) throw new Error('RUNTIME_OWNER_UNAVAILABLE');
  let db;
  try {
    try {
      const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { assertPrivateFile(path, fstatSync(fd)); } finally { closeSync(fd); }
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
    // Do not open+close an unrelated fd for an existing SQLite file. POSIX
    // close could release another connection's fcntl locks in this process.
    const stat = lstatSync(path);
    assertPrivateFile(path, stat);
    db = new Database(path, { strict: true, readwrite: true, create: false });
    db.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;');
    db.exec('BEGIN IMMEDIATE');
    if (db.query('PRAGMA application_id').get().application_id === 0 &&
        !db.query('SELECT 1 FROM sqlite_master LIMIT 1').get()) {
      db.exec(`CREATE TABLE runtime_lock(id INTEGER PRIMARY KEY CHECK(id=1));
        INSERT INTO runtime_lock VALUES(1); PRAGMA application_id=${application};`);
      db.exec('COMMIT');
      db.exec('BEGIN IMMEDIATE');
    }
    if (db.query('PRAGMA application_id').get().application_id !== application ||
        !db.query('SELECT 1 FROM runtime_lock WHERE id=1').get() ||
        !same(stat, lstatSync(path))) throw new Error();
    if (!db.inTransaction) throw new Error();
    held.set(path, db);
    let closed = false;
    return () => {
      if (closed) return;
      db.close(); closed = true; held.delete(path);
    };
  } catch {
    db?.close();
    throw new Error('RUNTIME_OWNER_UNAVAILABLE');
  }
}

function recoverRecord(root, directory) {
  assertPrivateDirectory(directory);
  const file = join(directory, 'owner.json'), stat = lstatSync(file);
  assertPrivateFile(file, stat);
  if (stat.size > 256 || readdirSync(directory).join(',') !== 'owner.json') throw new Error();
  const text = readFileSync(file, 'utf8'), row = JSON.parse(text);
  // Legacy v1 owners never held the OS lock, so a free lock cannot prove
  // they have stopped. Preserve legacy, malformed and foreign records.
  if (row.version !== 2 || !/^[A-Za-z0-9_-]{43}$/.test(row.nonce) ||
      Object.keys(row).sort().join(',') !== 'nonce,version') throw new Error();
  renameSync(directory, join(root, `recovered-owner-${randomBytes(16).toString('hex')}`));
}

export function acquireRuntimeOwner(root) {
  assertPrivateDirectory(root);
  const directory = join(root, 'runtime.owner');
  const unlock = acquireLock(root);
  try {
    try { createPrivateDirectory(directory); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      recoverRecord(root, directory);
      createPrivateDirectory(directory);
    }
  } catch { unlock(); throw new Error('RUNTIME_OWNER_UNAVAILABLE'); }
  const rootStat = lstatSync(root), directoryStat = lstatSync(directory);
  const record = join(directory, 'owner.json');
  const text = JSON.stringify({ version: 2, nonce: randomBytes(32).toString('base64url') });
  let fd, recordStat;
  try {
    fd = openSync(record, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    writeFileSync(fd, text); fsyncSync(fd);
    recordStat = fstatSync(fd); assertPrivateFile(record, recordStat);
  } catch { unlock(); throw new Error('RUNTIME_OWNER_UNAVAILABLE'); }
  finally { if (fd !== undefined) closeSync(fd); }
  let released = false;
  return Object.freeze({
    // The interrupted runtime has synchronously revoked its gateways and
    // cannot publish or start again. Keep its records and work directories.
    abandon() { unlock(); },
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
        unlock();
      } catch { throw new Error('RUNTIME_OWNERSHIP_LOST'); }
    },
  });
}
