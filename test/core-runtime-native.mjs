// Explicit bounded native lifecycle test. Uses an existing imported core and
// synthetic profiles. No SOCKS CONNECT or external destination is requested.
import assert from 'node:assert/strict';
import { createConnection, createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { coreBackend, openProfile } from '../plugin/index.mjs';
import { temporaryPrivateDirectory, createPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { coreRuntime } from '../plugin/src/core-runtime.mjs';
const [registryDirectory] = process.argv.slice(2);
if (!registryDirectory) throw new Error('EXPECTED_IMPORTED_CORE_REGISTRY');
const { openCoreRegistry, attachHostRuntime } = await coreBackend();
const diagnostic = [], startedAt = Date.now();
const openExitRuntime = coreRuntime({ launch(binary, args, options) {
  const child = spawn(binary, args, options);
  diagnostic.push({ event: 'launch', elapsed: Date.now() - startedAt });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => {
    if (diagnostic.length < 40) diagnostic.push({ event: 'output', elapsed: Date.now() - startedAt,
      text: data.toString('utf8').slice(0, 1500).replace(/[A-Za-z0-9_-]{43}/g, '[synthetic-secret]') });
  });
  child.once('error', error => diagnostic.push({ event: 'error', code: error.code }));
  child.once('close', (code, signal) => diagnostic.push({ event: 'close', code, signal, elapsed: Date.now() - startedAt }));
  return child;
} });
const exitListeners = process.listenerCount('exit');
const root = temporaryPrivateDirectory(tmpdir(), 'runtime-native-'), directory = join(root, 'runtime');
createPrivateDirectory(directory);
let registry, store, runtime;
async function reserve(port = 0) {
  const server = createServer();
  await new Promise((yes, no) => { server.once('error', no); server.listen(port, '127.0.0.1', yes); });
  return server;
}
const progress = stage => process.stdout.write(`native runtime stage: ${stage}\n`);
try {
  registry = openCoreRegistry(resolve(registryDirectory));
  registry.resolveActive();
  store = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(23));
  const source = store.addSource('Synthetic', 'https://example.invalid/list');
  store.publishSubscription(store.beginRefresh(source), 'socks5://192.0.2.1:1080#Synthetic');
  const node = store.view().nodes[0], reservation = await reserve(), port = reservation.address().port;
  await new Promise(yes => reservation.close(yes));
  const id = store.createExit('Synthetic runtime', { source, revision: node.revision, node: node.id }, port);
  store.setEnabled(id, 1, true);
  runtime = attachHostRuntime(openExitRuntime({ directory, store, registry }));
  assert.equal(process.listenerCount('exit'), exitListeners + 1);
  assert.deepEqual(runtime.status(), []); assert.deepEqual(readdirSync(directory), []);
  let generation = 2;
  for (let i = 0; i < 2; i++) {
    progress(`start ${i + 1}`);
    const running = await runtime.start(id, generation); assert.equal(running.state, 'running');
    assert.equal(running.ingress, 'forwarding');
    const socket = createConnection({ host: '127.0.0.1', port }); socket.on('error', () => {});
    const response = new Promise((resolve, reject) => {
      let data = '';
      socket.setTimeout(2000, () => { socket.destroy(); reject(new Error('RUNTIME_INGRESS_TIMEOUT')); });
      socket.on('data', chunk => {
        data += chunk.toString();
        if (data.includes('\r\n\r\n')) { socket.destroy(); resolve(data.split('\r\n', 1)[0]); }
      });
    });
    await new Promise((yes, no) => { socket.once('connect', yes); socket.once('error', no); });
    socket.write('CONNECT never.invalid:443 HTTP/1.1\r\nHost: never.invalid:443\r\n\r\n');
    assert.equal(await response, 'HTTP/1.1 407 Proxy Authentication Required');
    if (i === 0) {
      progress('live snapshot switch');
      store.publishSubscription(store.beginRefresh(source), 'socks5://192.0.2.2:1080#Synthetic-next');
      const next = store.view().nodes[0];
      const switched = await runtime.switchSnapshot(id, generation,
        { source: next.source, revision: next.revision, node: next.id });
      generation = switched.generation;
      assert.equal(switched.state, 'running');
      assert.equal(store.view().exits[0].node, next.id);
      progress('live snapshot switch completed');
    }
    assert.equal((await runtime.stop(id, generation)).state, 'stopped');
    assert.equal(readdirSync(directory).filter(name => name.startsWith('core-runtime-')).length, 0);
    await assert.rejects(reserve(port), error => error.code === 'EADDRINUSE');
  }
  await runtime.close(); assert.deepEqual(readdirSync(directory), ['runtime.lock.sqlite']);
  assert.equal(process.listenerCount('exit'), exitListeners);
  const available = await reserve(port); await new Promise(yes => available.close(yes));
  process.stdout.write(`native ${process.platform}/${process.arch} runtime: authenticated starts, one live snapshot switch, unauthenticated ingress refusal, stop and close passed; host attachment released\n`);
} catch (error) {
  console.error('Synthetic native core diagnostics', JSON.stringify(diagnostic));
  throw error;
} finally {
  await runtime?.close(); registry?.close(); store?.close(); rmSync(root, { recursive: true, force: true });
}
