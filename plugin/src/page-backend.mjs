import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertPrivateDirectory, createPrivateDirectory, temporaryPrivateDirectory } from './filesystem.mjs';
import { coreRelease } from './core-releases.mjs';
import { openCoreRegistry } from './core-install.mjs';
import { openExitRuntime } from './core-runtime.mjs';
import { attachHostRuntime } from './host-lifecycle.mjs';
import { createExitOperations } from './profile-operations.mjs';
import { downloadCoreArchive } from './core-download.mjs';
import { testNode, probeProxy } from './node-test.mjs';
import { nodeTestId } from './latency-policy.mjs';
import { createDefaultProxy } from './default-proxy.mjs';

// Trusted dependencies only. Paths, releases, launchers and environment policy
// cannot be supplied by a page, plugin options or an operation envelope.
export function pageBackend({
  registryFor = openCoreRegistry,
  runtimeFor = openExitRuntime,
  attach = attachHostRuntime,
  releaseFor = coreRelease,
  download = downloadCoreArchive,
  nodeTest = testNode,
  exitProbe = probeProxy,
} = {}) {
  return function createPageBackend({ root, store, defaultConnector }) {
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
    const defaults = createDefaultProxy({ store, connector: defaultConnector,
      enable: (id, generation) => exits.enable(id, generation), status: () => runtime.status() });
    const queues = new Map(), jobs = new Set(), shutdown = new AbortController(), tests = new Map();
    let scheduler, closing, closed = false, testLane = 0;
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
    const backend = Object.freeze({
      initialize: () => defaults.initialize(),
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
          tests: [...tests.values()],
          defaultProxy: defaults.view(),
        };
      },
      execute(action, data, signal) {
        const key = action === 'node.test' ? `node/${testLane++ % 3}` :
          action.startsWith('exit.') || action.startsWith('runtime.') || action.startsWith('default.') ? 'execution'
          : action.startsWith('source.') ? `source/${data.source}` : action.split('.')[0];
        return serialize(key, signal, async () => {
          switch (action) {
            case 'default.check': await defaults.initialize(); return { id: 'default-proxy' };
            case 'default.set': return defaults.set(data.generation, data.exit, data.exitGeneration, signal);
            case 'default.restore': return defaults.restore(data.generation, signal);
            case 'default.reconcile': return defaults.reconcile(data.generation);
            case 'default.release': return defaults.release(data.generation);
            case 'node.batch': {
              if (!Array.isArray(data.selected) || !data.selected.length || data.selected.length > 3)
                throw new Error('INVALID_OPERATION');
              const results = await Promise.all(data.selected.map(selected =>
                backend.execute('node.test', { selected, ...(data.group === undefined ? {} : { group: data.group }) }, signal)
                  .then(result => ({ result }), error => ({ error }))));
              // Wait for every owned core to drain before releasing the receipt.
              const failed = results.find(row => row.error);
              if (failed) throw failed.error;
              return { id: 'node-batch', results: results.map(row => row.result) };
            }
            case 'node.test':
            case 'exit.test': {
              const controller = new AbortController(), abort = () => controller.abort();
              signal?.addEventListener('abort', abort, { once: true });
              shutdown.signal.addEventListener('abort', abort, { once: true });
              const timer = setTimeout(abort, 35000);
              if (signal?.aborted || shutdown.signal.aborted) abort();
              const selected = action === 'node.test' ? data.selected : undefined;
              const id = selected ? nodeTestId(selected, data.group) : `exit/${data.exit}/${data.generation}`;
              // Bound session-only measurements. Revision/generation keys keep
              // old results separate from a changed subscription or exit.
              const result = { id, status: 'failed', latencyMs: null, checkedAt: null, error: null };
              try {
                if (controller.signal.aborted) throw new Error('TEST_CANCELLED');
                if (selected) {
                  result.latencyMs = await nodeTest({ directory: directories.execution, store, registry, selected,
                    group: data.group, signal: controller.signal });
                } else {
                  const row = store.view().exits.find(row => row.id === data.exit && row.generation === data.generation);
                  if (!row) throw new Error('STALE_EXIT');
                  if (!runtime.status().some(item => item.exit === row.id && item.generation === row.generation &&
                    item.state === 'running' && item.ingress === 'forwarding')) throw new Error('RUNTIME_NOT_RUNNING');
                  const { auth } = store.material(row.id, row.generation);
                  result.latencyMs = await exitProbe({ port: row.port, auth, signal: controller.signal });
                  if (!runtime.status().some(item => item.exit === row.id && item.generation === row.generation &&
                    item.state === 'running')) throw new Error('STALE_EXIT');
                }
                if (controller.signal.aborted) throw new Error('TEST_CANCELLED');
                result.status = 'passed';
              } catch (error) {
                const code = error?.message;
                if (['STALE_CATALOG', 'UNKNOWN_NODE', 'UNKNOWN_GROUP', 'INVALID_TEST_URL', 'STALE_EXIT', 'RUNTIME_NOT_RUNNING', 'NO_ACTIVE_CORE',
                  'RUNTIME_CLEANUP_FAILED'].includes(code)) throw error;
                result.latencyMs = null;
                result.error = controller.signal.aborted ? 'TEST_CANCELLED' :
                  ['TEST_TIMEOUT', 'TEST_TLS_FAILED', 'TEST_RESPONSE_INVALID'].includes(code) ? code : 'TEST_CONNECTION_FAILED';
              } finally {
                clearTimeout(timer);
                signal?.removeEventListener('abort', abort);
                shutdown.signal.removeEventListener('abort', abort);
              }
              result.checkedAt = Date.now();
              if (tests.size >= 2048 && !tests.has(id)) tests.delete(tests.keys().next().value);
              tests.set(id, Object.freeze(result));
              return result;
            }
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
              await defaults.initialize();
              return { id: 'runtime' };
            case 'core.activate':
              return { id: data.artifact, generation: registry.activate(data.artifact, data.generation) };
            case 'exit.enable': return exitResult(await exits.enable(data.exit, data.generation));
            case 'exit.disable':
              if ([defaults.view().exit, defaults.view().pendingExit].includes(data.exit))
                throw new Error('DEFAULT_PROXY_IN_USE');
              return exitResult(await exits.disable(data.exit, data.generation));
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
    return backend;
  };
}

export const createPageBackend = pageBackend();
