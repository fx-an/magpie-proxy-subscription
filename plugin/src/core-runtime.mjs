import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createConnection, createServer } from 'node:net';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertPrivateDirectory, temporaryPrivateDirectory } from './filesystem.mjs';
import { checkCoreConfig } from './core-check.mjs';
import { acquireRuntimeOwner } from './runtime-owner.mjs';
import { handleProxyConnection } from './proxy-ingress.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const codes = new Set(['RUNTIME_OWNER_UNAVAILABLE', 'RUNTIME_OWNERSHIP_LOST', 'PORT_IN_USE',
  'EXIT_DISABLED', 'STALE_EXIT', 'STOP_REQUIRED', 'RUNTIME_CLOSED', 'RUNTIME_STOPPED',
  'RUNTIME_START_TIMEOUT', 'RUNTIME_START_FAILED', 'RUNTIME_EXITED', 'RUNTIME_OUTPUT_LIMIT',
  'RUNTIME_CLEANUP_FAILED', 'RUNTIME_INTERRUPTED', 'RUNTIME_NOT_RUNNING',
  'RUNTIME_SWITCHING', 'RUNTIME_SWITCH_CONFLICT', 'RUNTIME_SWITCH_ROLLBACK_FAILED',
  'PROFILE_UNAVAILABLE', 'CORE_UNAVAILABLE', 'CORE_INSTALLATION_DAMAGED', 'NO_ACTIVE_CORE',
  'CORE_CHECK_FAILED', 'CORE_CHECK_CANCELLED', 'UNSUPPORTED_CORE']);
const codeFor = error => codes.has(error?.message) ? error.message : 'RUNTIME_START_FAILED';
const view = entry => Object.freeze({ exit: entry.id, generation: entry.generation,
  state: entry.state, last_error: entry.error, ingress: entry.state === 'running' ? 'forwarding' : 'rejecting' });
const closeServer = server => new Promise(resolve => {
  if (!server?.listening) return resolve();
  server.close(() => resolve());
});

async function listen(port, onConnection = socket => socket.destroy()) {
  const server = createServer(socket => { socket.on('error', () => {}); onConnection(socket); });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
        server.removeListener('error', reject); resolve();
      });
    });
    // A stopped runtime's rejecting listener must not keep an idle host alive.
    server.unref();
    return server;
  } catch { await closeServer(server); throw new Error('PORT_IN_USE'); }
}

function revokeGateway(entry) {
  const gateway = entry.gateway;
  entry.gateway = null;
  gateway?.internalAuth.fill(0);
  gateway?.externalAuth.fill(0);
  for (const socket of entry.connections ?? []) socket.destroy();
}

// RFC 1928/1929 authentication only. No CONNECT command or destination is sent.
function authenticate(port, password, signal) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    let data = Buffer.alloc(0), step = 0, done = false;
    const abort = () => finish(false);
    const finish = ok => {
      if (done) return;
      done = true; signal.removeEventListener('abort', abort); socket.destroy();
      if (ok) resolve(); else reject(new Error('RUNTIME_NOT_READY'));
    };
    socket.setTimeout(400, () => finish(false));
    socket.on('error', () => finish(false)); socket.on('close', () => finish(false));
    socket.once('connect', () => socket.write(Buffer.from([5, 1, 2])));
    socket.on('data', chunk => {
      data = Buffer.concat([data, chunk]);
      if (data.length > 2) return finish(false);
      if (data.length < 2) return;
      if (!step) {
        if (data[0] !== 5 || data[1] !== 2) return finish(false);
        step = 1; data = Buffer.alloc(0);
        const user = Buffer.from('magpie'), secret = Buffer.from(password);
        socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([secret.length]), secret]));
      } else finish(data[0] === 1 && data[1] === 0);
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

