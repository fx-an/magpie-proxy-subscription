// Explicit macOS golden path. Stock Magpie routes a synthetic completion
// through a product-managed exit and verified official Mihomo to a local mock
// vendor. It performs no inference, public network or real-account operation.
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer as createTCPServer, createConnection } from 'node:net';
import { once } from 'node:events';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, openSync, closeSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openProfile, coreBackend } from '../plugin/index.mjs';
import { createMagpieAdmin } from '../plugin/src/magpie-admin.mjs';
import { createBindingOperations } from '../plugin/src/binding-operations.mjs';
import { temporaryPrivateDirectory, createPrivateDirectory } from '../plugin/src/filesystem.mjs';

assert.equal(process.platform, 'darwin');
assert.equal(typeof Bun, 'object', 'the pinned Bun runtime is required');
assert.equal(Bun.version, '1.4.2');
const [binary] = process.argv.slice(2);
assert(binary?.startsWith('/') && process.argv.length === 3);
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const root = temporaryPrivateDirectory(tmpdir(), 'mps-gateway-transfer-');
const home = join(root, 'home'), configBase = join(root, 'config'), config = join(configBase, 'magpie');
for (const path of [home, configBase, config]) mkdirSync(path, { mode: 0o700 });
const provider = 'synthetic-gateway', vendorKey = 'synthetic-local-vendor-key';
const adminKey = randomBytes(32).toString('base64url');
const sockets = new Set(), fixtureErrors = [];
let originCalls = 0, proxiedCalls = 0, child, log, keyId, store, registry, runtime, operations;
const track = socket => {
  sockets.add(socket); socket.on('error', () => {});
  socket.once('close', () => sockets.delete(socket));
  return socket;
};
const listen = async server => {
  server.on('connection', track);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
const close = server => server?.listening ? new Promise(resolveClose => server.close(resolveClose)) : Promise.resolve();
const pause = ms => new Promise(resolvePause => setTimeout(resolvePause, ms));
const save = (path, value) => writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
const origin = http.createServer(async (request, response) => {
  try {
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('Connection', 'close');
    if (request.url === '/v1/models' && request.method === 'GET') {
      response.end(JSON.stringify({ object: 'list', data: [
        { id: 'synthetic-model', object: 'model', owned_by: 'local-fixture' },
      ] }));
      return;
    }
    if (request.url !== '/v1/chat/completions' || request.method !== 'POST') {
      response.writeHead(404); response.end('{}'); return;
    }
    assert.equal(request.headers.authorization, `Bearer ${vendorKey}`);
    assert.equal(request.headers['proxy-authorization'], undefined);
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(body.model, 'synthetic-model');
    assert(body.messages.some(row => row.content?.startsWith('synthetic request')));
    originCalls++;
    response.end(JSON.stringify({ id: 'synthetic-completion', object: 'chat.completion',
      model: 'synthetic-model', choices: [{ index: 0, message: {
        role: 'assistant', content: 'synthetic completion from local fixture',
      }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  } catch (error) {
    fixtureErrors.push(error.message);
    response.writeHead(500); response.end('{}');
  }
});
const originPort = await listen(origin);
const node = http.createServer((_request, response) => { response.writeHead(405); response.end(); });
node.on('connect', async (request, client, head) => {
  let upstream;
  try {
    assert.equal(request.url, `vendor.synthetic:${originPort}`);
    assert.equal(request.headers['proxy-authorization'],
      `Basic ${Buffer.from('node-user:node-password').toString('base64')}`);
    upstream = track(createConnection({ host: '127.0.0.1', port: originPort }));
    await once(upstream, 'connect');
    let inspected = '';
    const inspect = chunk => {
      inspected += chunk.toString('latin1');
      if (inspected.includes('\r\n\r\n')) {
        if (/^POST \/v1\/chat\/completions HTTP\/1\.[01]\r\n/.test(inspected)) proxiedCalls++;
        client.removeListener('data', inspect);
      }
    };
    if (head.length) inspect(head);
    client.on('data', inspect);
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) upstream.write(head);
    client.pipe(upstream); upstream.pipe(client);
    client.once('close', () => upstream.destroy());
    upstream.once('close', () => client.destroy());
  } catch (error) {
    fixtureErrors.push(error.message); client.destroy(); upstream?.destroy();
  }
});
const nodePort = await listen(node);
const reservation = createTCPServer(), gatewayPort = await listen(reservation);
await close(reservation);
save(join(config, 'settings.json'), {
  noAutoUpdate: true, noAutoDownload: true, noAccountDiscovery: true, gatewayMode: 'on',
});
save(join(config, 'providers.json'), { nativeFetchCarried: true, providers: [{
  id: provider, name: 'Synthetic local gateway vendor', key: vendorKey,
  chat: `http://vendor.synthetic:${originPort}/v1`, modelsURL: `http://vendor.synthetic:${originPort}/v1/models`,
  retryInPlaceOff: true,
}] });
const modelCache = join(root, 'cache', 'magpie', 'models');
mkdirSync(modelCache, { recursive: true, mode: 0o700 });
save(join(modelCache, `${provider}.json`), {
  fetched: new Date().toISOString(), base: `http://vendor.synthetic:${originPort}/v1`,
  models: [{ id: 'synthetic-model', name: 'Synthetic model' }], kinded: true,
});
const sandbox = join(root, 'isolation.sb');
writeFileSync(sandbox, `(version 1)
(allow default)
(deny file-read* file-write* (subpath ${JSON.stringify(homedir())}))
(allow file-read-metadata (subpath ${JSON.stringify(homedir())}))
(allow file-read* (literal ${JSON.stringify(binary)}))
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
`, { mode: 0o600 });
const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, TMPDIR: root,
  XDG_CONFIG_HOME: configBase, XDG_CACHE_HOME: join(root, 'cache'),
  XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'),
  CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
  MAGPIE_NO_ACCOUNTS: '1', MAGPIE_NO_KEYCHAIN: '1', MAGPIE_ADDR: `127.0.0.1:${gatewayPort}`,
  HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9',
  ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost,::1', DO_NOT_TRACK: '1' };
const cli = (...args) => execFileSync('/usr/bin/sandbox-exec', ['-f', sandbox, binary, ...args], {
  env, cwd: root, encoding: 'utf8', timeout: 30000,
  ...(args[0] === 'gateway-key' && args[1] === 'add' ? { input: `${adminKey}\n` } : {}),
});
const call = (path, body) => new Promise((resolveCall, reject) => {
  const payload = body && Buffer.from(JSON.stringify(body));
  const request = http.request({ hostname: '127.0.0.1', port: gatewayPort, path,
    method: payload ? 'POST' : 'GET', headers: { Authorization: `Bearer ${adminKey}`,
      ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}) },
  }, response => {
    const chunks = [];
    response.on('data', chunk => chunks.push(chunk));
    response.on('error', reject);
    response.on('end', () => {
      try { resolveCall({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }); }
      catch (error) { reject(error); }
    });
  });
  request.setTimeout(60000, () => request.destroy(new Error('GATEWAY_FIXTURE_TIMEOUT')));
  request.on('error', reject);
  request.end(payload);
});
const proof = { root, checks: [], mode: 'stock-gateway-real-core-local-synthetic-vendor' };
const persistentSettings = () => {
  const settings = JSON.parse(readFileSync(join(config, 'providers.json'), 'utf8'));
  for (const row of settings.providers) delete row.edited;
  return settings;
};
console.log(`Golden gateway experiment ${root}`);
try {
  proof.magpieVersion = cli('--version').trim();
  assert.equal(proof.magpieVersion, 'magpie 0.1.6758');
  cli('gateway-key', 'add', 'synthetic-golden-gateway', '--key', '-');
  keyId = JSON.parse(readFileSync(join(config, 'caller-keys.json'), 'utf8'))
    .find(row => row.name === 'synthetic-golden-gateway').id;
  cli('gateway-key', 'admin', keyId, 'local');
  // Seed the isolated provider's saved model catalogue. The gateway exercise
  // must not depend on a vendor model-list fetch or the machine's proxy env.
  log = openSync(join(root, 'magpie.log'), 'a', 0o600);
  child = spawn('/usr/bin/sandbox-exec', ['-f', sandbox, binary, 'serve'],
    { env, cwd: root, stdio: ['ignore', log, log] });
  let listed;
  for (let i = 0; i < 150; i++) {
    try {
      listed = await call('/v1/magpie/admin/providers');
      if (listed.status === 200) break;
    } catch {}
    await pause(100);
  }
  assert.equal(listed?.status, 200);
  const providerDTO = listed.body.providers.find(row => row.id === provider);
  assert.deepEqual(providerDTO.chosen, []);
  const target = providerDTO.keyList[0].id;
  const { openCoreRegistry, coreRelease, openExitRuntime } = await coreBackend();
  const coreRoot = join(root, 'cores');
  createPrivateDirectory(coreRoot);
  registry = openCoreRegistry(coreRoot);
  const release = coreRelease();
  const imported = registry.importArchive(join(repo, 'runtime/platform-cores',
    `${release.platform}-${release.arch}`, release.archive.name), release);
  registry.activate(imported.id, 0);
  store = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(81));
  const source = store.addSource('Synthetic golden node', 'https://example.invalid/golden');
  store.publishSubscription(store.beginRefresh(source), JSON.stringify({ proxies: [{
    name: 'Golden HTTP node', type: 'http', server: '127.0.0.1', port: nodePort,
    username: 'node-user', password: 'node-password',
  }] }));
  const selected = store.view().nodes[0], reserved = createTCPServer(), exitPort = await listen(reserved);
  await close(reserved);
  const exitId = store.createExit('Golden exit', { source, revision: selected.revision, node: selected.id }, exitPort);
  store.setEnabled(exitId, 1, true);
  const runtimeDirectory = join(root, 'runtime');
  createPrivateDirectory(runtimeDirectory);
  runtime = openExitRuntime({ directory: runtimeDirectory, store, registry });
  assert.equal((await runtime.start(exitId, 2)).state, 'running');
  const admin = createMagpieAdmin({ baseUrl: `http://127.0.0.1:${gatewayPort}`, adminKey });
  operations = createBindingOperations({ store, admin });
  const observed = await operations.observe(target, undefined, provider);
  const before = persistentSettings();
  const draft = await operations.createDraft({ provider, target, exitId,
    exitGeneration: 2, reviewedScope: observed.scope });
  const preview = await operations.previewChange(draft.binding, draft.generation, exitId, 2);
  let binding = await operations.apply(preview.preview, true);
  assert.equal(binding.outcome, 'confirmed');
  const models = await call('/v1/models');
  assert.equal(models.status, 200);
  const model = models.body.data.find(row => row.id.includes('synthetic-model'))?.id;
  assert(model, 'synthetic model must be served by the stock gateway');
  const request = content => ({ model, stream: false, messages: [{ role: 'user', content }] });
  const completed = await call('/v1/chat/completions', request('synthetic request through owned node'));
  assert.equal(completed.status, 200);
  assert.equal(completed.body.choices[0].message.content, 'synthetic completion from local fixture');
  proof.completionStatus = completed.status;
  assert.equal(originCalls, 1);
  assert.equal(proxiedCalls, 1);
  proof.checks.push('stock gateway completion traverses the actual account mapping, stable ingress, official core and authenticated node');
  console.log(`PASS ${proof.checks.at(-1)}`);
  await close(node);
  const failed = await call('/v1/chat/completions', request('synthetic request must fail without node'));
  assert(failed.status >= 400);
  proof.failedNodeStatus = failed.status;
  assert.equal(originCalls, 1, 'gateway must not bypass the assigned unavailable node');
  assert.equal(proxiedCalls, 1);
  proof.checks.push('stock gateway fails without contacting the local vendor after the assigned node closes');
  console.log(`PASS ${proof.checks.at(-1)}`);
  const restoration = await operations.previewRestore(binding.binding, binding.generation);
  binding = await operations.apply(restoration.preview, true);
  assert.equal(binding.outcome, 'confirmed');
  assert.deepEqual(persistentSettings(), before);
  assert.equal((await operations.release(binding.binding, binding.generation, true)).status, 'released');
  assert.deepEqual(fixtureErrors, []);
  proof.checks.push('original proxy restored through the product binding coordinator after a real gateway request and node failure');
  console.log(`PASS ${proof.checks.at(-1)}`);
  proof.originalSettingsRestored = true;
  proof.bindingReleased = true;
} finally {
  await operations?.close();
  await runtime?.close();
  store?.close(); registry?.close();
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGINT');
    if (!await Promise.race([exited.then(() => true), pause(5000).then(() => false)])) {
      child.kill('SIGKILL'); await exited;
    }
  }
  if (log !== undefined) closeSync(log);
  if (keyId) {
    cli('gateway-key', 'remove', keyId);
    assert.equal(JSON.parse(readFileSync(join(config, 'caller-keys.json'), 'utf8'))
      .some(row => row.id === keyId), false);
    proof.managementKeyRevoked = true;
  }
  for (const socket of sockets) socket.destroy();
  await close(node); await close(origin);
  proof.originCalls = originCalls; proof.proxiedCalls = proxiedCalls;
  save(join(root, 'proof.json'), proof);
  console.log(`Evidence ${join(root, 'proof.json')}`);
}
assert.equal(proof.managementKeyRevoked, true);
assert.equal(proof.checks.length, 3);
assert.equal(child.exitCode !== null || child.signalCode !== null, true);
for (const port of [originPort, nodePort, gatewayPort]) {
  const probe = createTCPServer();
  probe.listen(port, '127.0.0.1');
  await once(probe, 'listening');
  await close(probe);
}
proof.fixturePortsReleased = true;
save(join(root, 'proof.json'), proof);
console.log('PASS temporary management key revoked, isolated gateway exited and fixture ports released');
