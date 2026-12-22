import { assertPrivateFile, createPrivateDirectory } from './filesystem.mjs';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase, privateDirectory } from './database.mjs';
import { decodeBindingRow, managedBindingValue } from './binding-records.mjs';
import { readCatalog } from './catalog.mjs';
import { openStore } from './store.mjs';
import { vault } from './vault.mjs';
import { readDefaultProxyRow } from './default-proxy-record.mjs';

const magic = 'MPS1';
const maxBytes = 64 * 1024 * 1024;
const refPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const service = 'magpie-proxy-subscription.profile.v1';

// Only invoked by an explicit backend request. Each new profile owns a fresh
// random account, independent of the human-readable directory name.
export function systemKeys(api = Bun.secrets) {
  if (!['darwin','linux','win32'].includes(process.platform)) throw new Error('UNSUPPORTED_PROFILE');
  return {
    async read(name) {
      const value = await api.get({ service, name });
      if (value === null) return null;
      if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Error('INVALID_KEY');
      return Buffer.from(value, 'base64url');
    },
    async create(name, key) {
      if (await api.get({ service, name }) !== null) throw new Error('KEY_EXISTS');
      await api.set({ service, name, value: key.toString('base64url') });
    },
  };
}

// Retained for callers that explicitly select the macOS adapter.
export function macOSKeys(api = Bun.secrets) {
  if (process.platform !== 'darwin') throw new Error('UNSUPPORTED_PROFILE');
  return systemKeys(api);
}

function location(base, id) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id)) throw new Error('INVALID_PROFILE_ID');
  privateDirectory(base);
  return join(base, id);
}
function reserve(path) {
  try { createPrivateDirectory(path); }
  catch (error) { if (error.code === 'EEXIST') throw new Error('PROFILE_EXISTS'); throw error; }
}
function writeNew(path, bytes) {
  const fd = openSync(path, 'wx', 0o600);
  try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
}
function readPrivate(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    assertPrivateFile(path,st);
    if (st.size > limit) throw new Error('UNSAFE_PROFILE_FILE');
    const bytes = readFileSync(fd);
    if (bytes.length !== st.size) throw new Error('FILE_CHANGED');
    return bytes;
  } finally { closeSync(fd); }
}
async function withKey(provider, ref, fn) {
  if (!refPattern.test(ref)) throw new Error('INVALID_KEY_REFERENCE');
  let key;
  try { key = await provider.read(ref); } catch { throw new Error('KEY_UNAVAILABLE'); }
  if (key === null) throw new Error('KEY_MISSING');
  if (!(key instanceof Uint8Array) || key.byteLength !== 32) throw new Error('KEY_UNAVAILABLE');
  // Providers return an owned copy, never a shared view of their storage.
  try { return fn(key); } finally { key.fill(0); }
}

export async function createManagedProfile(base, id, provider) {
  const root = location(base, id);
  reserve(root); // Elect a single creator before any asynchronous key access.
  const ref = randomUUID();
  const key = randomBytes(32);
  try {
    writeNew(join(root, 'key.ref'), ref);
    // Persist the empty, key-checked database before contacting the provider.
    // A lost acknowledgement can then be resolved by ordinary read-only key
    // lookup, without creating a replacement database or a second account.
    openStore(root, key).close();
    try { await provider.create(ref, key); } catch { throw new Error('KEY_CREATE_UNCONFIRMED'); }
    const store = await withKey(provider, ref, saved => {
      if (!timingSafeEqual(saved, key)) throw new Error('KEY_CREATE_UNCONFIRMED');
      return openStore(root, saved, true);
    });
    try { writeNew(join(root, 'profile.ready'), Buffer.from('1')); }
    catch (error) { store.close(); throw error; }
    return store;
  } finally { key.fill(0); }
}

export async function openManagedProfile(base, id, provider) {
  const root = location(base, id);
  privateDirectory(root);
  const ref = readPrivate(join(root, 'key.ref'), 36).toString();
  return withKey(provider, ref, key => openStore(root, key, true));
}

// Snapshot the committed database under one SQLite transaction. No plaintext
// SQLite image is staged in the backup directory. Header doubles as GCM AAD.
export async function backupProfile(base, id, provider, destination) {
  const root = location(base, id);
  privateDirectory(root);
  privateDirectory(destination);
  const ref = readPrivate(join(root, 'key.ref'), 36).toString();
  return withKey(provider, ref, key => {
    const secrets = vault(key);
    let db, bytes;
    try {
      db = openDatabase(root, secrets, true);
      bytes = db.transaction(() => {
        const pages = db.query('PRAGMA page_count').get().page_count;
        const size = db.query('PRAGMA page_size').get().page_size;
        if (pages * size > maxBytes) throw new Error('BACKUP_TOO_LARGE');
        verify(db, secrets);
        return db.serialize();
      })();
      const header = magic + ref;
      const sealed = secrets.encrypt(header, bytes);
      const file = join(destination, `${randomUUID()}.mps`);
      const tmp = file + '.partial';
      writeNew(tmp, Buffer.concat([Buffer.from(header), sealed]));
      renameSync(tmp, file);
      return file;
    } finally { bytes?.fill(0); secrets.destroy(); db?.close(); }
  });
}

