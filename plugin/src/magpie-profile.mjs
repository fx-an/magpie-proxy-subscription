import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync,
  realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { createPrivateDirectory, assertPrivateDirectory, assertPrivateFile } from './filesystem.mjs';
import { openManagedProfile, createManagedProfile, systemKeys } from './managed.mjs';

const PROFILE_ID = 'default';
const PROFILE_WAIT_MS = 5000;
const RETRY_MS = 50;
const LOCK_NAME = 'default.initializing';

// Magpie's pinned plugin host starts Bun with its settings directory as cwd.
// Keep this mapping independent of input.directory, which follows the active
// workspace and can change while the host stays alive.
export function magpieProfileRoot(configDirectory = process.cwd()) {
  if (typeof configDirectory !== 'string' || !configDirectory)
    throw new Error('INVALID_PROFILE_DIRECTORY');
  let configRoot;
  try { configRoot = realpathSync(resolve(configDirectory)); }
  catch { throw new Error('INVALID_PROFILE_DIRECTORY'); }
  const root = join(configRoot, 'magpie-proxy-subscription');
  try { createPrivateDirectory(root); }
  catch (error) { if (error?.code !== 'EEXIST') throw error; }
  assertPrivateDirectory(root);
  return root;
}

const delay = ms => new Promise(resolveDelay => setTimeout(resolveDelay, ms));

async function openOrCreate(base, provider) {
  const profilePath = join(base, PROFILE_ID);
  const deadline = Date.now() + PROFILE_WAIT_MS;
  let lockPath = join(base, LOCK_NAME), owner, lockStat;
  while (!owner) {
    let fd;
    try {
      fd = openSync(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      owner = randomBytes(32).toString('base64url');
      writeFileSync(fd, owner);
      fsyncSync(fd);
      lockStat = fstatSync(fd);
      assertPrivateFile(lockPath, lockStat);
    } catch (error) {
      if (fd !== undefined) closeSync(fd);
      if (error?.code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error('PROFILE_INITIALIZATION_INCOMPLETE');
      await delay(RETRY_MS);
    }
    if (fd !== undefined) closeSync(fd);
  }
  try {
    let store;
    if (!existsSync(profilePath)) {
      store = await createManagedProfile(base, PROFILE_ID, provider);
    } else {
      store = await openManagedProfile(base, PROFILE_ID, provider);
      if (!existsSync(join(profilePath, 'profile.ready'))) {
        // Older managed profiles have no publication marker. Successful
        // authenticated open proves they are complete before upgrading them.
        let marker;
        try {
          marker = openSync(join(profilePath, 'profile.ready'), 'wx', 0o600);
          writeFileSync(marker, '1');
        } catch (error) {
          store.close();
          throw error;
        } finally {
          if (marker !== undefined) closeSync(marker);
        }
      }
    }
    return store;
  } finally {
    try {
      const now = lstatSync(lockPath);
      assertPrivateFile(lockPath, now);
      if (owner === readFileSync(lockPath, 'utf8') &&
          lockStat.dev === now.dev && lockStat.ino === now.ino) unlinkSync(lockPath);
    } catch { /* Leave uncertain initialization ownership for explicit review. */ }
  }
}

// One Bun host serves every page instance, so callers within that host share
// a single store handle. Separate host processes converge on the same managed
// profile and its SQLite-elected control identity.
export function createMagpieProfileManager({
  configDirectory = process.cwd(),
  provider = systemKeys(),
} = {}) {
  const root = magpieProfileRoot(configDirectory);
  let opening;
  return Object.freeze({
    root,
    open() {
      if (!opening) {
        opening = openOrCreate(root, provider).catch(error => {
          opening = undefined;
          throw error;
        });
      }
      return opening;
    },
  });
}
