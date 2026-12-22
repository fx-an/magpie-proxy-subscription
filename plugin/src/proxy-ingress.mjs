import { timingSafeEqual } from 'node:crypto';
import { createConnection } from 'node:net';

const USER = Buffer.from('magpie');
const MAX_HEADER = 16 * 1024;
const MAX_BUFFER = 64 * 1024;
const AUTH_TIMEOUT = 5000;
const UPSTREAM_TIMEOUT = 2000;

function equal(a, b) {
  return a.length === b.length && timingSafeEqual(a, b);
}

class Reader {
  constructor(socket, initial = Buffer.alloc(0)) {
    this.socket = socket;
    this.buffer = initial;
    this.waiters = [];
    this.failed = null;
    this.onData = chunk => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      if (this.buffer.length > MAX_BUFFER) {
        this.failed = new Error('PROXY_BUFFER_LIMIT');
        socket.destroy();
        return this.flush();
      }
      this.flush();
    };
    this.onError = error => { this.failed = error; this.flush(); };
    socket.on('data', this.onData);
    socket.on('error', this.onError);
  }
  flush() {
    while (this.waiters.length && (this.failed || this.buffer.length >= this.waiters[0].size)) {
      const waiter = this.waiters.shift();
      clearTimeout(waiter.timer);
      if (this.failed) waiter.reject(this.failed);
      else {
        const value = this.buffer.subarray(0, waiter.size);
        this.buffer = this.buffer.subarray(waiter.size);
        waiter.resolve(value);
      }
    }
  }
  exact(size, timeout = AUTH_TIMEOUT) {
    if (!Number.isInteger(size) || size < 1 || size > MAX_BUFFER) return Promise.reject(new Error('PROXY_FRAME_INVALID'));
    return new Promise((resolve, reject) => {
      const waiter = { size, resolve, reject, timer: setTimeout(() => {
        this.failed = new Error('PROXY_TIMEOUT');
        this.flush();
      }, timeout) };
      this.waiters.push(waiter); this.flush();
    });
  }
  async until(marker, limit = MAX_HEADER) {
    const blocks = [];
    let total = 0;
    while (true) {
      const chunk = await this.exact(1);
      blocks.push(chunk); total += 1;
      if (total > limit) throw new Error('PROXY_HEADER_LIMIT');
      if (total >= marker.length) {
        const tail = Buffer.concat(blocks.slice(-marker.length));
        if (tail.equals(marker)) return Buffer.concat(blocks, total);
      }
    }
  }
  detach() {
    this.socket.removeListener('data', this.onData);
    this.socket.removeListener('error', this.onError);
    if (this.buffer.length) this.socket.unshift(this.buffer);
    this.buffer = Buffer.alloc(0);
  }
}

function write(socket, bytes) {
  return new Promise((resolve, reject) => {
    socket.write(bytes, error => error ? reject(error) : resolve());
  });
}

async function connect(port, timeout = UPSTREAM_TIMEOUT) {
  const socket = createConnection({ host: '127.0.0.1', port });
  socket.on('error', () => {});
  socket.setNoDelay(true);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('PROXY_UPSTREAM_TIMEOUT')), timeout);
    const finish = error => {
      clearTimeout(timer); socket.removeListener('connect', connected);
      socket.removeListener('error', failed);
      if (error) { socket.destroy(); reject(error); } else resolve();
    };
    const connected = () => finish();
    const failed = error => finish(error);
    socket.once('connect', connected); socket.once('error', failed);
  });
  return socket;
}

async function readSocksReply(reader) {
  const header = await reader.exact(4, UPSTREAM_TIMEOUT);
  if (header[0] !== 5 || header[2] !== 0) throw new Error('PROXY_UPSTREAM_PROTOCOL');
  let addressLength;
  if (header[3] === 1) addressLength = 4;
  else if (header[3] === 4) addressLength = 16;
  else if (header[3] === 3) addressLength = (await reader.exact(1, UPSTREAM_TIMEOUT))[0];
  else throw new Error('PROXY_UPSTREAM_PROTOCOL');
  const tail = await reader.exact(addressLength + 2, UPSTREAM_TIMEOUT);
  return Buffer.concat([header, header[3] === 3 ? Buffer.from([addressLength]) : Buffer.alloc(0), tail]);
}

