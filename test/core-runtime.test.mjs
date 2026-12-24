import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createConnection, createServer } from 'node:net';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import initialize, { coreBackend, openProfile } from '../plugin/index.mjs';
import { coreRuntime } from '../plugin/src/core-runtime.mjs';
import { createExitOperations } from '../plugin/src/profile-operations.mjs';
import { requireGeneratedConfig } from '../plugin/src/core-config.mjs';
import { acquireRuntimeOwner } from '../plugin/src/runtime-owner.mjs';
import { createPrivateDirectory, temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { hostRuntime } from '../plugin/src/host-lifecycle.mjs';
import { EventEmitter } from 'node:events';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const usedPorts = new Set();
async function until(predicate) {
  const end = Date.now() + 10000;
  while (!predicate()) { if (Date.now() > end) throw new Error('TEST_WAIT_TIMEOUT'); await wait(25); }
}
async function freePort() {
  while (true) {
    const server = createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const port = server.address().port; await new Promise(resolve => server.close(resolve));
    if (!usedPorts.has(port)) { usedPorts.add(port); return port; }
  }
}
async function occupied(port) {
  const server = createServer();
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
    await new Promise(resolve => server.close(resolve)); return false;
  } catch (error) { if (error.code === 'EADDRINUSE') return true; throw error; }
}
async function unauthorizedStatus(port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port }); let data = '';
    socket.setTimeout(2000, () => { socket.destroy(); reject(new Error('TEST_SOCKET_TIMEOUT')); });
    socket.on('error', error => { if (error.code !== 'ECONNRESET') reject(error); });
    socket.once('connect', () => socket.write('CONNECT never.invalid:443 HTTP/1.1\r\nHost: never.invalid:443\r\n\r\n'));
    socket.on('data', chunk => { data += chunk.toString(); if (data.includes('\r\n\r\n')) socket.destroy(); });
    socket.once('close', () => resolve(data.split('\r\n', 1)[0]));
  });
}
async function fixture(t, { mode = 'ok', modeFor, check, startupMs = 20000 } = {}) {
  const root = temporaryPrivateDirectory(tmpdir(), 'core-runtime-test-'), directory = join(root, 'runtime');
  createPrivateDirectory(directory);
  const store = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(11));
  const source = store.addSource('Synthetic', 'https://example.invalid/list');
  store.publishSubscription(store.beginRefresh(source), 'http://synthetic:synthetic-node-secret@proxy.invalid:80#Synthetic');
  const node = store.view().nodes[0], port = await freePort();
  const id = store.createExit('Synthetic exit', { source, revision: node.revision, node: node.id }, port);
  store.setEnabled(id, 1, true);
  const children = [], launches = [], configs = [], runtimes = [];
  const open = () => {
    const runtime = coreRuntime({
      startupMs,
      check: check ?? (async plan => { requireGeneratedConfig(plan); return { valid: true }; }),
      launch(binary, args, options) {
        assert.equal(binary, process.execPath);
        launches.push(options); configs.push(JSON.parse(readFileSync(args[3], 'utf8')));
        const selectedMode = modeFor?.(configs.at(-1), children.length) ?? mode;
        const child = spawn(binary, [fileURLToPath(new URL('./core-runtime-fake.mjs', import.meta.url)), selectedMode, ...args], options);
        children.push(child); return child;
      },
    })({ directory, store, registry: { resolveActive: () => ({ executable: process.execPath }) } });
    runtimes.push(runtime); return runtime;
  };
  t.after(async () => {
    for (const runtime of runtimes) { runtime.interrupt(); await runtime.close().catch(() => {}); }
    await Promise.all(children.map(child => child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve() : once(child, 'close')));
    store.close(); rmSync(root, { recursive: true, force: true });
  });
  return { root, directory, store, source, node, id, port, children, launches, configs, open };
}

function publishNewSelection(f) {
  f.store.publishSubscription(f.store.beginRefresh(f.source),
    'http://new-synthetic:new-node-secret@new-proxy.invalid:8081#New');
  const node = f.store.view().nodes[0];
  return { source: node.source, revision: node.revision, node: node.id };
}

