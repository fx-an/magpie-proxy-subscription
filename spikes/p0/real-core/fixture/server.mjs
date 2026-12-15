// Fixed public-control surface; no general core controller API forwarding.
import { randomUUID } from 'node:crypto';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RealRuntime } from './runtime.mjs';
import { startControlService } from '../../runtime/control.mjs';

export default async function (_input, options = {}) {
  if (!options.privateRoot || !options.controlToken || !options.controllerPort) throw new Error('Synthetic options required');
  const real = new RealRuntime(options.privateRoot, options.controllerPort);
  const instance = randomUUID();
  let lastError = null;
  const event = action => appendFile(join(options.privateRoot, 'events.jsonl'), JSON.stringify({ instance, action }) + '\n', { mode: 0o600 });
  const runtime = {
    status: () => ({ ...real.status(), instance, lastError }),
    start: async () => { try { await real.start(); lastError = null; await event('started'); } catch (error) { lastError = error.code || error.message; throw error; } },
    stop: async () => { await real.stop(); await event('stopped'); },
  };
  const control = await startControlService({ controlToken: options.controlToken,
    adminKey: 'unused-synthetic-sentinel', adminBaseURL: 'http://127.0.0.1:9', runtime });
  const service = Bun.serve({ hostname: '127.0.0.1', port: options.port,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.headers.get('host') !== `127.0.0.1:${options.port}`) return new Response('Bad Host', { status: 403 });
      if (url.search || !['/status', '/runtime/start', '/runtime/stop'].includes(url.pathname)) return new Response('Not found', { status: 404 });
      const headers = new Headers();
      for (const name of ['authorization', 'content-type', 'origin', 'access-control-request-method', 'access-control-request-headers']) {
        if (request.headers.has(name)) headers.set(name, request.headers.get(name));
      }
      return fetch(control.url + url.pathname, { method: request.method, headers,
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer(),
        redirect: 'error', signal: AbortSignal.timeout(12000) });
    },
  });
  process.once('exit', () => service.stop(true));
  await event('loaded');
  return {};
}
