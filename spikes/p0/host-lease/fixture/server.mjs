// THROWAWAY: real stock host loads this; only authenticated explicit HTTP starts.
import { randomUUID } from 'node:crypto';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { acquireLease } from '../../runtime/lease.mjs';
import { FakeRuntime } from '../../runtime/runtime.mjs';
import { startControlService } from '../../runtime/control.mjs';

export default async function (_input, options = {}) {
  if (!options.privateRoot || !options.controlToken) throw new Error('Synthetic options required');
  const fake = new FakeRuntime();
  const instance = randomUUID();
  let lease = null;
  let lastError = null;
  let tail = Promise.resolve();
  const event = data => appendFile(join(options.privateRoot, 'events.jsonl'), JSON.stringify({ instance, ...data }) + '\n', { mode: 0o600 });
  const serial = operation => {
    const pending = tail.then(operation);
    tail = pending.catch(() => {});
    return pending;
  };
  const runtime = {
    status: () => ({ ...fake.status(), instance, held: lease !== null, lastError, corePid: fake.child?.pid ?? null }),
    start: () => serial(async () => {
      if (fake.status().running) return;
      try {
        lease = await acquireLease(options.privateRoot);
        await fake.start();
        lastError = null;
        await event({ action: 'started', corePid: fake.child.pid });
      } catch (error) {
        lastError = error.code || 'START_FAILED';
        if (lease && !fake.status().running) { await lease.release(); lease = null; }
        throw error;
      }
    }),
    stop: () => serial(async () => {
      const child = fake.child;
      await fake.stop();
      if (fake.status().running) throw new Error('Owned core still running');
      if (lease) { await lease.release(); lease = null; }
      await event({ action: 'stopped', corePid: child?.pid ?? null, signal: child?.signalCode ?? null });
    }),
  };
  const control = await startControlService({
    controlToken: options.controlToken,
    // This required argument is a synthetic unused sentinel, NOT a management key.
    adminKey: 'unused-synthetic-sentinel', adminBaseURL: 'http://127.0.0.1:9', runtime,
  });
  const service = Bun.serve({
    hostname: '127.0.0.1', port: options.port,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.headers.get('host') !== `127.0.0.1:${options.port}`) return new Response('Bad Host', { status: 403 });
      if (url.search || !['/status', '/runtime/start', '/runtime/stop'].includes(url.pathname)) return new Response('Not found', { status: 404 });
      const headers = new Headers();
      for (const name of ['authorization', 'content-type', 'origin', 'access-control-request-method', 'access-control-request-headers']) {
        if (request.headers.has(name)) headers.set(name, request.headers.get(name));
      }
      return fetch(control.url + url.pathname, {
        method: request.method, headers,
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer(),
        redirect: 'error', signal: AbortSignal.timeout(5000),
      });
    },
  });
  // Stock host has no awaitable plugin disposer. Do not invent a shutdown protocol
  // or delete stale locks here. Synchronous exit hook only closes a Bun listener.
  process.once('exit', () => service.stop(true));
  await event({ action: 'loaded' });
  return {};
}