function forward(client, peer) {
  client.pipe(peer); peer.pipe(client);
  client.once('close', () => peer.destroy());
  // A normal upstream FIN must drain pending downstream writes. destroy()
  // here can discard the final response bytes under backpressure.
  peer.once('close', hadError => hadError ? client.destroy() : client.end());
}

async function socks(client, options, first) {
  const reader = new Reader(client, first);
  let upstream, upstreamReader, replied = false;
  const reply = async (code, addressType = 1, address = Buffer.alloc(4), port = Buffer.alloc(2)) => {
    replied = true;
    await write(client, Buffer.concat([Buffer.from([5, code, 0, addressType]), address, port]));
  };
  try {
    const greeting = await reader.exact(2);
    if (greeting[0] !== 5 || greeting[1] < 1) throw new Error('PROXY_PROTOCOL');
    const methods = await reader.exact(greeting[1]);
    if (!methods.includes(2)) { await write(client, Buffer.from([5, 255])); client.end(); return; }
    await write(client, Buffer.from([5, 2]));
    const authHeader = await reader.exact(2);
    if (authHeader[0] !== 1 || authHeader[1] < 1) throw new Error('PROXY_AUTH_INVALID');
    const username = await reader.exact(authHeader[1]);
    const passLength = (await reader.exact(1))[0];
    if (!passLength) throw new Error('PROXY_AUTH_INVALID');
    const password = await reader.exact(passLength);
    if (!equal(username, USER) || !equal(password, options.externalAuth)) {
      await write(client, Buffer.from([1, 1])); client.end(); return;
    }
    await write(client, Buffer.from([1, 0]));

    const request = await reader.exact(4);
    if (request[0] !== 5 || request[1] !== 1 || request[2] !== 0) {
      await reply(request[1] === 1 ? 7 : 8); client.end(); return;
    }
    let address;
    if (request[3] === 1) address = await reader.exact(4);
    else if (request[3] === 4) address = await reader.exact(16);
    else if (request[3] === 3) {
      const size = await reader.exact(1);
      if (!size[0]) throw new Error('PROXY_DESTINATION_INVALID');
      address = Buffer.concat([size, await reader.exact(size[0])]);
    } else { await reply(8); client.end(); return; }
    const port = await reader.exact(2);
    if (port.readUInt16BE() === 0) { await reply(1); client.end(); return; }

    upstream = await connect(options.internalPort);
    upstreamReader = new Reader(upstream);
    await write(upstream, Buffer.from([5, 1, 2]));
    if (!(await upstreamReader.exact(2, UPSTREAM_TIMEOUT)).equals(Buffer.from([5, 2])))
      throw new Error('PROXY_UPSTREAM_AUTH');
    const userPass = Buffer.concat([Buffer.from([1, USER.length]), USER,
      Buffer.from([options.internalAuth.length]), options.internalAuth]);
    await write(upstream, userPass);
    if (!(await upstreamReader.exact(2, UPSTREAM_TIMEOUT)).equals(Buffer.from([1, 0])))
      throw new Error('PROXY_UPSTREAM_AUTH');
    upstreamReader.detach();
    await write(upstream, Buffer.concat([request, address, port]));
    const result = await readSocksReply(upstreamReader = new Reader(upstream));
    upstreamReader.detach();
    await write(client, result);
    if (result[1] !== 0) { client.end(); return; }
    reader.detach();
    client.setTimeout(0); upstream.setTimeout(0);
    const peer = upstream;
    forward(client, peer);
    upstream = null;
  } catch {
    if (!replied && !client.destroyed) {
      try { await write(client, Buffer.from([5, 1, 0, 1, 0, 0, 0, 0, 0, 0])); } catch {}
    }
    client.end();
  } finally {
    reader.detach();
    upstreamReader?.detach();
    upstream?.destroy();
  }
}

