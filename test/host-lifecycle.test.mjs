import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { hostRuntime } from '../plugin/src/host-lifecycle.mjs';

function fixture() {
  const host = new EventEmitter(), calls = [];
  const runtime = {
    start: (...args) => calls.push(['start', ...args]),
    stop: (...args) => calls.push(['stop', ...args]),
    switchSnapshot: (...args) => calls.push(['switchSnapshot', ...args]),
    status: () => [],
    close: async () => { calls.push(['close']); },
    interrupt: () => { calls.push(['interrupt']); },
  };
  return { host, runtime, calls, attach: hostRuntime({ host }) };
}

test('host attachment is explicit, single per runtime and does not activate it', () => {
  const f = fixture();
  assert.equal(f.host.listenerCount('exit'), 0);
  const session = f.attach(f.runtime);
  assert.equal(f.attach(f.runtime), session);
  assert.equal(f.host.listenerCount('exit'), 1);
  assert.deepEqual(f.calls, []); assert.deepEqual(session.status(), []);
  session.start('exit-id', 2); session.stop('exit-id', 2);
  const selected = { source: 'source', revision: 3, node: 'node' };
  session.switchSnapshot('exit-id', 2, selected);
  assert.deepEqual(f.calls, [['start', 'exit-id', 2], ['stop', 'exit-id', 2], ['switchSnapshot', 'exit-id', 2, selected]]);
});

test('explicit close waits for cleanup before removing its own exit listener', async () => {
  const f = fixture(); let release;
  f.runtime.close = () => new Promise(resolve => { release = resolve; });
  let unrelated = 0; f.host.on('exit', () => unrelated++);
  const session = f.attach(f.runtime), closing = session.close();
  assert.equal(session.close(), closing);
  await assert.rejects(session.start('exit-id', 2), /RUNTIME_CLOSED/);
  await assert.rejects(session.stop('exit-id', 2), /RUNTIME_CLOSED/);
  await assert.rejects(session.switchSnapshot('exit-id', 2, {}), /RUNTIME_CLOSED/);
  await Promise.resolve(); assert.equal(f.host.listenerCount('exit'), 2);
  release(); await closing;
  assert.equal(f.host.listenerCount('exit'), 1);
  f.host.emit('exit', 0);
  assert.equal(unrelated, 1); assert.deepEqual(f.calls, []);
});

test('stock exit synchronously interrupts without claiming graceful cleanup or hiding other listeners', () => {
  const f = fixture(); let unrelated = 0;
  f.host.on('exit', () => unrelated++);
  f.attach(f.runtime); f.host.emit('exit', 0);
  assert.deepEqual(f.calls, [['interrupt']]); assert.equal(unrelated, 1);
});

test('failed explicit cleanup retains the emergency exit listener', async () => {
  const f = fixture();
  f.runtime.close = async () => { throw new Error('RUNTIME_CLEANUP_FAILED'); };
  const session = f.attach(f.runtime);
  await assert.rejects(session.close(), /RUNTIME_CLEANUP_FAILED/);
  assert.equal(f.host.listenerCount('exit'), 1);
  f.host.emit('exit', 1); assert.deepEqual(f.calls, [['interrupt']]);
});

test('invalid runtime objects cannot attach shared process listeners', () => {
  const f = fixture();
  assert.throws(() => f.attach({ close() {} }), /INVALID_HOST_RUNTIME/);
  assert.equal(f.host.listenerCount('exit'), 0);
});
