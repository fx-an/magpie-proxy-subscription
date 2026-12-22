import http from 'node:http';
import tls from 'node:tls';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { temporaryPrivateDirectory } from './filesystem.mjs';
import { openExitRuntime } from './core-runtime.mjs';
import { attachHostRuntime } from './host-lifecycle.mjs';

// Fixed, small HTTPS response. The page cannot select destinations, TLS policy,
// proxy credentials or launch parameters. No account token is sent.
export function proxyProbe({ requestFor = http.request, connectTLS = tls.connect, timeoutMs = 10000 } = {}) {
 return function probe({ port, auth, signal }) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    let socket, secure, finished = false;
    const finish = (error, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      request.destroy(); secure?.destroy(); socket?.destroy();
      error ? reject(new Error(error)) : resolve(value);
    };
    const abort = () => finish('TEST_CANCELLED');
    const timer = setTimeout(() => finish('TEST_TIMEOUT'), timeoutMs);
    const request = requestFor({
      host: '127.0.0.1', port, method: 'CONNECT', path: 'www.gstatic.com:443',
      agent: false, maxHeaderSize: 16384,
      headers: { Host: 'www.gstatic.com:443',
        'Proxy-Authorization': `Basic ${Buffer.from(`magpie:${auth}`).toString('base64')}` },
    });
    request.on('error', () => finish('TEST_CONNECTION_FAILED'));
    request.once('connect', (response, tunnel, head) => {
      socket = tunnel;
      socket.on('error', () => finish('TEST_CONNECTION_FAILED'));
      if (finished) { socket.destroy(); return; }
      if (response.statusCode !== 200 || head.length) return finish('TEST_CONNECTION_FAILED');
      secure = connectTLS({ socket, servername: 'www.gstatic.com', rejectUnauthorized: true, ALPNProtocols: ['http/1.1'] });
      secure.on('error', () => finish('TEST_TLS_FAILED'));
      secure.once('secureConnect', () => secure.write(
        'GET /generate_204 HTTP/1.1\r\nHost: www.gstatic.com\r\nConnection: close\r\nAccept: */*\r\n\r\n'));
      let headers = Buffer.alloc(0);
      secure.on('data', chunk => {
        headers = Buffer.concat([headers, chunk]);
        if (headers.length > 16384) return finish('TEST_RESPONSE_INVALID');
        if (!headers.includes('\r\n\r\n')) return;
        if (!/^HTTP\/1\.[01] 204(?: |\r\n)/.test(headers.toString('latin1')))
          return finish('TEST_RESPONSE_INVALID');
        finish(null, Math.max(1, Math.round(performance.now() - started)));
      });
      secure.once('close', () => { if (!finished) finish('TEST_CONNECTION_FAILED'); });
    });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort(); else request.end();
  });
 };
}
export const probeProxy = proxyProbe();

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

// Dependencies are backend-owned and injectable for deterministic tests only.
export function nodeTester({ runtimeFor = openExitRuntime, attach = attachHostRuntime, probe = probeProxy } = {}) {
  return async function testNode({ directory, store, registry, selected, signal }) {
    if (signal?.aborted) throw new Error('TEST_CANCELLED');
    const stage = temporaryPrivateDirectory(directory, 'node-test-');
    let runtime, closing, interrupted = false;
    const stop = () => {
      interrupted = true;
      closing ??= runtime?.close();
      closing?.catch(() => {});
    };
    try {
      const port = await freePort(), auth = randomBytes(32).toString('base64url');
      if (signal?.aborted) throw new Error('TEST_CANCELLED');
      const row = { id: 'probe', generation: 1, port, enabled: true };
      const isolatedStore = {
        view: () => ({ exits: [row] }),
        prepareCoreConfig(_id, _generation, options) {
          return { proxyAuth: auth, plan: store.prepareNodeTestConfig(selected, options) };
        },
      };
      runtime = attach(runtimeFor({ directory: stage, store: isolatedStore, registry }));
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted) stop();
      if (interrupted) throw new Error('TEST_CANCELLED');
      await runtime.start('probe', 1);
      if (signal?.aborted) throw new Error('TEST_CANCELLED');
      return await probe({ port, auth, signal });
    } finally {
      signal?.removeEventListener('abort', stop);
      // Keep evidence and the lease if shutdown cannot prove cleanup.
      if (runtime) await (closing ?? runtime.close());
      rmSync(stage, { recursive: true });
    }
  };
}

export const testNode = nodeTester();
