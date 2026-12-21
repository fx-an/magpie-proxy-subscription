import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertPrivateDirectory, createPrivateDirectory, temporaryPrivateDirectory } from './filesystem.mjs';
import { coreRelease } from './core-releases.mjs';
import { openCoreRegistry } from './core-install.mjs';
import { openExitRuntime } from './core-runtime.mjs';
import { attachHostRuntime } from './host-lifecycle.mjs';
import { createExitOperations } from './profile-operations.mjs';
import { downloadCoreArchive } from './core-download.mjs';

// Trusted dependencies only. Paths, releases, launchers and environment policy
// cannot be supplied by a page, plugin options or an operation envelope.
export function pageBackend({
  registryFor = openCoreRegistry,
  runtimeFor = openExitRuntime,
  attach = attachHostRuntime,
  releaseFor = coreRelease,
  download = downloadCoreArchive,
} = {}) {
  return function createPageBackend({ root, store }) {
    assertPrivateDirectory(root);
    const release = releaseFor();
    const directories = {};
    for (const name of ['cores', 'execution']) {
      const path = join(root, name);
      try { createPrivateDirectory(path); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      assertPrivateDirectory(path);
      directories[name] = path;
    }
    const registry = registryFor(directories.cores);
    let runtime;
    try { runtime = attach(runtimeFor({ directory: directories.execution, store, registry })); }
    catch (error) { registry.close(); throw error; }
    let exits = createExitOperations({ store, runtime });
    const queues = new Map(), jobs = new Set(), shutdown = new AbortController();
    let scheduler, closing, closed = false;
    function serialize(key, signal, work) {
      const previous = queues.get(key) ?? Promise.resolve();
      const job = previous.catch(() => {}).then(() => {
        if (closed) throw new Error('RUNTIME_CLOSED');
        if (signal?.aborted) throw new Error('OPERATION_CANCELLED');
        return work();
      });
      const tail = job.then(() => {}, () => {});
      queues.set(key, tail);
      jobs.add(tail);
      return job.finally(() => {
        jobs.delete(tail);
        if (queues.get(key) === tail) queues.delete(key);
      });
    }
    function exitResult(result) {
      return { id: result.exit, outcome: result.outcome, consistency: result.consistency,
        error: result.error, generation: result.config?.generation ?? null };
    }
    function importBytes(bytes) {
      if (!Buffer.isBuffer(bytes) || bytes.length !== release.archive.size) throw new Error('INVALID_CORE_ARCHIVE');
      const stage = temporaryPrivateDirectory(directories.cores, 'page-upload-');
      try {
        const path = join(stage, 'archive');
        writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
        return { id: registry.importArchive(path).id };
      } finally { rmSync(stage, { recursive: true, force: true }); }
    }
    return Object.freeze({
      status: () => runtime.status(),
      view() {
        return {
          core: {
            version: release.version, platform: release.platform, arch: release.arch,
            archive: { name: release.archive.name, size: release.archive.size,
              sha256: release.archive.sha256, url: release.archive.url },
            active: registry.active(),
            artifacts: registry.list().map(row => ({
              id: row.id, version: row.version, platform: row.platform, arch: row.arch, active: row.active,
            })),
          },
          scheduler: scheduler?.status ?? { running: false, busy: false, last_error: null },
        };
      },
      execute(action, data, signal) {
        const key = action.startsWith('exit.') || action.startsWith('runtime.') ? 'execution'
          : action.startsWith('source.') ? `source/${data.source}` : action.split('.')[0];
        return serialize(key, signal, async () => {
          switch (action) {
            case 'core.import': {
              // Base64 transports one already selected file. It never names a
              // filesystem path. The registry verifies both pinned hashes.
              const bytes = Buffer.from(data.archive, 'base64');
              if (bytes.length !== release.archive.size || bytes.toString('base64') !== data.archive)
                throw new Error('INVALID_CORE_ARCHIVE');
              return importBytes(bytes);
            }
            case 'core.download': {
              const controller = new AbortController(), abort = () => controller.abort();
              signal?.addEventListener('abort', abort, { once: true });
              shutdown.signal.addEventListener('abort', abort, { once: true });
              if (signal?.aborted || shutdown.signal.aborted) abort();
              try {
                const bytes = await download(release, { signal: controller.signal });
                if (controller.signal.aborted || closed) throw new Error('CORE_DOWNLOAD_CANCELLED');
                return importBytes(bytes);
              } finally {
                signal?.removeEventListener('abort', abort);
                shutdown.signal.removeEventListener('abort', abort);
              }
            }
            case 'runtime.reset':
              // Explicit graceful drain. Preserve desired configuration, close
              // owned cores/listeners and release only our verified lease.
              await runtime.close();
              if (closed) throw new Error('RUNTIME_CLOSED');
              runtime = attach(runtimeFor({ directory: directories.execution, store, registry }));
              exits = createExitOperations({ store, runtime });
              return { id: 'runtime' };
            case 'core.activate':
              return { id: data.artifact, generation: registry.activate(data.artifact, data.generation) };
            case 'exit.enable': return exitResult(await exits.enable(data.exit, data.generation));
            case 'exit.disable': return exitResult(await exits.disable(data.exit, data.generation));
            case 'exit.switch': return exitResult(await exits.switchSnapshot(data.exit, data.generation, data.selected));
            case 'source.schedule':
              store.configureRefresh(data.source, data.generation, data.intervalMs);
              return { id: data.source };
            case 'schedule.start':
              if (!scheduler?.status.running) scheduler = store.startScheduler();
              return { id: 'scheduler' };
            case 'schedule.stop':
              await scheduler?.stop();
              return { id: 'scheduler' };
            default: throw new Error('INVALID_OPERATION');
          }
        });
      },
      close() {
        if (!closing) {
          closed = true;
          shutdown.abort();
          closing = (async () => {
            await scheduler?.stop();
            await runtime.close();
            await Promise.all([...jobs]);
            registry.close();
          })();
        }
        return closing;
      },
    });
  };
}

export const createPageBackend = pageBackend();
