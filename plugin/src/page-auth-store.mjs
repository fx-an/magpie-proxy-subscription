// Independent, system-credential-protected authorization state. Opening this
// store never opens a business profile or changes Magpie settings.
import { Database } from 'bun:sqlite';
import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, openSync,
  readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertPrivateDirectory, assertPrivateFile, createPrivateDirectory } from './filesystem.mjs';
import { vault } from './vault.mjs';

const service = 'magpie-proxy-subscription.authorization.v1';
const refPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function authorizationKeys(api = Bun.secrets) {
  return {
    async read(name) {
      const value = await api.get({ service, name });
      if (value === null) return null;
      if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Error('AUTH_KEY_UNAVAILABLE');
      return Buffer.from(value, 'base64url');
    },
    async create(name, key) {
      if (await api.get({ service, name }) !== null) throw new Error('AUTH_KEY_EXISTS');
      await api.set({ service, name, value: key.toString('base64url'), ...(process.platform === 'win32' ? { persist: 'local' } : {}) });
    },
  };
}
function readPrivate(path, max = 1024) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    assertPrivateFile(path, st);
    if (st.size > max) throw new Error('AUTH_STATE_UNAVAILABLE');
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}
function createPrivate(path, content) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, content); fsyncSync(fd); assertPrivateFile(path, fstatSync(fd)); }
  finally { closeSync(fd); }
}
export function authorizationExists(root) {
  return existsSync(join(root, 'authorization', 'key.ref')) || existsSync(join(root, 'authorization', 'authorization.sqlite'));
}
export function readAuthorizationPresentation(root, fallback = false) {
  const directory = join(root, 'authorization'), path = join(directory, 'presentation.json');
  if (!existsSync(path)) return { openInBrowser: fallback };
  try {
    assertPrivateDirectory(directory);
    const value = JSON.parse(readPrivate(path, 128));
    if (Object.keys(value).join(',') !== 'openInBrowser' || typeof value.openInBrowser !== 'boolean') throw new Error();
    return value;
  } catch { return { openInBrowser: fallback }; }
}
export function writeAuthorizationPresentation(root, openInBrowser) {
  const directory = join(root, 'authorization'), path = join(directory, 'presentation.json');
  assertPrivateDirectory(directory);
  if (existsSync(path)) assertPrivateFile(path, lstatSync(path));
  const temp = join(directory, `presentation-${randomUUID()}.tmp`);
  createPrivate(temp, JSON.stringify({ openInBrowser }));
  try { renameSync(temp, path); } finally { try { unlinkSync(temp); } catch { /* Renamed successfully. */ } }
}
export async function openAuthorizationStore({ root, provider = authorizationKeys(), create = false, browserDefault = false } = {}) {
  assertPrivateDirectory(root);
  const directory = join(root, 'authorization');
  if (!existsSync(directory)) {
    if (!create) throw new Error('AUTH_NOT_INITIALIZED');
    createPrivateDirectory(directory);
  }
  assertPrivateDirectory(directory);
  const refPath = join(directory, 'key.ref'), dbPath = join(directory, 'authorization.sqlite');
  let key, lock, lockIdentity, secrets, db;
  try {
    if (!existsSync(refPath)) {
      if (!create || existsSync(dbPath)) throw new Error('AUTH_STATE_UNAVAILABLE');
      lock = join(directory, 'initializing');
      createPrivate(lock, randomUUID());
      lockIdentity = lstatSync(lock);
      // A concurrent opener must never replace a published reference.
      if (existsSync(refPath)) throw new Error('AUTH_INITIALIZATION_BUSY');
      const ref = randomUUID();
      createPrivate(refPath, ref);
      key = randomBytes(32);
      await provider.create(ref, key);
    } else {
      const ref = readPrivate(refPath);
      if (!refPattern.test(ref)) throw new Error('AUTH_STATE_UNAVAILABLE');
      key = await provider.read(ref);
      if (!(key instanceof Uint8Array) || key.byteLength !== 32) throw new Error('AUTH_KEY_UNAVAILABLE');
    }
    secrets = vault(key);
    key.fill(0); key = undefined;
    const existed = existsSync(dbPath);
    if (!existed && !create) throw new Error('AUTH_STATE_UNAVAILABLE');
    const fd = openSync(dbPath, constants.O_RDWR | constants.O_NOFOLLOW | (existed ? 0 : constants.O_CREAT | constants.O_EXCL), 0o600);
    try { assertPrivateFile(dbPath, fstatSync(fd)); } finally { closeSync(fd); }
    db = new Database(dbPath, { strict: true, readwrite: true, create: false });
    db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;');
    db.transaction(() => {
      const version = db.query('PRAGMA user_version').get().user_version;
      if (version === 0 && create && !existed) {
        db.exec('CREATE TABLE authorization (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL); PRAGMA user_version=1;');
        const state = { version: 1, installation: randomUUID(), epoch: 1, password: null,
          capabilities: [], openInBrowser: browserDefault, sessions: [], admin: null, provisioning: null };
        db.query('INSERT INTO authorization VALUES(1, ?)').run(secrets.seal('authorization/v1', JSON.stringify(state)));
      } else if (version !== 1) throw new Error('AUTH_STATE_UNAVAILABLE');
    }).immediate();
    let closed = false;
    const read = () => {
      if (closed) throw new Error('AUTH_CLOSED');
      const state = JSON.parse(secrets.open('authorization/v1', db.query('SELECT payload FROM authorization WHERE id=1').get()?.payload));
      if (state.version !== 1 || !refPattern.test(state.installation) || !Number.isSafeInteger(state.epoch) || state.epoch < 1 ||
          !Array.isArray(state.sessions) || state.sessions.length > 64 || !Array.isArray(state.capabilities) ||
          typeof state.openInBrowser !== 'boolean' || !(state.password === null || typeof state.password === 'string'))
        throw new Error('AUTH_STATE_UNAVAILABLE');
      return state;
    };
    read();
    return Object.freeze({
      read,
      mutate(fn) {
        if (closed) throw new Error('AUTH_CLOSED');
        return db.transaction(() => {
          const state = read();
          const result = fn(state);
          if (result && typeof result.then === 'function') throw new Error('AUTH_ASYNC_TRANSACTION');
          db.query('UPDATE authorization SET payload=? WHERE id=1').run(secrets.seal('authorization/v1', JSON.stringify(state)));
          return result;
        }).immediate();
      },
      digest(value) { if (closed) throw new Error('AUTH_CLOSED'); return secrets.digest(value); },
      close() { if (!closed) { closed = true; db.close(); secrets.destroy(); } },
    });
  } catch (error) {
    try { db?.close(); } finally { secrets?.destroy(); key?.fill(0); }
    throw error;
  } finally {
    if (lockIdentity) {
      try { const st = lstatSync(lock); if (st.dev === lockIdentity.dev && st.ino === lockIdentity.ino) unlinkSync(lock); } catch { /* Keep uncertain ownership. */ }
    }
  }
}

export async function withAccountAuthorizationLock(root, operation) {
  const directory = join(root, 'authorization'); assertPrivateDirectory(directory);
  const path = join(directory, 'account-operation.sqlite');
  const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try { assertPrivateFile(path, fstatSync(fd)); } finally { closeSync(fd); }
  const lock = new Database(path, { strict: true, readwrite: true, create: false });
  let held = false;
  try {
    lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE;'); held = true;
    const version = lock.query('PRAGMA user_version').get().user_version;
    if (version !== 0 && version !== 1 || lock.query('SELECT 1 FROM sqlite_master LIMIT 1').get()) throw new Error('ACCOUNT_LOCK_UNAVAILABLE');
    if (version === 0) lock.exec('PRAGMA user_version=1;');
    return await operation();
  } catch (error) {
    if (!held) throw Object.assign(new Error('account_connection_busy'), { code: 'account_connection_busy', status: 409 });
    throw error;
  } finally {
    try { if (held) lock.exec('ROLLBACK;'); } finally { lock.close(); }
  }
}