test('loading and opening a runtime acquires no lease and starts no listener', { timeout: 120000 }, async t => {
  const f = await fixture(t);
  assert.deepEqual(await initialize.server({}, { experimentalPageService: false }), {});
  assert.equal(typeof (await coreBackend()).openExitRuntime, 'function');
  assert.equal(typeof (await coreBackend()).createExitOperations, 'function');
  const runtime = f.open(); assert.deepEqual(runtime.status(), []);
  assert.deepEqual(readdirSync(f.directory), []); assert.equal(await occupied(f.port), false);
  assert.equal(f.children.length, 0);
  await runtime.close(); await assert.rejects(runtime.start(f.id, 2), /RUNTIME_CLOSED/);
});

test('stale and disabled exits fail before any runtime ownership or process creation', { timeout: 120000 }, async t => {
  const f = await fixture(t), runtime = f.open();
  await assert.rejects(runtime.start(f.id, 1), /STALE_EXIT/);
  f.store.setEnabled(f.id, 2, false);
  await assert.rejects(runtime.start(f.id, 3), /EXIT_DISABLED/);
  assert.deepEqual(readdirSync(f.directory), []); assert.equal(f.children.length, 0);
});

test('start is single-flight, stop retains a rejecting port and close releases it', { timeout: 120000 }, async t => {
  const f = await fixture(t), runtime = f.open();
  const first = runtime.start(f.id, 2); assert.equal(runtime.start(f.id, 2), first);
  const status = await first;
  assert.deepEqual(status, { exit: f.id, generation: 2, state: 'running', last_error: null, ingress: 'forwarding' });
  assert.equal(f.children.length, 1); assert.equal(await unauthorizedStatus(f.port), 'HTTP/1.1 407 Proxy Authentication Required');
  await assert.rejects(runtime.stop(f.id, 1), /STALE_EXIT/);
  const child = f.children[0];
  assert.equal((await runtime.stop(f.id, 2)).state, 'stopped');
  assert.ok(child.exitCode !== null || child.signalCode !== null);
  assert.equal(await occupied(f.port), true);
  assert.equal(await unauthorizedStatus(f.port), '');
  assert.equal(readdirSync(f.directory).filter(x => x.startsWith('core-runtime-')).length, 0);
  assert.equal((await runtime.start(f.id, 2)).state, 'running'); assert.equal(f.children.length, 2);
  await runtime.close(); assert.equal(await occupied(f.port), false);
  assert.deepEqual(readdirSync(f.directory), ['runtime.lock.sqlite']);
});

test('profile operations disable through the runtime monitor and confirm the local stopped state', { timeout: 120000 }, async t => {
  const f = await fixture(t), runtime = f.open();
  await runtime.start(f.id, 2);
  const operations = createExitOperations({ store: f.store, runtime });
  const result = await operations.disable(f.id, 2);
  assert.equal(result.outcome, 'completed');
  assert.equal(result.consistency, 'aligned');
  assert.deepEqual(result.config, {
    id: f.id, generation: 3, enabled: false, source: f.source,
    revision: f.node.revision, node: f.node.id,
  });
  assert.equal(result.runtime.generation, 2);
  assert.equal(result.runtime.state, 'stopped');
  assert.equal(await occupied(f.port), true);
});

test('a failed candidate configuration check leaves the running exit and snapshot untouched', { timeout: 120000 }, async t => {
  const f = await fixture(t, { check: async plan => {
    requireGeneratedConfig(plan);
    if (JSON.parse(plan.text).proxies[0].server === 'new-proxy.invalid')
      throw new Error('candidate config rejected');
    return { valid: true };
  } });
  const runtime = f.open();
  await runtime.start(f.id, 2);
  const old = f.store.view().exits[0], oldChild = f.children[0];
  const selected = publishNewSelection(f);
  await assert.rejects(runtime.switchSnapshot(f.id, 2, selected), /RUNTIME_START_FAILED/);
  assert.equal(oldChild.exitCode, null);
  assert.equal(runtime.status()[0].state, 'running');
  assert.equal(runtime.status()[0].generation, 2);
  assert.equal(f.store.view().exits[0].node, old.node);
  assert.equal(f.store.view().exits[0].revision, old.revision);
});

