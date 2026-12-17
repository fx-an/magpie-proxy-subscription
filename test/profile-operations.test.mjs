import { test, expect } from 'bun:test';
import { createExitOperations } from '../plugin/src/profile-operations.mjs';

function fixture({ enabled = false, generation = 1 } = {}) {
  const row = {
    id: 'exit-1', generation, enabled, source: 'source-1', revision: 1, node: 'node-1',
  };
  const storeCalls = [];
  const runtimeCalls = [];
  let runtimeEntries = [];
  let startBehavior;
  let stopBehavior;
  let switchBehavior;
  const store = {
    view() { return { exits: [{ ...row }] }; },
    setEnabled(id, expectedGeneration, value) {
      storeCalls.push(['setEnabled', id, expectedGeneration, value]);
      if (row.id !== id) throw new Error('UNKNOWN_EXIT');
      if (row.generation !== expectedGeneration) throw new Error('STALE_EXIT');
      if (row.enabled === value) return;
      row.enabled = value;
      row.generation += 1;
    },
  };
  const runtime = {
    status() { return runtimeEntries.map(entry => ({ ...entry })); },
    async start(id, expectedGeneration) {
      runtimeCalls.push(['start', id, expectedGeneration]);
      if (startBehavior) return startBehavior({ id, expectedGeneration, row, runtimeEntries });
      if (row.generation !== expectedGeneration) throw new Error('STALE_EXIT');
      if (!row.enabled) throw new Error('EXIT_DISABLED');
      runtimeEntries = [{ exit: id, generation: expectedGeneration, state: 'running',
        last_error: null, ingress: 'forwarding' }];
      return { ...runtimeEntries[0] };
    },
    async stop(id, expectedGeneration) {
      runtimeCalls.push(['stop', id, expectedGeneration]);
      if (stopBehavior) return stopBehavior({ id, expectedGeneration, row, runtimeEntries });
      const current = runtimeEntries.find(entry => entry.exit === id);
      if (!current) return;
      if (current.generation !== expectedGeneration) throw new Error('STALE_EXIT');
      runtimeEntries = [{ ...current, state: 'stopped', last_error: null, ingress: 'rejecting' }];
      return { ...runtimeEntries[0] };
    },
    async switchSnapshot(id, expectedGeneration, selected) {
      runtimeCalls.push(['switchSnapshot', id, expectedGeneration, selected]);
      if (switchBehavior) return switchBehavior({ id, expectedGeneration, selected, row, runtimeEntries });
      const current = runtimeEntries.find(entry => entry.exit === id);
      if (!current || current.generation !== expectedGeneration || current.state !== 'running')
        throw new Error('RUNTIME_NOT_RUNNING');
      Object.assign(row, selected, { generation: expectedGeneration + 1 });
      runtimeEntries = [{ ...current, generation: row.generation }];
      return { ...runtimeEntries[0] };
    },
  };
  return {
    row, store, runtime, storeCalls, runtimeCalls,
    operations: createExitOperations({ store, runtime }),
    setRuntimeEntries(entries) { runtimeEntries = entries.map(entry => ({ ...entry })); },
    setStartBehavior(value) { startBehavior = value; },
    setStopBehavior(value) { stopBehavior = value; },
    setSwitchBehavior(value) { switchBehavior = value; },
  };
}

const running = (generation = 1) => ({
  exit: 'exit-1', generation, state: 'running', last_error: null, ingress: 'forwarding',
});

test('enable persists the desired state then starts with the new generation', async () => {
  const f = fixture();
  const result = await f.operations.enable('exit-1', 1);
  expect(f.storeCalls).toEqual([['setEnabled', 'exit-1', 1, true]]);
  expect(f.runtimeCalls).toEqual([['start', 'exit-1', 2]]);
  expect(result).toMatchObject({
    action: 'enable', outcome: 'completed', consistency: 'aligned',
    config: { generation: 2, enabled: true }, runtime: { generation: 2, state: 'running' },
  });
});

