import http from 'node:http';
import tls from 'node:tls';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { temporaryPrivateDirectory } from './filesystem.mjs';
import { openExitRuntime } from './core-runtime.mjs';
import { attachHostRuntime } from './host-lifecycle.mjs';
import { latencyURL } from './latency-policy.mjs';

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

// Direct authenticated loopback HTTP only. Environment proxies, redirects,
// controller paths and response text are never delegated to the page.
export function controllerProbe({ requestFor = http.request, timeoutMs = 8500 } = {}) {
  return function measure({ controllerPort, controllerSecret, url, signal }) {
    const target = latencyURL(url);
    return new Promise((resolve, reject) => {
      let request, response, timer, retry, done = false;
      const started = performance.now();
      const finish = (code, value) => {
        if (done) return;
        done = true; clearTimeout(timer); clearTimeout(retry);
        signal?.removeEventListener('abort', abort);
        response?.destroy(); request?.destroy();
        code ? reject(new Error(code)) : resolve(value);
      };
      const abort = () => finish('TEST_CANCELLED');
      const send = () => {
        if (done) return;
        request = requestFor({
          host: '127.0.0.1', port: controllerPort, method: 'GET', agent: false, maxHeaderSize: 8192,
          path: `/proxies/selected/delay?${new URLSearchParams({ url: target, timeout: '8000' })}`,
          headers: { Authorization: `Bearer ${controllerSecret}` },
        }, incoming => {
          response = incoming;
          if (done) { incoming.destroy(); return; }
          if ([408, 504].includes(incoming.statusCode)) return finish('TEST_TIMEOUT');
          if (incoming.statusCode !== 200) return finish('TEST_CONNECTION_FAILED');
          if (Number(incoming.headers['content-length']) > 8192) return finish('TEST_RESPONSE_INVALID');
          let body = Buffer.alloc(0);
          incoming.on('data', chunk => {
            if (done) return;
            if (body.length + chunk.length > 8192) return finish('TEST_RESPONSE_INVALID');
            body = Buffer.concat([body, chunk]);
          });
          incoming.once('error', () => finish('TEST_CONNECTION_FAILED'));
          incoming.once('aborted', () => finish('TEST_CONNECTION_FAILED'));
          incoming.once('end', () => {
            if (done) return;
            let value;
            try { value = JSON.parse(body).delay; } catch { return finish('TEST_RESPONSE_INVALID'); }
            if (!Number.isInteger(value) || value <= 0 || value > 65535) return finish('TEST_RESPONSE_INVALID');
            finish(null, value);
          });
        });
        request.once('error', error => {
          // The mixed listener can become ready just before the controller.
          // Only an unaccepted local connection may wait for readiness.
          if (!done && error.code === 'ECONNREFUSED' && performance.now() - started < 1000)
            retry = setTimeout(send, 20);
          else finish('TEST_CONNECTION_FAILED');
        });
        request.end();
      };
      timer = setTimeout(() => finish('TEST_TIMEOUT'), timeoutMs);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort(); else send();
    });
  };
}
export const measureDelay = controllerProbe();

async function freePorts() {
  const servers = [createServer(), createServer()];
  try {
    for (const server of servers) await new Promise((resolve, reject) => {
      server.once('error', reject); server.listen(0, '127.0.0.1', resolve);
    });
    return servers.map(server => server.address().port);
  } finally {
    await Promise.all(servers.map(server => server.listening ? new Promise(resolve => server.close(resolve)) : undefined));
  }
}

// Dependencies are backend-owned and injectable for deterministic tests only.
export function nodeTester({ runtimeFor = openExitRuntime, attach = attachHostRuntime, probe = measureDelay, totalMs = 10000 } = {}) {
  return async function testNode({ directory, store, registry, selected, group, signal }) {
    if (signal?.aborted) throw new Error('TEST_CANCELLED');
    const url = store.nodeTestURL(selected, group);
    const stage = temporaryPrivateDirectory(directory, 'node-test-');
    const controller = new AbortController();
    let runtime, closing, interrupted = false, timedOut = false;
    const stop = () => {
      interrupted = true;
      controller.abort();
      closing ??= runtime?.close();
      closing?.catch(() => {});
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, totalMs);
    signal?.addEventListener('abort', stop, { once: true });
    try {
      const [port, controllerPort] = await freePorts(), auth = randomBytes(32).toString('base64url');
      const controllerSecret = randomBytes(32).toString('base64url');
      if (signal?.aborted) stop();
      if (interrupted) throw new Error('TEST_CANCELLED');
      const row = { id: 'probe', generation: 1, port, enabled: true };
      const isolatedStore = {
        view: () => ({ exits: [row] }),
        prepareCoreConfig(_id, _generation, options) {
          return { proxyAuth: auth, plan: store.prepareNodeTestConfig(selected, { ...options, controllerPort, controllerSecret }) };
        },
      };
      runtime = attach(runtimeFor({ directory: stage, store: isolatedStore, registry }));
      if (signal?.aborted) stop();
      if (interrupted) throw new Error('TEST_CANCELLED');
      await runtime.start('probe', 1);
      if (signal?.aborted) throw new Error('TEST_CANCELLED');
      return await probe({ port, auth, controllerPort, controllerSecret, url, signal: controller.signal });
    } catch (error) {
      if (timedOut) throw new Error('TEST_TIMEOUT');
      if (signal?.aborted) throw new Error('TEST_CANCELLED');
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      // Keep evidence and the lease if shutdown cannot prove cleanup.
      if (runtime) await (closing ?? runtime.close());
      rmSync(stage, { recursive: true });
    }
  };
}

export const testNode = nodeTester();