test('a running exit switches to a new snapshot on the stable port and closes the old core', { timeout: 120000 }, async t => {
  const f = await fixture(t), runtime = f.open();
  await runtime.start(f.id, 2);
  const oldChild = f.children[0], old = f.store.view().exits[0], selected = publishNewSelection(f);
  const status = await runtime.switchSnapshot(f.id, 2, selected);
  assert.equal(status.state, 'running');
  assert.equal(status.generation, 3);
  assert.equal(f.children.length, 2);
  assert.ok(oldChild.exitCode !== null || oldChild.signalCode !== null);
  assert.equal(f.configs.at(-1).proxies[0].server, 'new-proxy.invalid');
  const current = f.store.view().exits[0];
  assert.equal(current.node, selected.node);
  assert.equal(current.port, old.port);
  assert.equal(current.enabled, true);
  assert.equal(await occupied(old.port), true);
});

test('a candidate core startup failure restores the historical snapshot and restarts it', { timeout: 120000 }, async t => {
  const f = await fixture(t, {
    startupMs: process.platform === 'win32' ? 10000 : 500,
    modeFor: config => config.proxies[0].server === 'new-proxy.invalid' ? 'silent' : 'ok',
  });
  const runtime = f.open();
  await runtime.start(f.id, 2);
  const oldChild = f.children[0], old = f.store.view().exits[0], selected = publishNewSelection(f);
  await assert.rejects(runtime.switchSnapshot(f.id, 2, selected), /RUNTIME_START_TIMEOUT/);
  assert.ok(oldChild.exitCode !== null || oldChild.signalCode !== null);
  assert.equal(f.children.length, 3);
  assert.equal(f.configs[1].proxies[0].server, 'new-proxy.invalid');
  assert.equal(f.configs[2].proxies[0].server, 'proxy.invalid');
  const restored = f.store.view().exits[0];
  assert.equal(restored.node, old.node);
  assert.equal(restored.revision, old.revision);
  assert.equal(restored.enabled, true);
  assert.equal(runtime.status()[0].state, 'running');
  assert.equal(runtime.status()[0].generation, 2);
  assert.equal(await occupied(old.port), true);
});

test('a failed candidate and failed rollback keep the original stored snapshot', { timeout: 120000 }, async t => {
  const f = await fixture(t, { startupMs: process.platform === 'win32' ? 10000 : 500,
    modeFor: (_config, index) => index === 0 ? 'ok' : 'silent' });
  const runtime = f.open();
  await runtime.start(f.id, 2);
  const original = f.store.view().exits[0], selected = publishNewSelection(f);
  await assert.rejects(runtime.switchSnapshot(f.id, 2, selected), /RUNTIME_SWITCH_ROLLBACK_FAILED/);
  const current = f.store.view().exits[0];
  assert.equal(current.node, original.node);
  assert.equal(current.revision, original.revision);
  assert.equal(current.generation, 2);
  assert.equal(runtime.status()[0].state, 'error');
  assert.equal(f.children.length, 3);
  assert.ok(f.children.every(child => child.exitCode !== null || child.signalCode !== null));
});

test('closing during candidate preflight cancels switching and then closes the old runtime', { timeout: 120000 }, async t => {
  let entered;
  const waiting = new Promise(resolve => entered = resolve);
  const f = await fixture(t, { check: async (plan, { signal }) => {
    requireGeneratedConfig(plan);
    if (JSON.parse(plan.text).proxies[0].server !== 'new-proxy.invalid') return { valid: true };
    entered();
    return new Promise((resolve, reject) => signal.addEventListener('abort',
      () => reject(new Error('CORE_CHECK_CANCELLED')), { once: true }));
  } });
  const runtime = f.open();
  await runtime.start(f.id, 2);
  const old = f.store.view().exits[0], selected = publishNewSelection(f);
  const switching = runtime.switchSnapshot(f.id, 2, selected);
  await waiting;
  await assert.rejects(runtime.switchSnapshot(f.id, 2, selected), /RUNTIME_SWITCHING/);
  await assert.rejects(runtime.stop(f.id, 2), /RUNTIME_SWITCHING/);
  const closing = runtime.close();
  await assert.rejects(switching, /RUNTIME_CLOSED/);
  await closing;
  const current = f.store.view().exits[0];
  assert.equal(current.node, old.node);
  assert.equal(current.revision, old.revision);
  assert.equal(runtime.status()[0].state, 'stopped');
  assert.equal(await occupied(old.port), false);
});