test('stale generations have no storage or runtime side effects', async () => {
  const f = fixture({ generation: 2 });
  await expect(f.operations.enable('exit-1', 1)).rejects.toThrow('STALE_EXIT');
  expect(f.storeCalls).toEqual([]);
  expect(f.runtimeCalls).toEqual([]);
});

test('failed start preserves enabled intent and reports the observed runtime state', async () => {
  const f = fixture();
  f.setStartBehavior(async ({ id, expectedGeneration, runtimeEntries }) => {
    runtimeEntries.splice(0, runtimeEntries.length, {
      exit: id, generation: expectedGeneration, state: 'error',
      last_error: 'RUNTIME_START_TIMEOUT', ingress: 'rejecting',
    });
    throw new Error('RUNTIME_START_TIMEOUT');
  });
  const result = await f.operations.enable('exit-1', 1);
  expect(result).toMatchObject({
    outcome: 'partial', consistency: 'mismatch', error: 'RUNTIME_START_TIMEOUT',
    config: { generation: 2, enabled: true },
    runtime: { generation: 2, state: 'error', ingress: 'rejecting' },
  });
  expect(f.row.enabled).toBe(true);
});

test('same-exit commands serialize and a stale second command is rejected', async () => {
  const f = fixture();
  let release;
  let entered;
  const enteredStart = new Promise(resolve => { entered = resolve; });
  const holdStart = new Promise(resolve => { release = resolve; });
  f.setStartBehavior(async ({ id, expectedGeneration, runtimeEntries }) => {
    entered();
    await holdStart;
    runtimeEntries.splice(0, runtimeEntries.length, {
      exit: id, generation: expectedGeneration, state: 'running',
      last_error: null, ingress: 'forwarding',
    });
  });
  const first = f.operations.enable('exit-1', 1);
  await enteredStart;
  const second = f.operations.enable('exit-1', 1);
  release();
  expect((await first).outcome).toBe('completed');
  await expect(second).rejects.toThrow('STALE_EXIT');
  expect(f.runtimeCalls).toHaveLength(1);
});

test('disable uses the runtime entry generation and confirms the persisted disabled state', async () => {
  const f = fixture({ enabled: true, generation: 4 });
  f.setRuntimeEntries([running(4)]);
  const result = await f.operations.disable('exit-1', 4);
  expect(f.storeCalls).toEqual([['setEnabled', 'exit-1', 4, false]]);
  expect(f.runtimeCalls).toEqual([['stop', 'exit-1', 4]]);
  expect(result).toMatchObject({
    action: 'disable', outcome: 'completed', consistency: 'aligned',
    config: { generation: 5, enabled: false }, runtime: { generation: 4, state: 'stopped' },
  });
});

test('disable records the fail-closed intent even when local runtime cleanup needs review', async () => {
  const f = fixture({ enabled: true, generation: 4 });
  f.setRuntimeEntries([running(4)]);
  f.setStopBehavior(async ({ id, expectedGeneration, runtimeEntries }) => {
    runtimeEntries.splice(0, runtimeEntries.length, {
      exit: id, generation: expectedGeneration, state: 'error',
      last_error: 'RUNTIME_CLEANUP_FAILED', ingress: 'rejecting',
    });
    throw new Error('RUNTIME_CLEANUP_FAILED');
  });
  const result = await f.operations.disable('exit-1', 4);
  expect(result).toMatchObject({
    outcome: 'partial', consistency: 'mismatch', error: 'RUNTIME_CLEANUP_FAILED',
    config: { generation: 5, enabled: false },
    runtime: { generation: 4, state: 'error', ingress: 'rejecting' },
  });
  expect(f.storeCalls).toHaveLength(1);
  expect(f.runtimeCalls).toEqual([['stop', 'exit-1', 4]]);
});

test('a runtime that rejects stop leaves the persisted disable intent for review', async () => {
  const f = fixture({ enabled: true, generation: 4 });
  f.setRuntimeEntries([running(4)]);
  f.setStopBehavior(async () => {
    throw new Error('RUNTIME_SWITCHING');
  });
  const result = await f.operations.disable('exit-1', 4);
  expect(result).toMatchObject({
    outcome: 'partial', consistency: 'mismatch', error: 'RUNTIME_SWITCHING',
    config: { generation: 5, enabled: false },
  });
});

