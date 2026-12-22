import { managedBindingValue } from './binding-records.mjs';

const fail = code => { throw new Error(code); };
const valueOnly = ({ generation, ...value }) => value;

// Native settings reads/writes are fixed trusted operations. Page input can
// choose only a stored exit and its generation.
export function createDefaultProxy({ store, connector, enable, status }) {
  let lastError = null, observed = false, available = Boolean(connector);
  const read = () => store.readDefaultProxy();
  const at = generation => {
    const row = read();
    if (store.defaultProxyGeneration() !== generation) fail('STALE_DEFAULT_PROXY');
    return row;
  };
  const save = (row, patch) => {
    store.writeDefaultProxy(row.generation, { ...valueOnly(row), ...patch });
    return read();
  };
  const running = id => {
    const row = store.view().exits.find(item => item.id === id);
    return row && status().some(item => item.exit === id && item.generation === row.generation &&
      item.state === 'running' && item.ingress === 'forwarding');
  };
  async function nativeRead() {
    if (!connector) fail('DEFAULT_PROXY_UNAVAILABLE');
    try { return await connector.readDefaultProxy(); }
    catch { lastError = 'DEFAULT_PROXY_UNAVAILABLE'; fail(lastError); }
  }
  function resolve(row, current) {
    observed = true;
    if (row.desired !== null && current === row.desired) {
      if (row.restoring) { store.clearDefaultProxy(row.generation); return null; }
      return save(row, { exitId: row.pendingExitId, pendingExitId: null, managed: row.desired,
        desired: null, phase: 'active', needsReview: false, restoring: false });
    }
    if (row.desired === null && current === row.managed)
      return save(row, { phase: 'active', needsReview: false });
    return save(row, { phase: 'conflict', needsReview: false });
  }
  async function start(row) {
    if (!row || row.phase !== 'active' || row.needsReview) return;
    const exit = store.view().exits.find(item => item.id === row.exitId);
    if (!exit || !exit.enabled) fail('DEFAULT_PROXY_RUNTIME_FAILED');
    const result = await enable(exit.id, exit.generation);
    if (result.outcome !== 'completed' || !running(exit.id)) fail('DEFAULT_PROXY_RUNTIME_FAILED');
  }
  async function write(row) {
    // Cancellation is checked before this durable intent. Once native write
    // starts, always finish bounded readback even if the page disappears.
    let failed = false;
    try { await connector.writeDefaultProxy(row.desired); } catch { failed = true; }
    let current;
    try { current = await nativeRead(); }
    catch {
      save(row, { phase: 'unknown' }); observed = false;
      fail('DEFAULT_PROXY_UNAVAILABLE');
    }
    if (current === row.managed && row.desired !== row.managed) {
      // The bounded CLI invocation has ended and readback still observes our
      // previous value. Keep that ownership, cancel only the local intent.
      save(row, { pendingExitId: null, desired: null, restoring: false, phase: 'active' });
      observed = true; lastError = 'DEFAULT_PROXY_NOT_APPLIED';
      fail(lastError);
    }
    const result = resolve(row, current);
    if (result?.phase !== 'active' && result !== null)
      fail(failed ? 'DEFAULT_PROXY_UNAVAILABLE' : 'DEFAULT_PROXY_CONFLICT');
    lastError = null;
    return { id: 'default-proxy' };
  }
  return Object.freeze({
    view() {
      const row = read();
      return { available, generation: store.defaultProxyGeneration(), exit: row?.exitId ?? null,
        pendingExit: row?.pendingExitId ?? null,
        phase: row?.phase ?? 'unset', needsReview: Boolean(row?.needsReview),
        pending: row?.desired !== null && Boolean(row), observed: Boolean(row && observed),
        running: Boolean(row && running(row.exitId)), error: lastError };
    },
    async initialize() {
      const row = read();
      try {
        const current = await nativeRead(); available = true;
        if (row && !row.needsReview) await start(resolve(row, current));
        lastError = null;
      } catch (error) {
        available = error.message === 'DEFAULT_PROXY_RUNTIME_FAILED';
        lastError = available ? error.message : 'DEFAULT_PROXY_UNAVAILABLE';
      }
    },
    async set(generation, id, exitGeneration, signal) {
      let row = at(generation);
      if (row && (row.phase !== 'active' || row.needsReview || row.desired !== null)) fail('DEFAULT_PROXY_REVIEW_REQUIRED');
      const current = await nativeRead();
      at(generation);
      if (row && current !== row.managed) {
        save(row, { phase: 'conflict' }); observed = true; fail('DEFAULT_PROXY_CONFLICT');
      }
      const exit = store.view().exits.find(item => item.id === id && item.generation === exitGeneration);
      if (!exit) fail('STALE_EXIT');
      if (signal?.aborted) fail('OPERATION_CANCELLED');
      const result = await enable(id, exitGeneration);
      if (result.outcome !== 'completed' || !running(id)) fail('DEFAULT_PROXY_RUNTIME_FAILED');
      const next = store.view().exits.find(item => item.id === id);
      const desired = managedBindingValue(next.port, store.material(id, next.generation).auth).value;
      if (!row && desired === current) fail('DEFAULT_PROXY_ALREADY_SET');
      if (row?.managed === desired) { observed = true; return { id: 'default-proxy' }; }
      // Re-read immediately before preparing a write to detect outside edits
      // made while the kernel was starting. Native CLI has no atomic CAS API.
      if (await nativeRead() !== current) fail('DEFAULT_PROXY_CONFLICT');
      if (signal?.aborted) fail('OPERATION_CANCELLED');
      store.writeDefaultProxy(generation, {
        exitId: row?.exitId ?? id, pendingExitId: id, original: row?.original ?? current,
        managed: row?.managed ?? desired, desired, phase: 'applying', needsReview: false, restoring: false,
      });
      row = read();
      return write(row);
    },
    async restore(generation, signal) {
      const row = at(generation);
      if (!row || row.phase !== 'active' || row.needsReview || row.desired !== null) fail('DEFAULT_PROXY_REVIEW_REQUIRED');
      const current = await nativeRead();
      if (current !== row.managed) {
        save(row, { phase: 'conflict' }); observed = true; fail('DEFAULT_PROXY_CONFLICT');
      }
      if (signal?.aborted) fail('OPERATION_CANCELLED');
      return write(save(row, { desired: row.original, restoring: true, phase: 'applying' }));
    },
    async reconcile(generation) {
      const row = at(generation);
      if (!row) fail('STALE_DEFAULT_PROXY');
      const current = await nativeRead();
      const next = row.desired !== null && row.desired !== row.managed && current === row.managed
        ? save(row, { pendingExitId: null, desired: null, restoring: false, phase: 'active', needsReview: false })
        : resolve(row, current);
      observed = true;
      await start(next);
      lastError = null;
      return { id: 'default-proxy' };
    },
    async release(generation) {
      const row = at(generation);
      if (!row) fail('STALE_DEFAULT_PROXY');
      const current = await nativeRead();
      if (current === row.managed || current === row.desired) fail('DEFAULT_PROXY_IN_USE');
      store.clearDefaultProxy(row.generation);
      observed = false; lastError = null;
      return { id: 'default-proxy' };
    },
  });
}
