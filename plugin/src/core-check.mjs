import { coreRelease, coreReleases } from './core-releases.mjs';
import { assertPrivateFile } from './filesystem.mjs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { closeSync, constants, fstatSync, mkdirSync, mkdtempSync, openSync, readSync,
  realpathSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { privateDirectory } from './database.mjs';
import { requireGeneratedConfig } from './core-config.mjs';

export { coreRelease, coreReleases };
export const checkedCore = coreReleases.find(item => item.platform === process.platform && item.arch === process.arch) ?? null;

// A pinned local executable only. Acquisition and installation are separate.
function verifyArtifact(path, target) {
  let fd;
  try {
    if (typeof path !== 'string' || !isAbsolute(path) || realpathSync(path) !== path) throw new Error();
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    assertPrivateFile(path,st,true);
    if (st.size !== target.size) throw new Error();
    const hash = createHash('sha256'), chunk = Buffer.allocUnsafe(65536);
    let total = 0, length;
    while ((length = readSync(fd, chunk, 0, Math.min(chunk.length, target.size + 1 - total), null)) > 0) {
      hash.update(chunk.subarray(0, length)); total += length;
      if (total > target.size) throw new Error();
    }
    const after = fstatSync(fd);
    if (total !== target.size || hash.digest('hex') !== target.sha256 ||
      after.size !== st.size || after.mtimeMs !== st.mtimeMs || after.ctimeMs !== st.ctimeMs) throw new Error();
    return path;
  } catch { throw new Error('CORE_UNAVAILABLE'); }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function inspectCoreExecutable(path, {platform, arch, version} = {}) {
  const target = coreRelease(platform, arch, version);
  verifyArtifact(path, target);
  return target;
}
export function verifyCoreExecutable(path) {
  return verifyArtifact(path, coreRelease());
}

// Test seams are supplied only by the trusted backend. Never accept executable
// overrides, environment variables, raw config or dependencies from page DTOs.
export function coreConfigChecker({ verify = verifyCoreExecutable, launch = spawn } = {}) {
  return async function checkCoreConfig(plan, { executable, directory, signal } = {}) {
    requireGeneratedConfig(plan);
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw new Error('INVALID_CHECK_OPTIONS');
    if (signal?.aborted) throw new Error('CORE_CHECK_CANCELLED');
    try { privateDirectory(directory); } catch { throw new Error('UNSAFE_CHECK_DIRECTORY'); }
    let binary;
    try { binary = verify(executable); }
    catch (error) { throw new Error(error.message === 'UNSUPPORTED_CORE' ? 'UNSUPPORTED_CORE' : 'CORE_UNAVAILABLE'); }
    if (signal?.aborted) throw new Error('CORE_CHECK_CANCELLED');
    let stage;
    try {
      stage = mkdtempSync(join(directory, '.core-check-'));
      const home = join(stage, 'home'), temporary = join(stage, 'tmp'), file = join(stage, 'config.json');
      mkdirSync(home, { mode: 0o700 }); mkdirSync(temporary, { mode: 0o700 });
      writeFileSync(file, plan.text, { flag: 'wx', mode: 0o600 });
      await new Promise((resolve, reject) => {
        const child = launch(binary, ['-t', '-d', stage, '-f', file], {
          cwd: stage, env: { HOME: home, USERPROFILE: home, TMPDIR: temporary,
            XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_DATA_HOME: home,
            ...(process.platform === 'win32' ? {SystemRoot:process.env.SystemRoot || 'C:\\Windows',TEMP:temporary,TMP:temporary} : {}) },
          stdio: ['ignore', 'pipe', 'pipe'], detached: false,
        });
        let failed = false, bytes = 0;
        const terminate = () => { failed = true; child.kill('SIGKILL'); };
        const timer = setTimeout(terminate, 5000);
        const discard = chunk => { bytes += chunk.length; if (bytes > 16384) terminate(); };
        child.stdout.on('data', discard); child.stderr.on('data', discard);
        child.on('error', () => { failed = true; });
        signal?.addEventListener('abort', terminate, { once: true });
        child.once('close', (code, termination) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', terminate);
          if (signal?.aborted) reject(new Error('CORE_CHECK_CANCELLED'));
          else if (failed || termination || code !== 0) reject(new Error('CORE_CHECK_FAILED'));
          else resolve();
        });
        if (signal?.aborted) terminate();
      });
      return Object.freeze({ valid: true, coreVersion: coreRelease().version, configDigest: plan.digest });
    } catch (error) {
      if (error.message === 'CORE_CHECK_CANCELLED' || error.message === 'CORE_CHECK_FAILED') throw error;
      throw new Error('CORE_CHECK_FAILED');
    } finally { if (stage) rmSync(stage, { recursive: true }); }
  };
}

export const checkCoreConfig = coreConfigChecker();
