import test from 'node:test';
import assert from 'node:assert/strict';
import { createConnection, createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { once } from 'node:events';
import { Duplex } from 'node:stream';
import { handleProxyConnection } from '../plugin/src/proxy-ingress.mjs';

const USER = Buffer.from('magpie');
const externalAuth = Buffer.from('synthetic-exit-auth');
const internalAuth = Buffer.from('synthetic-internal-auth');

async function listen(server) {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return server.address().port;
}
async function close(server) {
  if (!server?.listening) return;
  await new Promise(resolve => server.close(resolve));
}
async function exact(socket, size, timeout = 3000) {
  const buffered = socket.__buffer ?? Buffer.alloc(0);
  if (buffered.length >= size) {
    const out = buffered.subarray(0, size);
    socket.__buffer = buffered.subarray(size);
    return out;
  }
  const chunks = [...(buffered.length ? [buffered] : [])];
  socket.__buffer = Buffer.alloc(0);
  let total = buffered.length;
  while (total < size) {
    const [chunk] = await Promise.race([
      once(socket, 'data'),
      new Promise((_, reject) => setTimeout(() => reject(new Error('TEST_READ_TIMEOUT')), timeout)),
    ]);
    chunks.push(chunk); total += chunk.length;
  }
  const all = Buffer.concat(chunks, total);
  socket.__buffer = all.subarray(size);
  return all.subarray(0, size);
}
function readRequest(socket) {
  return new Promise((resolve, reject) => {
    let data = socket.__buffer ?? Buffer.alloc(0);
    socket.__buffer = Buffer.alloc(0);
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('TEST_REQUEST_TIMEOUT')); }, 3000);
    const consume = chunk => {
      data = Buffer.concat([data, chunk]);
      const index = data.indexOf('\r\n\r\n');
      if (index >= 0) {
        clearTimeout(timer); socket.pause(); socket.removeListener('data', consume);
        resolve({ head: data.subarray(0, index + 4), rest: data.subarray(index + 4) });
      }
    };
    const index = data.indexOf('\r\n\r\n');
    if (index >= 0) {
      clearTimeout(timer);
      return resolve({ head: data.subarray(0, index + 4), rest: data.subarray(index + 4) });
    }
    socket.on('data', consume);
  });
}
function ingress() {
  const active = new Set(), upstreams = new Set(), forwards = [], failures = [];
  const proxy = createServer(socket => {
    socket.on('error', () => {});
    handleProxyConnection(socket, { internalPort, internalAuth, externalAuth, connections: active,
      onFailure: error => failures.push(error) });
  });
  let internalPort;
  const internal = createServer(async client => {
    client.on('error', () => {});
    const first = await exact(client, 1);
    if (first[0] !== 5) {
      const request = await readRequest(client);
      const head = Buffer.concat([first, request.head]);
      forwards.push({ http: head });
      if (!head.toString().includes(`Proxy-Authorization: Basic ${Buffer.concat([USER, Buffer.from(':'), internalAuth]).toString('base64')}`))
        return client.destroy();
      client.end('HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nforward');
      return;
    }
    const greeting = Buffer.concat([first, await exact(client, 2)]);
    assert.deepEqual(greeting, Buffer.from([5, 1, 2]));
    client.write(Buffer.from([5, 2]));
    const userHeader = await exact(client, 2), user = await exact(client, userHeader[1]);
    const passSize = (await exact(client, 1))[0], password = await exact(client, passSize);
    if (!user.equals(USER) || !password.equals(internalAuth)) return client.destroy();
    client.write(Buffer.from([1, 0]));
    const req = await exact(client, 4);
    let addr = req[3] === 1 ? await exact(client, 4)
      : req[3] === 4 ? await exact(client, 16) : Buffer.alloc(0);
    if (req[3] === 3) { const size = await exact(client, 1); addr = Buffer.concat([size, await exact(client, size[0])]); }
    const port = await exact(client, 2);
    forwards.push({ req, addr, port });
    const target = createConnection({ host: '127.0.0.1', port: port.readUInt16BE() });
    upstreams.add(target); target.on('close', () => upstreams.delete(target));
    target.on('error', () => client.destroy());
    await once(target, 'connect');
    client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
    client.pipe(target); target.pipe(client);
  });
  return {
    proxy, internal, forwards, upstreams, failures,
    async start() { internalPort = await listen(internal); const port = await listen(proxy); return { port, internalPort }; },
    async stop() { for (const socket of active) socket.destroy(); for (const socket of upstreams) socket.destroy(); await close(proxy); await close(internal); },
  };
}
let active, internalPort;

async function socksConnect(port, targetPort, pass = externalAuth) {
  const socket = createConnection({ host: '127.0.0.1', port }); socket.on('error', () => {});
  await once(socket, 'connect');
  socket.write(Buffer.from([5, 1, 2]));
  assert.deepEqual(await exact(socket, 2), Buffer.from([5, 2]));
  socket.write(Buffer.concat([Buffer.from([1, USER.length]), USER, Buffer.from([pass.length]), pass]));
  const authReply = await exact(socket, 2);
  if (authReply[1] !== 0) { socket.destroy(); return { socket, authReply }; }
  socket.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, targetPort >> 8, targetPort & 255]));
  const reply = await exact(socket, 10);
  return { socket, authReply, reply };
}