test('an occupied stable port never starts or terminates an unrelated listener', { timeout: 120000 }, async t => {
  const f = await fixture(t), blocker = createServer(socket => socket.end('unrelated'));
  blocker.listen(f.port, '127.0.0.1'); await once(blocker, 'listening');
  t.after(() => new Promise(resolve => blocker.close(resolve)));
  const runtime = f.open();
  await assert.rejects(runtime.start(f.id, 2), /^Error: PORT_IN_USE$/);
  assert.equal(f.children.length, 0); assert.equal(blocker.listening, true);
  await runtime.close(); assert.equal(blocker.listening, true);
});

test('failed configuration checks return fixed errors and never launch a core', { timeout: 120000 }, async t => {
  const f = await fixture(t, { check: async () => { throw new Error('synthetic-node-secret private path'); } });
  const runtime = f.open();
  await assert.rejects(runtime.start(f.id, 2), /^Error: RUNTIME_START_FAILED$/);
  assert.equal(f.children.length, 0);
  assert.equal(JSON.stringify(runtime.status()).includes('synthetic-node-secret'), false);
  assert.equal(await occupied(f.port), true);
});

for (const mode of ['silent', 'wrong-auth', 'exit', 'flood']) {
  test(`a ${mode} core cannot become ready and its owned process is reaped`, { timeout: 120000 }, async t => {
    const f = await fixture(t, { mode, startupMs: process.platform === 'win32' ? 10000 : 1500 }), runtime = f.open();
    await assert.rejects(runtime.start(f.id, 2), /^Error: RUNTIME_(START_TIMEOUT|START_FAILED|OUTPUT_LIMIT)$/);
    assert.equal(runtime.status()[0].state, 'error');
    assert.equal(f.children.length, 1);
    assert.ok(f.children.every(child => child.exitCode !== null || child.signalCode !== null));
    assert.equal(readdirSync(f.directory).filter(x => x.startsWith('core-runtime-')).length, 0);
    assert.equal(JSON.stringify(runtime.status()).includes('synthetic-private-diagnostic'), false);
  });
}

test('a changed exit during startup cannot publish a stale running instance', { timeout: 120000 }, async t => {
  let release, checked;
  const checking = new Promise(resolve => checked = resolve);
  const f = await fixture(t, { check: async () => { checked(); await new Promise(resolve => release = resolve); } });
  const runtime = f.open(), start = runtime.start(f.id, 2); await checking;
  f.store.setEnabled(f.id, 2, false); release();
  await assert.rejects(start, /STALE_EXIT/); assert.equal(f.children.length, 0);
});

test('a later disable or core exit stops the instance and keeps ingress rejecting', { timeout: 120000 }, async t => {
  const f = await fixture(t), runtime = f.open();
  await runtime.start(f.id, 2); f.store.setEnabled(f.id, 2, false);
  await until(() => runtime.status()[0].state === 'error');
  assert.equal(runtime.status()[0].last_error, 'STALE_EXIT');
  assert.equal(await unauthorizedStatus(f.port), '');
  f.store.setEnabled(f.id, 3, true); await runtime.start(f.id, 4);
  f.children.at(-1).kill('SIGKILL');
  await until(() => runtime.status()[0].state === 'error');
  assert.equal(runtime.status()[0].last_error, 'RUNTIME_EXITED');
  assert.equal(await unauthorizedStatus(f.port), '');
});

test('another controller is refused until the original owner fully closes', { timeout: 120000 }, async t => {
  const f = await fixture(t), first = f.open(), second = f.open();
  await first.start(f.id, 2);
  await assert.rejects(second.start(f.id, 2), /RUNTIME_OWNER_UNAVAILABLE/);
  await first.stop(f.id, 2);
  await assert.rejects(second.start(f.id, 2), /RUNTIME_OWNER_UNAVAILABLE/);
  await first.close(); assert.equal((await second.start(f.id, 2)).state, 'running');
});