test('disable readback preserves a concurrent re-enable and reports the generation conflict', async () => {
  const f = fixture({ enabled: true, generation: 4 });
  f.setRuntimeEntries([running(4)]);
  f.setStopBehavior(async ({ id, expectedGeneration, row, runtimeEntries }) => {
    row.enabled = true;
    row.generation = 6;
    row.revision = 2;
    row.node = 'node-2';
    runtimeEntries.splice(0, runtimeEntries.length, {
      exit: id, generation: expectedGeneration, state: 'stopped',
      last_error: null, ingress: 'rejecting',
    });
  });
  const result = await f.operations.disable('exit-1', 4);
  expect(result).toMatchObject({
    outcome: 'partial', consistency: 'mismatch', error: 'STALE_EXIT',
    config: { generation: 6, enabled: true, revision: 2, node: 'node-2' },
    runtime: { generation: 4, state: 'stopped' },
  });
  expect(f.row.enabled).toBe(true);
  expect(f.row.generation).toBe(6);
});

test('snapshot switch reports the committed snapshot and its new generation', async () => {
  const f = fixture({ enabled: true, generation: 2 });
  f.setRuntimeEntries([running(2)]);
  const selected = { source: 'source-1', revision: 2, node: 'node-2' };
  const result = await f.operations.switchSnapshot('exit-1', 2, selected);
  expect(f.runtimeCalls).toEqual([['switchSnapshot', 'exit-1', 2, selected]]);
  expect(result).toMatchObject({
    action: 'switch_snapshot', outcome: 'completed', consistency: 'aligned',
    config: { generation: 3, enabled: true, revision: 2, node: 'node-2' },
    runtime: { generation: 3, state: 'running' },
  });
});

test('a rejected candidate with the old runtime intact is reported as not applied', async () => {
  const f = fixture({ enabled: true, generation: 2 });
  f.setRuntimeEntries([running(2)]);
  f.setSwitchBehavior(async () => { throw new Error('RUNTIME_START_TIMEOUT'); });
  const result = await f.operations.switchSnapshot('exit-1', 2,
    { source: 'source-1', revision: 2, node: 'node-2' });
  expect(result).toMatchObject({
    outcome: 'not_applied', consistency: 'aligned', error: 'RUNTIME_START_TIMEOUT',
    config: { generation: 2, revision: 1, node: 'node-1' },
    runtime: { generation: 2, state: 'running' },
  });
});

test('rollback failure leaves the old snapshot and reports a rejecting runtime', async () => {
  const f = fixture({ enabled: true, generation: 2 });
  f.setRuntimeEntries([running(2)]);
  f.setSwitchBehavior(async ({ id, expectedGeneration, runtimeEntries }) => {
    runtimeEntries.splice(0, runtimeEntries.length, {
      exit: id, generation: expectedGeneration, state: 'error',
      last_error: 'RUNTIME_SWITCH_ROLLBACK_FAILED', ingress: 'rejecting',
    });
    throw new Error('RUNTIME_SWITCH_ROLLBACK_FAILED');
  });
  const result = await f.operations.switchSnapshot('exit-1', 2,
    { source: 'source-1', revision: 2, node: 'node-2' });
  expect(result).toMatchObject({
    outcome: 'partial', consistency: 'mismatch', error: 'RUNTIME_SWITCH_ROLLBACK_FAILED',
    config: { generation: 2, revision: 1, node: 'node-1' },
    runtime: { generation: 2, state: 'error', ingress: 'rejecting' },
  });
});

test('inspect distinguishes missing local runtime evidence from a confirmed stopped entry', () => {
  const f = fixture({ enabled: false, generation: 3 });
  expect(f.operations.inspect('exit-1')).toMatchObject({
    config: { enabled: false, generation: 3 }, runtime: null, consistency: 'unobserved',
  });
  f.setRuntimeEntries([{ exit: 'exit-1', generation: 2, state: 'stopped',
    last_error: null, ingress: 'rejecting' }]);
  expect(f.operations.inspect('exit-1')).toMatchObject({ consistency: 'aligned' });
});
