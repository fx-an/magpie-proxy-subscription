const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

function fail(code) { throw new Error(code); }

function errorCode(error) {
  return ERROR_CODE.test(error?.message ?? '') ? error.message : 'OPERATION_FAILED';
}

function selection(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).sort().join(',') !== 'node,revision,source' ||
      typeof value.source !== 'string' || !value.source ||
      !Number.isSafeInteger(value.revision) || value.revision < 1 ||
      typeof value.node !== 'string' || !value.node)
    fail('INVALID_SELECTION');
  return Object.freeze({ source: value.source, revision: value.revision, node: value.node });
}

function projectExit(row) {
  return row && Object.freeze({
    id: row.id,
    generation: row.generation,
    enabled: Boolean(row.enabled),
    source: row.source,
    revision: row.revision,
    node: row.node,
  });
}

function projectRuntime(row) {
  return row && Object.freeze({
    generation: row.generation,
    state: row.state,
    last_error: ERROR_CODE.test(row.last_error ?? '') ? row.last_error : null,
    ingress: row.ingress === 'forwarding' ? 'forwarding' : 'rejecting',
  });
}

function sameSnapshot(row, selected) {
  return row?.source === selected.source && row?.revision === selected.revision && row?.node === selected.node;
}

export function createExitOperations({ store, runtime } = {}) {
  if (!store || typeof store.view !== 'function' || typeof store.setEnabled !== 'function' ||
      !runtime || !['start', 'stop', 'switchSnapshot', 'status'].every(name => typeof runtime[name] === 'function'))
    fail('INVALID_OPERATION_OPTIONS');

  const locks = new Map();

  function serialize(id, operation) {
    const previous = locks.get(id) ?? Promise.resolve();
    const job = previous.catch(() => {}).then(operation);
    const tail = job.then(() => undefined, () => undefined);
    locks.set(id, tail);
    return job.finally(() => {
      if (locks.get(id) === tail) locks.delete(id);
    });
  }

  function findExit(id) {
    let row;
    try { row = store.view().exits.find(item => item.id === id); }
    catch { fail('PROFILE_UNAVAILABLE'); }
    if (!row) fail('UNKNOWN_EXIT');
    return row;
  }

  function requireGeneration(id, generation) {
    if (typeof id !== 'string' || !id || !Number.isSafeInteger(generation) || generation < 1)
      fail('INVALID_OPERATION');
    const row = findExit(id);
    if (row.generation !== generation) fail('STALE_EXIT');
    return row;
  }

  function localRuntime(id) {
    try {
      const entries = runtime.status();
      if (!Array.isArray(entries)) return { row: null, unavailable: true };
      return { row: entries.find(item => item.exit === id) ?? null, unavailable: false };
    } catch {
      return { row: null, unavailable: true };
    }
  }

  function consistency(config, local, statusUnavailable = false) {
    if (!config || statusUnavailable) return 'unknown';
    if (!local) return 'unobserved';
    if (config.enabled)
      return local.generation === config.generation && local.state === 'running' && local.ingress === 'forwarding'
        ? 'aligned' : 'mismatch';
    return local.state === 'stopped' && local.ingress === 'rejecting' ? 'aligned' : 'mismatch';
  }

  function inspectState(id) {
    let config;
    try { config = projectExit(findExit(id)); }
    catch (error) {
      if (error.message === 'UNKNOWN_EXIT') throw error;
      return { exit: id, config: null, runtime: null, consistency: 'unknown', error: errorCode(error) };
    }
    const observation = localRuntime(id);
    const runtimeUnavailable = observation.unavailable;
    const local = projectRuntime(observation.row);
    return {
      exit: id,
      config,
      runtime: local ?? null,
      consistency: consistency(config, local, runtimeUnavailable),
      error: runtimeUnavailable ? 'RUNTIME_STATUS_UNAVAILABLE' : null,
    };
  }

  function result(id, action, outcome, error = null) {
    let observed;
    try { observed = inspectState(id); }
    catch (failure) {
      return {
        exit: id, action, outcome: 'partial', config: null, runtime: null,
        consistency: 'unknown', error: error ?? errorCode(failure),
      };
    }
    return { ...observed, action, outcome, error: error ?? observed.error };
  }

  return Object.freeze({
    inspect(id) {
      if (typeof id !== 'string' || !id) fail('INVALID_OPERATION');
      return Object.freeze(inspectState(id));
    },

    enable(id, generation) {
      return serialize(id, async () => {
        const before = requireGeneration(id, generation);
        if (!before.enabled) store.setEnabled(id, generation, true);

        let configured;
        try { configured = findExit(id); }
        catch (error) { return result(id, 'enable', 'partial', errorCode(error)); }
        const expectedGeneration = before.generation + Number(!before.enabled);
        if (!configured.enabled || configured.generation !== expectedGeneration)
          return result(id, 'enable', 'partial', 'STALE_EXIT');
        try {
          await runtime.start(id, configured.generation);
        } catch (error) {
          const observed = result(id, 'enable', 'partial', errorCode(error));
          if (observed.config?.enabled && observed.consistency === 'aligned')
            return { ...observed, outcome: 'completed', error: null };
          return observed;
        }
        const observed = result(id, 'enable', 'partial');
        if (observed.config?.enabled && observed.consistency === 'aligned')
          return { ...observed, outcome: 'completed', error: null };
        if (observed.config && (!observed.config.enabled || observed.config.generation !== expectedGeneration))
          return { ...observed, error: observed.error ?? 'STALE_EXIT' };
        if (!observed.error) return { ...observed, error: 'OPERATION_STATE_UNCONFIRMED' };
        return observed;
      });
    },

    disable(id, generation) {
      return serialize(id, async () => {
        const before = requireGeneration(id, generation);
        const runtimeBefore = localRuntime(id);

        // Persist the fail-closed intent first. The runtime monitor may begin
        // cleanup at the same time as this explicit stop, so stop uses the
        // generation held by this runtime entry before the profile mutation.
        try {
          if (before.enabled) store.setEnabled(id, generation, false);
        } catch (error) {
          return result(id, 'disable', 'not_applied', errorCode(error));
        }

        let configured;
        try { configured = findExit(id); }
        catch (error) { return result(id, 'disable', 'partial', errorCode(error)); }
        const expectedGeneration = before.generation + Number(before.enabled);
        if (configured.enabled || configured.generation !== expectedGeneration)
          return result(id, 'disable', 'partial', 'STALE_EXIT');
        if (runtimeBefore.unavailable)
          return result(id, 'disable', 'partial', 'RUNTIME_STATUS_UNAVAILABLE');
        const stopGeneration = runtimeBefore.row?.generation ?? before.generation;
        try { await runtime.stop(id, stopGeneration); }
        catch (error) { return result(id, 'disable', 'partial', errorCode(error)); }

        const observed = result(id, 'disable', 'partial');
        if (observed.config?.enabled === false && observed.consistency === 'aligned')
          return { ...observed, outcome: 'completed', error: null };
        if (observed.config && (observed.config.enabled || observed.config.generation !== expectedGeneration))
          return { ...observed, error: observed.error ?? 'STALE_EXIT' };
        if (!observed.error) return { ...observed, error: 'OPERATION_STATE_UNCONFIRMED' };
        return observed;
      });
    },

    switchSnapshot(id, generation, selectedValue) {
      const selected = selection(selectedValue);
      return serialize(id, async () => {
        const before = requireGeneration(id, generation);
        let failure = null;
        try { await runtime.switchSnapshot(id, generation, selected); }
        catch (error) { failure = errorCode(error); }

        const observed = result(id, 'switch_snapshot', 'partial', failure);
        if (observed.config?.enabled && sameSnapshot(observed.config, selected) &&
            observed.consistency === 'aligned')
          return { ...observed, outcome: sameSnapshot(before, selected) ? 'unchanged' : 'completed', error: null };
        if (failure && observed.config?.generation === before.generation &&
            sameSnapshot(observed.config, before) && observed.consistency === 'aligned')
          return { ...observed, outcome: 'not_applied' };
        if (observed.config) {
          const keptOld = sameSnapshot(observed.config, before);
          const committedCandidate = sameSnapshot(observed.config, selected);
          const expectedGeneration = before.generation + Number(!sameSnapshot(before, selected) && committedCandidate);
          if ((!keptOld && !committedCandidate) || observed.config.generation !== expectedGeneration)
            return { ...observed, error: observed.error ?? 'STALE_EXIT' };
        }
        if (!observed.error) return { ...observed, error: failure ?? 'OPERATION_STATE_UNCONFIRMED' };
        return observed;
      });
    },
  });
}