// Trusted backend dependencies only. Page DTOs cannot select launchers,
// executables, raw configurations, directories or timeout policies.
export function coreRuntime({ check = checkCoreConfig, launch = spawn, startupMs = 20000 } = {}) {
  if (!Number.isInteger(startupMs) || startupMs < 100 || startupMs > 30000) throw new Error('INVALID_RUNTIME_OPTIONS');
  return function openExitRuntime({ directory, store, registry }) {
    assertPrivateDirectory(directory);
    const entries = new Map();
    let lease, closing, closed = false, interrupted = false, monitor;
    function current(id, generation) {
      let row;
      try { row = store.view().exits.find(item => item.id === id); }
      catch { throw new Error('PROFILE_UNAVAILABLE'); }
      if (!row || row.generation !== generation) throw new Error('STALE_EXIT');
      if (!row.enabled) throw new Error('EXIT_DISABLED');
      return row;
    }
    async function finish(entry) {
      if (interrupted) return;
      if (entry.cleanup) return entry.cleanup;
      entry.cleanup = (async () => {
        clearTimeout(entry.timer);
        entry.controller?.abort();
        revokeGateway(entry);
        if (entry.child && !entry.exited) {
          entry.child.kill('SIGTERM');
          const kill = setTimeout(() => entry.child.kill('SIGKILL'), 1000);
          try { await entry.childClosed; } finally { clearTimeout(kill); }
        }
        // An exit-time termination request cannot prove the child has ended.
        // Preserve the lease even if an already-running cleanup settles later.
        if (interrupted) return;
        if (entry.stage) {
          rmSync(entry.stage, { recursive: true });
          entry.stage = null;
        }
        entry.state = entry.error ? 'error' : 'stopped';
      })().catch(() => {
        entry.error = 'RUNTIME_CLEANUP_FAILED'; entry.state = 'error';
        throw new Error('RUNTIME_CLEANUP_FAILED');
      });
      return entry.cleanup;
    }
    function invalidate(entry, code) {
      if (interrupted) return;
      entry.error = code; entry.state = 'stopping'; entry.controller?.abort();
      revokeGateway(entry);
      void finish(entry).catch(() => { entry.error = 'RUNTIME_CLEANUP_FAILED'; entry.state = 'error'; });
    }
    function own() {
      if (lease) return;
      lease = acquireRuntimeOwner(directory);
      monitor = setInterval(() => {
        for (const entry of entries.values()) if (entry.state === 'running') {
          try { current(entry.id, entry.generation); }
          catch (error) { invalidate(entry, codeFor(error)); }
        }
      }, 250);
      monitor.unref();
    }
    async function run(entry, selected) {
      try {
        if (entry.previousCleanup) await entry.previousCleanup;
        if (closed || entry.stopping) throw new Error('RUNTIME_STOPPED');
        current(entry.id, entry.generation); own();
        if (!entry.server) {
          entry.connections = new Set();
          entry.server = await listen(current(entry.id, entry.generation).port, socket => {
            const gateway = entry.gateway;
            if (entry.state !== 'running' || !gateway) return socket.destroy();
            handleProxyConnection(socket, { ...gateway, connections: entry.connections });
          });
          entry.server.on('error', () => invalidate(entry, 'PORT_IN_USE'));
          if (interrupted && entry.server.listening) entry.server.close();
        }
        if (closed || entry.stopping) throw new Error('RUNTIME_STOPPED');
        entry.controller = new AbortController();
        entry.timer = setTimeout(() => { entry.error = 'RUNTIME_START_TIMEOUT'; entry.controller.abort(); }, startupMs);
        const signal = entry.controller.signal;
        const probe = await listen(0), port = probe.address().port;
        await closeServer(probe);
        const auth = randomBytes(32).toString('base64url');
        const prepared = selected
          ? store.prepareCoreConfigForSelection(entry.id, entry.generation, { port, auth }, selected)
          : store.prepareCoreConfig(entry.id, entry.generation, { port, auth });
        const active = registry.resolveActive();
        await check(prepared.plan, { executable: active.executable, directory, signal });
        current(entry.id, entry.generation);
        if (signal.aborted || entry.stopping || closed) throw new Error('RUNTIME_STOPPED');
        entry.stage = temporaryPrivateDirectory(directory, 'core-runtime-');
        const home = join(entry.stage, 'home'), temporary = join(entry.stage, 'tmp'), file = join(entry.stage, 'config.json');
        mkdirSync(home, { mode: 0o700 }); mkdirSync(temporary, { mode: 0o700 });
        writeFileSync(file, prepared.plan.text, { flag: 'wx', mode: 0o600 });
        entry.child = launch(active.executable, ['-d', entry.stage, '-f', file], {
          cwd: entry.stage, env: { HOME: home, USERPROFILE: home, TMPDIR: temporary,
            XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_DATA_HOME: home,
            ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot || 'C:\\Windows', TEMP: temporary, TMP: temporary } : {}) },
          stdio: ['ignore', 'pipe', 'pipe'], detached: false,
        });
        entry.exited = false;
        entry.childClosed = new Promise(resolve => entry.child.once('close', () => {
          entry.exited = true; resolve();
          if (!entry.stopping && entry.state === 'running') invalidate(entry, 'RUNTIME_EXITED');
        }));
        entry.child.on('error', () => {
          if (!interrupted) { entry.error = 'RUNTIME_START_FAILED'; entry.controller.abort(); }
        });
        let bytes = 0;
        const discard = chunk => {
          bytes += chunk.length;
          if (bytes > 65536) invalidate(entry, 'RUNTIME_OUTPUT_LIMIT');
        };
        entry.child.stdout.on('data', discard); entry.child.stderr.on('data', discard);
        while (true) {
          if (signal.aborted || entry.stopping || closed || entry.exited) throw new Error(entry.error || 'RUNTIME_START_FAILED');
          try { await authenticate(port, auth, signal); break; }
          catch { await pause(20); }
        }
        current(entry.id, entry.generation);
        if (signal.aborted || entry.stopping || closed || entry.exited) throw new Error(entry.error || 'RUNTIME_STOPPED');
        // Publish the snapshot and gateway together, only after authentication.
        // Until this synchronous commit, the old exit row protects its history.
        if (selected) entry.generation = store.switchSnapshot(entry.id, entry.generation, selected);
        clearTimeout(entry.timer);
        entry.gateway = Object.freeze({ internalPort: port, internalAuth: Buffer.from(auth), externalAuth: Buffer.from(prepared.proxyAuth) });
        entry.state = 'running';
        return view(entry);
      } catch (error) {
        entry.error ||= entry.stopping ? null : codeFor(error);
        await finish(entry);
        throw new Error(interrupted ? 'RUNTIME_INTERRUPTED' : entry.stopping ? 'RUNTIME_STOPPED' : entry.error);
      }
    }
    function start(id, generation, duringSwitch = false, selected) {
      if (interrupted || closed) return Promise.reject(new Error(interrupted ? 'RUNTIME_INTERRUPTED' : 'RUNTIME_CLOSED'));
      try { current(id, generation); } catch (error) { return Promise.reject(error); }
      let entry = entries.get(id);
      if (entry?.switching && !duringSwitch) return Promise.reject(new Error('RUNTIME_SWITCHING'));
      if (entry?.state === 'stopping') return Promise.reject(new Error('STOP_REQUIRED'));
      if (entry?.state === 'starting' || entry?.state === 'running') {
        if (entry.generation !== generation || entry.stopping) return Promise.reject(new Error('STOP_REQUIRED'));
        return entry.job;
      }
      if (!entry) { entry = { id, server: null }; entries.set(id, entry); }
      Object.assign(entry, { generation, state: 'starting', error: null, stopping: false,
        previousCleanup: entry.cleanup, cleanup: null, child: null, stage: null, controller: null });
      entry.job = run(entry, selected);
      return entry.job;
    }
    async function stop(id, generation, duringSwitch = false) {
      if (interrupted) throw new Error('RUNTIME_INTERRUPTED');
      const entry = entries.get(id);
      if (!entry) return;
      if (entry.generation !== generation) throw new Error('STALE_EXIT');
      if (entry.switching && !duringSwitch) throw new Error('RUNTIME_SWITCHING');
      entry.stopping = true; entry.error = null; entry.controller?.abort();
      entry.state = 'stopping';
      await entry.job?.catch(() => {});
      await finish(entry);
      if (interrupted) throw new Error('RUNTIME_INTERRUPTED');
      entry.state = 'stopped';
      return view(entry);
    }
    function switchSnapshot(id, generation, selected) {
      const entry = entries.get(id);
      // Reject before assigning switchJob so concurrent requests cannot hide
      // the active operation from close().
      if (entry?.switching) return Promise.reject(new Error('RUNTIME_SWITCHING'));
      const job = switchEntry(id, generation, selected);
      if (entry) {
        entry.switchJob = job;
        void job.finally(() => { if (entry.switchJob === job) entry.switchJob = null; }).catch(() => {});
      }
      return job;
    }
    async function switchEntry(id, generation, selected) {
      if (interrupted || closed) throw new Error(interrupted ? 'RUNTIME_INTERRUPTED' : 'RUNTIME_CLOSED');
      const row = current(id, generation);
      const entry = entries.get(id);
      if (!entry || entry.generation !== generation || entry.state !== 'running')
        throw new Error('RUNTIME_NOT_RUNNING');
      const candidate = { source: selected?.source, revision: selected?.revision, node: selected?.node };
      if (row.source === candidate.source && row.revision === candidate.revision && row.node === candidate.node)
        return view(entry);
      entry.switching = true;
      const switchController = new AbortController();
      entry.switchController = switchController;
      try {
        // Candidate checks run while the old gateway continues serving.
        const probe = await listen(0), port = probe.address().port;
        await closeServer(probe);
        if (interrupted || closed) throw new Error(interrupted ? 'RUNTIME_INTERRUPTED' : 'RUNTIME_CLOSED');
        const auth = randomBytes(32).toString('base64url');
        const prepared = store.prepareCoreConfigForSelection(id, generation, { port, auth }, candidate);
        const active = registry.resolveActive();
        await check(prepared.plan, { executable: active.executable, directory, signal: switchController.signal });
        current(id, generation);
        if (interrupted || closed || entry.state !== 'running' || entry.stopping)
          throw new Error(interrupted ? 'RUNTIME_INTERRUPTED' : closed ? 'RUNTIME_CLOSED' : 'RUNTIME_NOT_RUNNING');
        try {
          await stop(id, generation, true);
          if (interrupted || closed) throw new Error(interrupted ? 'RUNTIME_INTERRUPTED' : 'RUNTIME_CLOSED');
          // The old snapshot remains stored until the new core is ready.
          return await start(id, generation, true, candidate);
        } catch (cause) {
          if (interrupted || closed) throw new Error(interrupted ? 'RUNTIME_INTERRUPTED' : 'RUNTIME_CLOSED');
          // A concurrent disable/update owns the new generation. Never undo it.
          try { current(id, generation); }
          catch { throw new Error('RUNTIME_SWITCH_CONFLICT'); }
          try {
            if (entry.state !== 'stopped') await stop(id, generation, true);
            await start(id, generation, true);
          } catch {
            if (interrupted || closed) throw new Error(interrupted ? 'RUNTIME_INTERRUPTED' : 'RUNTIME_CLOSED');
            throw new Error('RUNTIME_SWITCH_ROLLBACK_FAILED');
          }
          throw new Error(codeFor(cause));
        }
      } catch (error) {
        throw new Error(interrupted ? 'RUNTIME_INTERRUPTED' : closed ? 'RUNTIME_CLOSED' : codeFor(error));
      } finally {
        entry.switching = false;
        if (entry.switchController === switchController) entry.switchController = null;
      }
    }
    return Object.freeze({
      start: (id, generation) => start(id, generation),
      stop: (id, generation) => stop(id, generation),
      switchSnapshot,
      status() { return Object.freeze([...entries.values()].map(view)); },
      interrupt() {
        if (interrupted) return;
        interrupted = true; closed = true; clearInterval(monitor);
        for (const entry of entries.values()) {
          clearTimeout(entry.timer);
          entry.stopping = true; entry.error = 'RUNTIME_INTERRUPTED'; entry.state = 'error';
          revokeGateway(entry);
          // Abort listeners synchronously terminate an owned in-flight -t
          // check. No async close or filesystem deletion is scheduled here.
          entry.controller?.abort();
          entry.switchController?.abort();
          if (entry.child && !entry.exited && entry.child.exitCode === null && entry.child.signalCode === null) {
            try { entry.child.kill('SIGKILL'); } catch { /* Keep the lease on uncertainty. */ }
          }
          if (entry.server?.listening) entry.server.close();
        }
        // Old private core stages may still contain unconfirmed child state.
        // Recovery never deletes them or signals a PID found on disk. Only the
        // new runtime can own the stable ingress and fresh internal secrets.
        lease?.abandon();
      },
      close() {
        if (interrupted) return Promise.reject(new Error('RUNTIME_INTERRUPTED'));
        if (closing) return closing;
        closed = true; clearInterval(monitor);
        for (const entry of entries.values()) {
          entry.switchController?.abort();
          entry.controller?.abort();
        }
        closing = (async () => {
          await Promise.all([...entries.values()].map(entry => entry.switchJob?.catch(() => {})));
          if (interrupted) throw new Error('RUNTIME_INTERRUPTED');
          for (const entry of entries.values()) {
            entry.stopping = true; entry.error = null; entry.controller?.abort();
          }
          await Promise.all([...entries.values()].map(async entry => {
            await entry.job?.catch(() => {}); await finish(entry); await closeServer(entry.server);
          }));
          if (interrupted) throw new Error('RUNTIME_INTERRUPTED');
          lease?.release();
        })();
        return closing;
      },
    });
  };
}

export const openExitRuntime = coreRuntime();