test('runtime environment, configuration and status keep secrets inside the backend', { timeout: 120000 }, async t => {
  const f = await fixture(t), runtime = f.open();
  await runtime.start(f.id, 2);
  const options = f.launches[0], config = f.configs[0];
  assert.equal(options.detached, false);
  assert.deepEqual(Object.keys(options.env).sort(), (process.platform === 'win32'
    ? ['HOME', 'USERPROFILE', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'SystemRoot', 'TEMP', 'TMP']
    : ['HOME', 'USERPROFILE', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME']).sort());
  assert.equal(config['bind-address'], '127.0.0.1'); assert.deepEqual(config.rules, ['MATCH,selected']);
  assert.notEqual(config.authentication[0], `magpie:${f.store.material(f.id, 2).auth}`);
  const status = JSON.stringify(runtime.status());
  for (const secret of ['synthetic-node-secret', config.authentication[0], options.cwd, f.children[0].pid.toString()])
    assert.equal(status.includes(secret), false);
});

test('unexpected lease contents are preserved and never recursively deleted', { timeout: 120000 }, async t => {
  const f = await fixture(t), owner = acquireRuntimeOwner(f.directory);
  writeFileSync(join(f.directory, 'runtime.owner', 'unknown'), 'preserve me', { mode: 0o600 });
  assert.throws(() => owner.release(), /RUNTIME_OWNERSHIP_LOST/);
  assert.equal(existsSync(join(f.directory, 'runtime.owner', 'owner.json')), true);
  assert.equal(readFileSync(join(f.directory, 'runtime.owner', 'unknown'), 'utf8'), 'preserve me');
  await assert.rejects(f.open().start(f.id, 2), /RUNTIME_OWNER_UNAVAILABLE/);
  owner.abandon();
});

test('a live independent owner blocks startup and a crashed v2 owner is recovered without deleting its record', { timeout: 120000 }, async t => {
  const f = await fixture(t);
  const worker = spawn(process.execPath, [fileURLToPath(new URL('./runtime-owner-worker.mjs', import.meta.url)), f.directory],
    { env: { ...process.env, BUN_INSTALL_AUTO: 'disable' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 });
  const done = new Promise(resolve => worker.once('close', resolve));
  t.after(async () => { if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL'); await done; });
  const [output] = await Promise.race([once(worker.stdout, 'data'), done.then(() => { throw new Error('EARLY_OWNER_EXIT'); })]);
  assert.equal(output.toString(), 'ready\n');
  const record = join(f.directory, 'runtime.owner', 'owner.json'), before = readFileSync(record);
  const runtime = f.open();
  await assert.rejects(runtime.start(f.id, 2), /RUNTIME_OWNER_UNAVAILABLE/);
  worker.kill('SIGKILL'); await done;
  assert.equal((await runtime.start(f.id, 2)).state, 'running');
  assert.notDeepEqual(readFileSync(record), before); assert.equal(f.children.length, 1);
  const history = readdirSync(f.directory).filter(name => name.startsWith('recovered-owner-'));
  assert.equal(history.length, 1);
  assert.deepEqual(readFileSync(join(f.directory, history[0], 'owner.json')), before);
});

test('five exits use independent children and one selected executable', { timeout: 120000 }, async t => {
  const f = await fixture(t), runtime = f.open(), ids = [f.id], node = f.store.view().nodes[0];
  for (let i = 1; i < 5; i++) {
    const id = f.store.createExit(`Synthetic ${i}`, { source: node.source, revision: node.revision, node: node.id }, await freePort());
    f.store.setEnabled(id, 1, true); ids.push(id);
  }
  await Promise.all(ids.map(id => runtime.start(id, 2)));
  assert.equal(f.children.length, 5); assert.equal(new Set(f.children.map(child => child.pid)).size, 5);
  assert.equal(new Set(f.configs.map(config => config.authentication[0])).size, 5);
  assert.equal(new Set(f.configs.map(config => config['mixed-port'])).size, 5);
  assert.ok(runtime.status().every(status => status.state === 'running'));
  await runtime.stop(ids[0], 2);
  assert.equal(runtime.status().filter(status => status.state === 'running').length, 4);
});

test('stop escalates only its own unresponsive child and close is idempotent', { timeout: 120000 }, async t => {
  const f = await fixture(t, { mode: 'ignore-term' }), runtime = f.open();
  await runtime.start(f.id, 2);
  await runtime.stop(f.id, 2);
  assert.ok(f.children[0].exitCode !== null || f.children[0].signalCode !== null);
  const first = runtime.close(); assert.equal(runtime.close(), first); await first;
  assert.equal(await occupied(f.port), false);
});

test('closing during startup cancels publication and cleans its temporary state', { timeout: 120000 }, async t => {
  const f = await fixture(t, { mode: 'silent' }), runtime = f.open();
  const start = runtime.start(f.id, 2);
  const outcome = assert.rejects(start, /RUNTIME_STOPPED/);
  await until(() => f.children.length === 1);
  await runtime.close(); await outcome;
  assert.deepEqual(readdirSync(f.directory), ['runtime.lock.sqlite']); assert.equal(await occupied(f.port), false);
});

test('host exit interrupts owned children and keeps its lease and private material for review', { timeout: 120000 }, async t => {
  const f = await fixture(t), runtime = f.open(), host = new EventEmitter();
  const session = hostRuntime({ host })(runtime);
  await session.start(f.id, 2);
  const record = join(f.directory, 'runtime.owner', 'owner.json'), before = readFileSync(record);
  host.emit('exit', 0);
  await until(() => f.children.every(child => child.exitCode !== null || child.signalCode !== null));
  assert.equal(runtime.status()[0].last_error, 'RUNTIME_INTERRUPTED');
  assert.deepEqual(readFileSync(record), before);
  assert.equal(readdirSync(f.directory).filter(x => x.startsWith('core-runtime-')).length, 1);
  await assert.rejects(session.close(), /RUNTIME_INTERRUPTED/);
  await assert.rejects(session.start(f.id, 2), /RUNTIME_CLOSED/);
  const replacement = f.open();
  assert.equal((await replacement.start(f.id, 2)).state, 'running');
  assert.equal(f.children.length, 2);
});

test('an interruption during graceful close never releases the lease after the child exits', { timeout: 120000 }, async t => {
  const f = await fixture(t, { mode: 'ignore-term' }), runtime = f.open();
  await runtime.start(f.id, 2);
  const closing = runtime.close(), outcome = assert.rejects(closing, /RUNTIME_INTERRUPTED/);
  await Promise.resolve(); runtime.interrupt(); await outcome;
  assert.equal(existsSync(join(f.directory, 'runtime.owner', 'owner.json')), true);
  assert.equal(runtime.status()[0].last_error, 'RUNTIME_INTERRUPTED');
});

test('interrupting an in-flight configuration check cancels it and cannot launch a late core', { timeout: 120000 }, async t => {
  let ready, aborted = false;
  const checking = new Promise(resolve => ready = resolve);
  const f = await fixture(t, { check: async (_plan, { signal }) => {
    ready();
    await new Promise(resolve => signal.addEventListener('abort', () => { aborted = true; resolve(); }, { once: true }));
  } }), runtime = f.open();
  const start = runtime.start(f.id, 2), outcome = assert.rejects(start, /RUNTIME_INTERRUPTED/);
  await checking; runtime.interrupt(); await outcome;
  assert.equal(aborted, true); assert.equal(f.children.length, 0);
  assert.equal(existsSync(join(f.directory, 'runtime.owner', 'owner.json')), true);
});

test('an immediate interruption cannot leave a late stable listener behind', { timeout: 120000 }, async t => {
  const f = await fixture(t), runtime = f.open();
  const start = runtime.start(f.id, 2), outcome = assert.rejects(start, /RUNTIME_INTERRUPTED/);
  runtime.interrupt(); await outcome;
  assert.equal(await occupied(f.port), false); assert.equal(f.children.length, 0);
  assert.equal(existsSync(join(f.directory, 'runtime.owner', 'owner.json')), true);
});

test('interrupt never signals an unrelated process in the same host', { timeout: 120000 }, async t => {
  const f = await fixture(t), runtime = f.open();
  const unrelated = spawn(process.execPath, ['-e', 'process.stdout.write("ready\\n");setInterval(()=>{},1000)'],
    { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, BUN_INSTALL_AUTO: 'disable' } });
  const done = once(unrelated, 'close');
  t.after(async () => { unrelated.kill('SIGKILL'); await done; });
  await once(unrelated.stdout, 'data'); await runtime.start(f.id, 2);
  runtime.interrupt();
  await until(() => f.children.every(child => child.exitCode !== null || child.signalCode !== null));
  assert.equal(unrelated.exitCode, null); assert.equal(unrelated.signalCode, null);
  assert.equal(unrelated.killed, false);
});