function verify(db, secrets) {
  const invalid = () => { throw new Error('INVALID_SNAPSHOT'); };
  if (db.query('PRAGMA integrity_check').get()?.integrity_check !== 'ok' || db.query('PRAGMA foreign_key_check').get()) invalid();
  if (db.query(`SELECT 1 FROM sources s WHERE revision<>0 AND NOT EXISTS
      (SELECT 1 FROM revisions r WHERE r.source=s.id AND r.revision=s.revision)`).get()) invalid();
  if (db.query('SELECT 1 FROM exits JOIN retired_ports USING(port)').get() ||
      db.query('SELECT count(*) AS n FROM exits WHERE enabled=1').get().n > 5) invalid();
  const controlIdentity = db.query('SELECT token FROM control_identity WHERE id=1').get();
  const defaultProxy = readDefaultProxyRow(secrets, db.query('SELECT * FROM default_proxy WHERE id=1').get());
  const epoch = db.query('SELECT value FROM default_proxy_epoch WHERE id=1').get()?.value;
  if (!Number.isSafeInteger(epoch) || epoch < 0 || defaultProxy && defaultProxy.generation !== epoch) invalid();
  if (defaultProxy) {
    for (const [id, expected] of [[defaultProxy.exitId, defaultProxy.managed],
      ...(defaultProxy.pendingExitId ? [[defaultProxy.pendingExitId, defaultProxy.desired]] : [])]) {
      const row = db.query('SELECT port,auth,retired FROM exits WHERE id=?').get(id);
      if (!row || row.retired || managedBindingValue(row.port, secrets.open(`exit/${id}`, row.auth)).value !== expected) invalid();
    }
  }
  if (controlIdentity) {
    const token = secrets.open('control/identity/v1', controlIdentity.token);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) invalid();
  }
  for (const row of db.query('SELECT * FROM account_bindings').all()) {
    const binding = decodeBindingRow(secrets, row);
    const currentExit = db.query('SELECT port,auth,retired FROM exits WHERE id=?').get(row.exit_id);
    if (!currentExit || currentExit.retired ||
        JSON.stringify(binding.managedValue) !== JSON.stringify(managedBindingValue(
          currentExit.port, secrets.open(`exit/${row.exit_id}`, currentExit.auth),
        ))) invalid();
    if (binding.pending) {
      const pendingValue = binding.pending.operation === 'restore'
        ? binding.originalValue
        : (() => {
          const pendingExit = db.query('SELECT port,auth,retired FROM exits WHERE id=?')
            .get(binding.pending.exitId);
          if (!pendingExit || pendingExit.retired) invalid();
          return managedBindingValue(
            pendingExit.port, secrets.open(`exit/${binding.pending.exitId}`, pendingExit.auth),
          );
        })();
      if (JSON.stringify(binding.pending.desiredValue) !== JSON.stringify(pendingValue)) invalid();
    }
  }
  for (const s of db.query('SELECT id,url FROM sources').all()) secrets.open(`url/${s.id}`, s.url);
  for (const e of db.query('SELECT id,auth FROM exits WHERE retired=0').all()) secrets.open(`exit/${e.id}`, e.auth);
  const nodes = db.query('SELECT * FROM nodes WHERE source=? AND revision=? ORDER BY rowid');
  for (const record of db.query('SELECT * FROM revisions').all()) {
    const { source, revision } = record;
    const rows = nodes.all(source, revision);
    readCatalog(secrets, record, rows);
    for (const n of rows) {
      const value = secrets.open(`node/${source}/${revision}/${n.id}`, n.payload);
      if (secrets.digest(JSON.stringify([source, n.protocol, value])) !== n.id) invalid();
    }
  }
}

export async function restoreProfile(base, id, provider, file) {
  const target = location(base, id);
  const data = readPrivate(file, maxBytes + 68);
  const header = data.subarray(0, 40).toString();
  if (data.length <= 68 || !header.startsWith(magic)) throw new Error('INVALID_BACKUP');
  const ref = header.slice(4);
  return withKey(provider, ref, key => {
    const secrets = vault(key);
    let bytes, stage, db;
    try {
      bytes = secrets.decrypt(header, data.subarray(40));
      stage = mkdtempSync(join(base, '.restore-'));
      const path = join(stage, 'profile.sqlite');
      writeNew(path, bytes);
      db = openDatabase(stage, secrets, true);
      verify(db, secrets);
      // A restored copy has no live workers, even if the source is running.
      db.exec("UPDATE sources SET owner=NULL,scheduled_attempt=NULL,status='error',last_error='INTERRUPTED' WHERE status='fetching'");
      // A restored profile is an independent control authority. Never clone
      // the source profile's browser credential into the new profile.
      db.exec('DELETE FROM control_identity');
      const savedDefault = readDefaultProxyRow(secrets, db.query('SELECT * FROM default_proxy WHERE id=1').get());
      if (savedDefault) {
        const { generation, ...value } = savedDefault;
        value.needsReview = true;
        db.query('UPDATE default_proxy SET generation=?,needs_review=1,payload=? WHERE id=1')
          .run(generation + 1, secrets.seal(`default-proxy/${generation + 1}`, JSON.stringify(value)));
        db.query('UPDATE default_proxy_epoch SET value=? WHERE id=1').run(generation + 1);
      }
      // Restored account associations must be read against the live provider
      // configuration before they can be used. In-flight saves remain
      // unresolved and are never replayed by restore.
      db.exec(`UPDATE account_bindings SET
        generation=generation+1,
        phase=CASE WHEN phase='applying' THEN 'unknown' ELSE phase END,
        needs_review=1`);
      db.close(); db = null;
      reserve(target);
      try {
        writeNew(join(target, 'key.ref'), ref);
        renameSync(path, join(target, 'profile.sqlite'));
        writeNew(join(target, 'profile.ready'), Buffer.from('1'));
      } catch (error) { rmSync(target, { recursive: true }); throw error; }
      return target;
    } finally {
      bytes?.fill(0); secrets.destroy(); db?.close();
      if (stage) rmSync(stage, { recursive: true });
    }
  });
}
