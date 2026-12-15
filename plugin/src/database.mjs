import { Database } from 'bun:sqlite';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const schema = `
CREATE TABLE meta (check_value TEXT NOT NULL);
CREATE TABLE sources (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 1, attempt INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'idle', last_error TEXT, attempted INTEGER, succeeded INTEGER
);
CREATE TABLE revisions (
  source TEXT REFERENCES sources(id), revision INTEGER, digest TEXT NOT NULL,
  PRIMARY KEY(source, revision)
);
CREATE TABLE nodes (
  source TEXT, revision INTEGER, id TEXT, name TEXT NOT NULL, protocol TEXT NOT NULL, payload TEXT NOT NULL,
  PRIMARY KEY(source, revision, id), FOREIGN KEY(source, revision) REFERENCES revisions(source, revision)
);
CREATE TABLE retired_ports (port INTEGER PRIMARY KEY);
CREATE TABLE exits (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL, revision INTEGER NOT NULL, node TEXT NOT NULL,
  port INTEGER UNIQUE NOT NULL CHECK(port BETWEEN 1024 AND 65535), auth TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 0, retired INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(source, revision, node) REFERENCES nodes(source, revision, id)
);
PRAGMA user_version = 1;`;

export function privateDirectory(root, create = false) {
  if (process.platform !== 'darwin' || !isAbsolute(root)) throw new Error('UNSUPPORTED_PROFILE');
  if (create) mkdirSync(root, { mode: 0o700, recursive: true });
  const dir = lstatSync(root);
  if (!dir.isDirectory() || realpathSync(root) !== root || dir.uid !== process.getuid() || (dir.mode & 0o777) !== 0o700)
    throw new Error('UNSAFE_DIRECTORY');
}

export function openDatabase(root, secrets, existing = false) {
  privateDirectory(root, !existing);
  const path = join(root, 'profile.sqlite');
  const fd = openSync(path, (existing ? 0 : constants.O_CREAT) | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid() || st.nlink !== 1 || (st.mode & 0o777) !== 0o600)
      throw new Error('UNSAFE_DATABASE');
  } finally { closeSync(fd); }
  const db = new Database(path, { strict: true, readwrite: true, create: false });
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;');
    db.transaction(() => {
      const version = db.query('PRAGMA user_version').get().user_version;
      if (version === 0 && !existing) {
        if (db.query('SELECT 1 FROM sqlite_master LIMIT 1').get()) throw new Error('UNKNOWN_DATABASE');
        db.exec(schema);
        db.query('INSERT INTO meta VALUES (?)').run(secrets.seal('profile', 'v1'));
      } else if (version !== 1 && version !== 2 && version !== 3) throw new Error('UNSUPPORTED_SCHEMA');
      const check = db.query('SELECT check_value FROM meta').get();
      if (secrets.open('profile', check?.check_value) !== 'v1') throw new Error('PROFILE_MISMATCH');
      // Verify the old key before any migration. Upgrade with v1 hosts stopped.
      if (version < 2) db.exec(`
        ALTER TABLE sources ADD COLUMN owner TEXT;
        UPDATE sources SET status='error',last_error='INTERRUPTED' WHERE status='fetching';
        CREATE INDEX exits_snapshot ON exits(source,revision);
        PRAGMA user_version=2;
      `);
      if (version < 3) db.exec(`
        ALTER TABLE revisions ADD COLUMN metadata TEXT;
        PRAGMA user_version=3;
      `);
    }).immediate();
    return db;
  } catch (error) { db.close(); throw error; }
}
