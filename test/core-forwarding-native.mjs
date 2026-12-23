// Explicit real-core transfer acceptance. Every proxy and origin is owned by
// this test on IPv4 loopback. No external destination or model is requested.
import assert from 'node:assert/strict';
import { createServer, createConnection } from 'node:net';
import { createServer as createHTTPServer } from 'node:http';
import { once } from 'node:events';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openProfile, coreBackend } from '../plugin/index.mjs';
import { temporaryPrivateDirectory, createPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { nodeTester, nodeBatchTester } from '../plugin/src/node-test.mjs';

const [registryDirectory] = process.argv.slice(2);
assert(registryDirectory && process.argv.length === 3);
const root = temporaryPrivateDirectory(tmpdir(), 'mps-native-transfer-');
const sockets = new Set(), servers = [], errors = [];
const track = socket => {
  sockets.add(socket);
  socket.on('error', () => {});
  socket.once('close', () => sockets.delete(socket));
  return socket;
};
class Reader {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.data = chunk => { this.buffer = Buffer.concat([this.buffer, chunk]); this.wake?.(); };
    this.error = () => { this.failed = true; this.wake?.(); };
    socket.on('data', this.data);
    socket.on('error', this.error);
    socket.on('end', this.error);
  }
  async available(size) {
    while (this.buffer.length < size) {
      assert(!this.failed, 'test socket ended before the expected bytes');
      await new Promise((resolveWait, reject) => {
        const timer = setTimeout(() => {
          this.wake = null;
          reject(new Error('NATIVE_TRANSFER_READ_TIMEOUT'));
        }, 5000);
        this.wake = () => { clearTimeout(timer); this.wake = null; resolveWait(); };
      });
    }
  }
  async exact(size) {
    await this.available(size);
    const result = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return result;
  }
  async header() {
    while (true) {
      const index = this.buffer.indexOf('\r\n\r\n');
      if (index >= 0) return this.exact(index + 4);
      assert(this.buffer.length <= 16384, 'test header limit');
      await this.available(this.buffer.length + 1);
    }
  }
  detach() {
    this.socket.pause();
    this.socket.removeListener('data', this.data);
    this.socket.removeListener('error', this.error);
    this.socket.removeListener('end', this.error);
    if (this.buffer.length) this.socket.unshift(this.buffer);
  }
}
async function listen(server) {
  servers.push(server);
  server.on('connection', track);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
async function close(server) {
  if (server.listening) await new Promise(resolveClose => server.close(resolveClose));
}
async function connect(port) {
  const socket = track(createConnection({ host: '127.0.0.1', port }));
  await once(socket, 'connect');
  return socket;
}
let registry, store, runtime, delivered = 0, headRequests = 0;
const hits = { http: 0, socks5: 0 };
const username = 'synthetic-node-user';
const password = 'synthetic-node-password';
let originPort;
async function proxyRequest(client, protocol) {
  let target;
  try {
    const reader = new Reader(client);
    if (protocol === 'http') {
      const header = (await reader.header()).toString();
      assert.match(header, new RegExp(`^CONNECT 127\\.0\\.0\\.1:${originPort} HTTP/1\\.[01]\\r\\n`));
      const auth = Buffer.from(`${username}:${password}`).toString('base64');
      assert(header.toLowerCase().includes(`proxy-authorization: basic ${auth}`.toLowerCase()));
    } else {
      const greeting = await reader.exact(2);
      assert.equal(greeting[0], 5);
      assert((await reader.exact(greeting[1])).includes(2));
      client.write(Buffer.from([5, 2]));
      const auth = await reader.exact(2);
      assert.equal(auth[0], 1);
      assert.equal((await reader.exact(auth[1])).toString(), username);
      const length = (await reader.exact(1))[0];
      assert.equal((await reader.exact(length)).toString(), password);
      client.write(Buffer.from([1, 0]));
      assert.deepEqual(await reader.exact(4), Buffer.from([5, 1, 0, 1]));
      assert.deepEqual(await reader.exact(4), Buffer.from([127, 0, 0, 1]));
      assert.equal((await reader.exact(2)).readUInt16BE(), originPort);
    }
    hits[protocol]++;
    target = await connect(originPort);
    client.write(protocol === 'http' ? 'HTTP/1.1 200 Connection Established\r\n\r\n'
      : Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
    reader.detach();
    client.pipe(target);
    target.pipe(client);
  } catch (error) {
    errors.push(error.message);
    client.destroy();
    target?.destroy();
  }
}
async function transfer(exit, ingress, marker) {
  const client = await connect(exit.port), reader = new Reader(client);
  try {
    if (ingress === 'http-get') {
      // Absolute-form requests use the HTTP proxy without CONNECT.
    } else if (ingress === 'http') {
      const auth = Buffer.from(`magpie:${exit.auth}`).toString('base64');
      client.write(`CONNECT 127.0.0.1:${originPort} HTTP/1.1\r\nHost: 127.0.0.1:${originPort}\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`);
      const response = (await reader.header()).toString();
      if (!response.startsWith('HTTP/1.1 200')) return { failed: true, response: response.split('\r\n')[0] };
    } else {
      client.write(Buffer.from([5, 1, 2]));
      assert.deepEqual(await reader.exact(2), Buffer.from([5, 2]));
      const user = Buffer.from('magpie'), pass = Buffer.from(exit.auth);
      client.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]));
      assert.deepEqual(await reader.exact(2), Buffer.from([1, 0]));
      client.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, originPort >> 8, originPort & 255]));
      assert.equal((await reader.exact(10))[1], 0);
    }
    const destination = ingress === 'http-get' ? `http://127.0.0.1:${originPort}/${marker}` : `/${marker}`;
    const authorization = ingress === 'http-get'
      ? `Proxy-Authorization: Basic ${Buffer.from(`magpie:${exit.auth}`).toString('base64')}\r\n` : '';
    client.write(`GET ${destination} HTTP/1.1\r\nHost: 127.0.0.1:${originPort}\r\n${authorization}Connection: close\r\n\r\n`);
    const header = (await reader.header()).toString();
    assert.match(header, /^HTTP\/1\.1 200/);
    const length = Number(/content-length: (\d+)/i.exec(header)?.[1]);
    assert(Number.isInteger(length) && length > 0 && length < 1000);
    assert.equal((await reader.exact(length)).toString(), `origin:/${marker}`);
    return { failed: false };
  } catch (error) {
    // A failed upstream may close an already accepted CONNECT tunnel without
    // an HTTP response. The caller separately requires success or failure.
    return { failed: true, reason: error.message };
  } finally { client.destroy(); }
}
try {
  const { openCoreRegistry, openExitRuntime } = await coreBackend();
  registry = openCoreRegistry(resolve(registryDirectory));
  registry.resolveActive();
  store = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(67));
  originPort = await listen(createHTTPServer((request, response) => {
    assert.equal(request.headers['proxy-authorization'], undefined);
    assert.equal(request.headers.authorization, undefined);
    delivered++;
    if (request.method === 'HEAD') headRequests++;
    const body = `origin:${request.url}`;
    response.writeHead(200, { 'Content-Length': Buffer.byteLength(body) });
    response.end(body);
  }));
  const httpProxy = createServer(client => { void proxyRequest(client, 'http'); });
  const socksProxy = createServer(client => { void proxyRequest(client, 'socks5'); });
  const nodePorts = { http: await listen(httpProxy), socks5: await listen(socksProxy) };
  const source = store.addSource('Synthetic transfer nodes', 'https://example.invalid/native-transfer');
  store.publishSubscription(store.beginRefresh(source), JSON.stringify({ proxies:
    ['http', 'socks5'].map(type => ({ name: type, type, server: '127.0.0.1',
      port: nodePorts[type], username, password })),
  }));
  const exits = {};
  for (const node of store.view().nodes) {
    const reservation = createServer(), port = await listen(reservation);
    await close(reservation);
    const id = store.createExit(node.name, { source, revision: node.revision, node: node.id }, port);
    store.setEnabled(id, 1, true);
    exits[node.name] = { id, port, auth: store.material(id, 2).auth, generation: 2 };
  }
  const directory = join(root, 'runtime');
  createPrivateDirectory(directory);
  runtime = openExitRuntime({ directory, store, registry });
  for (const exit of Object.values(exits)) assert.equal((await runtime.start(exit.id, exit.generation)).state, 'running');
  for (const protocol of ['http', 'socks5']) {
    for (const ingress of ['http', 'socks5', 'http-get']) {
      console.log(`native transfer ${protocol} node / ${ingress} ingress`);
      assert.equal((await transfer(exits[protocol], ingress, `${protocol}-${ingress}`)).failed, false);
    }
  }
  assert.deepEqual(hits, { http: 3, socks5: 3 });
  assert.equal(delivered, 6);
  console.log('PASS real official core forwards both ingress protocols through authenticated HTTP and SOCKS5 nodes');
  const before = store.view(), statuses = runtime.status();
  const isolatedTest = nodeTester({probe:async({port,auth})=>{
    const result = await transfer({port,auth},'http','isolated-node-test');
    assert.equal(result.failed,false,result.reason ?? result.response);
    return 41;
  }});
  for(const node of store.view().nodes){
    assert.equal(await isolatedTest({directory,store,registry,selected:{source,revision:node.revision,node:node.id}}),41);
    assert.deepEqual(store.view(),before);assert.deepEqual(runtime.status(),statuses);
  }
  console.log('PASS isolated node tests transfer through real official cores and preserve both active exits and saved configuration');
  const delaySource=store.addSource('Synthetic latency','https://example.invalid/latency');
  store.publishSubscription(store.beginRefresh(delaySource),JSON.stringify({
    proxies:['http','socks5'].map(type=>({name:type,type,server:'127.0.0.1',port:nodePorts[type],username,password})),
    'proxy-groups':[{name:'Latency',type:'select',proxies:['http','socks5'],url:`http://127.0.0.1:${originPort}/delay`}],
  }));
  const latencyBefore=store.view(),testLatency=nodeTester();
  for(const node of store.view().nodes.filter(node=>node.source===delaySource)){
    const count=headRequests;
    const delay=await testLatency({directory,store,registry,selected:{source:delaySource,revision:node.revision,node:node.id},group:0});
    assert(Number.isInteger(delay)&&delay>0&&delay<=65535);
    assert.equal(headRequests-count,2,'unified delay must send two real HEAD requests through the selected proxy');
    assert.deepEqual(store.view(),latencyBefore);assert.deepEqual(runtime.status(),statuses);
  }
  assert.equal(headRequests,4);
  console.log('PASS real Mihomo unified delay uses private authenticated controllers and two HEAD requests per node without changing active exits');
  let batchStarts=0,batchStops=0;
  const batchLatency=nodeBatchTester({runtimeFor:options=>{
    const owned=openExitRuntime(options);
    return {...owned,start(...args){batchStarts++;return owned.start(...args);},
      async close(){batchStops++;return owned.close();}};
  }});
  const batchSelected=store.view().nodes.filter(row=>row.source===delaySource)
    .map(row=>({source:delaySource,revision:row.revision,node:row.id}));
  const batchResults=[],beforeBatchHEAD=headRequests;
  const measured=await batchLatency({directory,store,registry,selected:batchSelected,group:0,onResult:row=>batchResults.push(row)});
  assert.equal(measured.cancelled,false);assert.equal(measured.results.length,2);assert.equal(batchResults.length,2);
  assert(measured.results.every(row=>row.error===null&&Number.isInteger(row.latencyMs)&&row.latencyMs>0));
  assert.equal(headRequests-beforeBatchHEAD,4);assert.equal(batchStarts,1);assert.equal(batchStops,1);
  assert.deepEqual(store.view(),latencyBefore);assert.deepEqual(runtime.status(),statuses);
  console.log('PASS one real isolated Mihomo core tests two named nodes concurrently with four HEAD requests and leaves account runtimes unchanged');
  await close(httpProxy);
  const beforeFailedBatch=headRequests;
  const partial=await batchLatency({directory,store,registry,selected:batchSelected,group:0});
  assert.equal(partial.results.filter(row=>row.error!==null).length,1);
  assert.equal(partial.results.filter(row=>row.error===null).length,1);
  assert.equal(headRequests-beforeFailedBatch,2,'failed node must not reach the target directly');
  assert.equal(batchStarts,2);assert.equal(batchStops,2);
  assert.deepEqual(store.view(),latencyBefore);assert.deepEqual(runtime.status(),statuses);
  console.log('PASS one failed node stays failed while its peer succeeds in the same shared core without a direct fallback');
  assert.equal((await transfer(exits.http, 'http', 'must-not-bypass')).failed, true);
  assert.equal(delivered, 18, 'unavailable node must never become a direct origin request');
  assert.equal((await transfer(exits.socks5, 'http', 'independent-exit')).failed, false);
  console.log('PASS unavailable HTTP node fails closed while the separate SOCKS5 exit keeps transferring');
  const next = store.view().nodes.find(row => row.name === 'socks5');
  const switched = await runtime.switchSnapshot(exits.http.id, exits.http.generation,
    { source, revision: next.revision, node: next.id });
  exits.http.generation = switched.generation;
  assert.equal(store.material(exits.http.id, switched.generation).auth, exits.http.auth);
  assert.equal((await transfer(exits.http, 'socks5', 'switched-stable-exit')).failed, false);
  assert.deepEqual(errors, []);
  await runtime.close();
  for (const exit of Object.values(exits)) {
    const reservation = createServer();
    await new Promise((resolveListen, reject) => {
      reservation.once('error', reject);
      reservation.listen(exit.port, '127.0.0.1', resolveListen);
    });
    await close(reservation);
  }
  console.log('PASS real-core live snapshot switch retains the public port and credentials, then owned ports release');
  assert.equal(delivered, 20);
  assert.deepEqual(hits, { http: 6, socks5: 9 });
} catch (error) {
  console.error(JSON.stringify({ hits, delivered, fixtureErrors: errors, runtime: runtime?.status() }));
  throw error;
} finally {
  await runtime?.close();
  registry?.close();
  store?.close();
  for (const socket of sockets) socket.destroy();
  for (const server of servers) await close(server);
  rmSync(root, { recursive: true, force: true });
}
