import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { assertPrivateFile } from './filesystem.mjs';
const pattern = /^refresh-[a-f0-9-]{36}\.owner\.sqlite$/;
const application = 0x4d50534c;

// A dedicated SQLite connection holds BEGIN IMMEDIATE for the owner's lifetime.
// OS file locks release on process exit on all supported SQLite platforms.
function lock(path, create) {
  let created=false, db;
  try {
    if (create) {
      const fd=openSync(path,constants.O_RDWR|constants.O_NOFOLLOW|constants.O_CREAT|constants.O_EXCL,0o600);
      created=true;
      try {assertPrivateFile(path,fstatSync(fd));} finally {closeSync(fd);}
    } else {
      // Never open+close an external descriptor for an already held SQLite
      // file. POSIX close can release that process's fcntl locks on the inode.
      assertPrivateFile(path,lstatSync(path));
    }
    db=new Database(path,{strict:true,readwrite:true,create:false});
    db.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF;');
    if (create) db.exec(`PRAGMA journal_mode=DELETE; CREATE TABLE lease(id INTEGER PRIMARY KEY CHECK(id=1)); INSERT INTO lease VALUES(1); PRAGMA application_id=${application};`);
    if (db.query('PRAGMA application_id').get().application_id!==application || !db.query('SELECT 1 FROM lease WHERE id=1').get())
      throw new Error('UNSAFE_REFRESH_LOCK');
    try {db.exec('BEGIN IMMEDIATE');}
    catch(error) {if (error.code==='SQLITE_BUSY' || error.errno===5) {db.close();return null;}throw error;}
    return db;
  } catch(error) {
    db?.close();
    if (created) unlinkSync(path);
    throw error;
  }
}
export function recoverRefreshes(db, directory) {
  const owners=new Set(db.query("SELECT DISTINCT owner FROM sources WHERE status='fetching'").all().map(r=>r.owner));
  for(const name of readdirSync(directory)) if(pattern.test(name))owners.add(name);
  let recovered=0;
  for(const owner of owners) {
    if(!pattern.test(owner))throw new Error('INVALID_REFRESH_OWNER');
    const path=join(directory,owner);
    let held;
    try {held=lock(path,false);} catch(error) {if(error.code!=='ENOENT')throw error;}
    if(held===null)continue;
    try {
      recovered+=db.query(`UPDATE sources SET status='error',last_error='INTERRUPTED',owner=NULL,scheduled_attempt=NULL
        WHERE status='fetching' AND owner=?`).run(owner).changes;
    } finally {held?.close();}
    // Windows requires closing the descriptor before removing the file. The
    // profile writer transaction prevents another cooperative owner reusing it.
    if(held)unlinkSync(path);
  }
  return recovered;
}
export function refreshOwner(directory) {
  const name=`refresh-${randomUUID()}.owner.sqlite`,path=join(directory,name);
  let held;
  return {
    name,
    acquire() {if(!held){held=lock(path,true);if(!held)throw new Error('REFRESH_LOCK_UNAVAILABLE');}return name;},
    close() {held?.close();held=undefined;},
  };
}