function parseHTTP(header, options) {
  const text = header.toString('latin1');
  if (!text.endsWith('\r\n\r\n') || /[\r\n]/.test(text.replace(/\r\n/g, '')))
    throw new Error('PROXY_HTTP_INVALID');
  const lines = text.slice(0, -4).split('\r\n');
  if (!/^[A-Z!#$%&'*+.^_`|~-]+ \S+ HTTP\/1\.[01]$/.test(lines.shift()))
    throw new Error('PROXY_HTTP_INVALID');
  const headers = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line)) throw new Error('PROXY_HTTP_INVALID');
    const match = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*(.*?)[ \t]*$/.exec(line);
    if (!match) throw new Error('PROXY_HTTP_INVALID');
    headers.push({ name: match[1], value: match[2] });
  }
  const authorization = headers.filter(h => h.name.toLowerCase() === 'proxy-authorization');
  if (authorization.length !== 1) throw new Error('PROXY_AUTH_INVALID');
  const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(authorization[0].value);
  if (!match) throw new Error('PROXY_AUTH_INVALID');
  const bytes = Buffer.from(match[1], 'base64');
  if (bytes.toString('base64') !== match[1] || !equal(bytes, Buffer.concat([USER, Buffer.from(':'), options.externalAuth])))
    throw new Error('PROXY_AUTH_INVALID');
  const rewritten = [
    ...lines.filter(line => !/^proxy-authorization\s*:/i.test(line)),
    `Proxy-Authorization: Basic ${Buffer.concat([USER, Buffer.from(':'), options.internalAuth]).toString('base64')}`,
  ];
  return Buffer.from(`${text.slice(0, text.indexOf('\r\n') + 2)}${rewritten.join('\r\n')}\r\n\r\n`, 'latin1');
}

async function httpProxy(client, options, first) {
  const reader = new Reader(client, first);
  let upstream;
  try {
    // Reader already owns the protocol-detection byte in its initial buffer.
    const header = await reader.until(Buffer.from('\r\n\r\n'), MAX_HEADER);
    if (header.length > MAX_HEADER) throw new Error('PROXY_HEADER_LIMIT');
    const replaced = parseHTTP(header, options);
    upstream = await connect(options.internalPort);
    await write(upstream, replaced);
    reader.detach();
    client.setTimeout(0); upstream.setTimeout(0);
    const peer = upstream;
    forward(client, peer);
    upstream = null;
  } catch (error) {
    options.onFailure?.(error?.message);
    if (!client.destroyed) {
      const denied = error?.message === 'PROXY_AUTH_INVALID';
      try {
        await write(client, Buffer.from(denied
          ? 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Magpie Exit"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'
          : 'HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));
      } catch {}
      client.end();
    }
  } finally { reader.detach(); upstream?.destroy(); }
}

export function handleProxyConnection(client, { internalPort, internalAuth, externalAuth, connections }) {
  if (!connections || connections.size >= 128) { client.destroy(); return; }
  connections.add(client);
  client.setTimeout(AUTH_TIMEOUT, () => client.destroy());
  let done = false;
  const finish = () => {
    if (done) return;
    done = true; connections.delete(client);
  };
  client.once('close', finish); client.once('error', finish);
  const reader = new Reader(client);
  void (async () => {
    try {
      const first = await reader.exact(1);
      reader.detach();
      if (first[0] === 5) {
        return await socks(client, { internalPort, internalAuth, externalAuth }, first);
      }
      if (first[0] >= 65 && first[0] <= 90) return await httpProxy(client,
        { internalPort, internalAuth, externalAuth }, first);
    } catch {}
    client.destroy();
  })();
}
