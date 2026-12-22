import { assertPrivateDirectory, assertPrivateFile } from './filesystem.mjs';
import { Database } from 'bun:sqlite';
import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { join } from 'node:path';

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

export const privateDirectory = assertPrivateDirectory;

export function openDatabase(root, secrets, existing = false) {
  privateDirectory(root, !existing);
  const path = join(root, 'profile.sqlite');
  const fd = openSync(path, (existing ? 0 : constants.O_CREAT) | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    const st = fstatSync(fd);
    try { assertPrivateFile(path,st); } catch { throw new Error('UNSAFE_DATABASE'); }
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
      } else if (version !== 1 && version !== 2 && version !== 3 && version !== 4 &&
          version !== 5 && version !== 6 && version !== 7 && version !== 8 && version !== 9 && version !== 10) throw new Error('UNSUPPORTED_SCHEMA');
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
      if (version < 4) db.exec(`
        ALTER TABLE sources ADD COLUMN refresh_interval_ms INTEGER NOT NULL DEFAULT 0
          CHECK(refresh_interval_ms=0 OR refresh_interval_ms BETWEEN 60000 AND 604800000);
        ALTER TABLE sources ADD COLUMN next_refresh_at INTEGER CHECK(next_refresh_at>=0);
        ALTER TABLE sources ADD COLUMN scheduled_attempt INTEGER;
        CREATE INDEX sources_refresh_due ON sources(next_refresh_at) WHERE refresh_interval_ms>0;
        PRAGMA user_version=4;
      `);
      if (version < 5) db.exec(`
        UPDATE sources SET status='error',last_error='INTERRUPTED',owner=NULL,scheduled_attempt=NULL WHERE status='fetching';
        PRAGMA user_version=5;
      `);
      if (version < 6) db.exec(`
        CREATE TABLE IF NOT EXISTS control_identity (
          id INTEGER PRIMARY KEY CHECK(id=1),
          token TEXT NOT NULL
        );
        PRAGMA user_version=6;
      `);
      if (version < 7) db.exec(`
        CREATE TABLE IF NOT EXISTS account_bindings (
          id TEXT PRIMARY KEY,
          identity_digest TEXT NOT NULL UNIQUE,
          exit_id TEXT NOT NULL REFERENCES exits(id) ON DELETE RESTRICT,
          pending_exit_id TEXT REFERENCES exits(id) ON DELETE RESTRICT,
          generation INTEGER NOT NULL CHECK(generation>=1),
          phase TEXT NOT NULL CHECK(phase IN ('draft','applying','configObserved','restored','conflict','unknown')),
          needs_review INTEGER NOT NULL DEFAULT 0 CHECK(needs_review IN (0,1)),
          payload TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS account_bindings_exit ON account_bindings(exit_id);
        PRAGMA user_version=7;
      `);
      if (version < 8) db.exec(`
        ALTER TABLE sources ADD COLUMN auto_name INTEGER NOT NULL DEFAULT 0 CHECK(auto_name IN (0,1));
        PRAGMA user_version=8;
      `);
      if (version < 9) db.exec(`
        CREATE TABLE IF NOT EXISTS default_proxy (
          id INTEGER PRIMARY KEY CHECK(id=1),
          generation INTEGER NOT NULL CHECK(generation>=1),
          exit_id TEXT NOT NULL REFERENCES exits(id) ON DELETE RESTRICT,
          pending_exit_id TEXT REFERENCES exits(id) ON DELETE RESTRICT,
          needs_review INTEGER NOT NULL CHECK(needs_review IN (0,1)),
          payload TEXT NOT NULL
        );
        PRAGMA user_version=9;
      `);
      if (version < 10) db.exec(`
        CREATE TABLE IF NOT EXISTS default_proxy_epoch (
          id INTEGER PRIMARY KEY CHECK(id=1),
          value INTEGER NOT NULL CHECK(value>=0)
        );
        INSERT OR IGNORE INTO default_proxy_epoch SELECT 1,COALESCE(MAX(generation),0) FROM default_proxy;
        PRAGMA user_version=10;
      `);
    }).immediate();
    return db;
  } catch (error) { db.close(); throw error; }
}