test('SOCKS5 ingress authenticates, forwards CONNECT, and returns the origin response', async t => {
  const origin = createHttpServer((req, res) => res.end('synthetic response'));
  const targetPort = await listen(origin), f = ingress(), ports = await f.start();
  t.after(async () => { await f.stop(); await close(origin); });
  const { socket, reply } = await socksConnect(ports.port, targetPort);
  assert.equal(reply[1], 0);
  socket.write('GET /through-socks HTTP/1.1\r\nHost: local\r\nConnection: close\r\n\r\n');
  const response = await readRequest(socket);
  assert.match(response.head.toString(), /^HTTP\/1\.1 200/);
  assert.equal(response.rest.toString(), 'synthetic response');
  assert.equal(f.forwards.length, 1);
});

test('SOCKS5 rejects wrong credentials before opening an internal connection', async t => {
  const f = ingress(), ports = await f.start();
  t.after(() => f.stop());
  const result = await socksConnect(ports.port, 9, Buffer.from('wrong'));
  assert.deepEqual(result.authReply, Buffer.from([1, 1]));
  assert.equal(f.forwards.length, 0);
});

test('HTTP Basic credentials are replaced before forwarding to the internal proxy', async t => {
  const origin = createHttpServer((req, res) => res.end('http proxy response'));
  const targetPort = await listen(origin), f = ingress(), ports = await f.start();
  t.after(async () => { await f.stop(); await close(origin); });
  const client = createConnection({ host: '127.0.0.1', port: ports.port }); client.on('error', () => {});
  await once(client, 'connect');
  client.write(`GET http://127.0.0.1:${targetPort}/through-http HTTP/1.1\r\nHost: 127.0.0.1:${targetPort}\r\nProxy-Authorization: Basic ${Buffer.concat([USER, Buffer.from(':'), externalAuth]).toString('base64')}\r\nConnection: close\r\n\r\n`);
  const response = await readRequest(client).catch(error => { throw new Error(`${error.message}; ingress=${f.failures.join(',')}`); });
  assert.match(response.head.toString(), /^HTTP\/1\.1 200/);
  assert.equal(response.rest.toString(), 'forward');
  assert.equal(f.forwards.length, 1);
  assert.match(f.forwards[0].http.toString(), /^GET http:\/\//);
});

test('HTTP CONNECT keeps its request method exactly once when forwarding the authenticated header', async t => {
  const f = ingress(), ports = await f.start();
  t.after(() => f.stop());
  const client = createConnection({ host: '127.0.0.1', port: ports.port });
  client.on('error', () => {});
  await once(client, 'connect');
  const auth = Buffer.concat([USER, Buffer.from(':'), externalAuth]).toString('base64');
  client.write(`CONNECT example.invalid:443 HTTP/1.1\r\nHost: example.invalid:443\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`);
  await readRequest(client);
  assert.equal(f.forwards.length, 1);
  assert.match(f.forwards[0].http.toString(), /^CONNECT example\.invalid:443 HTTP\/1\.1\r\n/);
  client.destroy();
});

test('HTTP without credentials is refused locally and secrets never reach the internal proxy', async t => {
  const f = ingress(), ports = await f.start();
  t.after(() => f.stop());
  const client = createConnection({ host: '127.0.0.1', port: ports.port }); client.on('error', () => {});
  await once(client, 'connect');
  client.write('CONNECT example.invalid:443 HTTP/1.1\r\nHost: example.invalid:443\r\n\r\n');
  const response = await readRequest(client).catch(error => { throw new Error(`${error.message}; ingress=${f.failures.join(',')}`); });
  assert.match(response.head.toString(), /^HTTP\/1\.1 407/);
  assert.equal(f.forwards.length, 0);
});


for (const protocol of ['http', 'socks5']) test(`${protocol} drains a slow downstream writer after normal upstream closure`, { timeout: 10000 }, async t => {
  const f = ingress(), ports = await f.start(), chunks = [];
  const origin = createHttpServer((_req, res) => res.end('complete-response-body'));
  const targetPort = await listen(origin);
  let phase = 0;
  const client = new Duplex({
    read() {
      if (phase) return;
      phase = 1;
      this.push(protocol === 'http'
        ? `GET http://example.invalid/ HTTP/1.1\r\nHost: example.invalid\r\nProxy-Authorization: Basic ${Buffer.from(`magpie:${externalAuth}`).toString('base64')}\r\n\r\n`
        : Buffer.from([5, 1, 2]));
    },
    write(chunk, _encoding, done) {
      setTimeout(() => {
        if (!client.destroyed) chunks.push(Buffer.from(chunk));
        done();
        if (protocol !== 'socks5' || client.destroyed) return;
        if (phase === 1) {
          phase = 2;
          client.push(Buffer.concat([Buffer.from([1, USER.length]), USER, Buffer.from([externalAuth.length]), externalAuth]));
        } else if (phase === 2) {
          phase = 3;
          client.push(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, targetPort >> 8, targetPort & 255]));
        } else if (phase === 3) {
          phase = 4;
          client.push('GET /slow HTTP/1.1\r\nHost: local\r\nConnection: close\r\n\r\n');
        }
      }, 30);
    },
  });
  client.setTimeout = () => client;
  client.on('error', () => {});
  t.after(async () => { client.destroy(); await f.stop(); await close(origin); });
  const result = await new Promise(resolve => {
    client.once('finish', () => resolve('finish'));
    client.once('close', () => resolve('close'));
    handleProxyConnection(client, { internalPort: ports.internalPort, externalAuth, internalAuth, connections: new Set() });
  });
  assert.equal(result, 'finish', 'normal upstream close must drain pending downstream writes');
  const response = Buffer.concat(chunks).subarray(protocol === 'socks5' ? 14 : 0).toString();
  assert.match(response, /^HTTP\/1\.1 200/);
  assert(response.endsWith(protocol === 'http' ? 'forward' : 'complete-response-body'));
});
