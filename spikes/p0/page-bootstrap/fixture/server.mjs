// THROWAWAY integration fixture: called by the REAL Magpie Bun host.
// Historical fixture: service.html reconstructs this fixed synthetic canary.
// Its DOM-only absence assertion is NOT backend-only custody evidence.
import { randomUUID } from 'node:crypto';
import { startControlService } from '../../runtime/control.mjs';
import { FakeRuntime } from '../../runtime/runtime.mjs';

export default async function (_input, options = {}) {
  if (!options.controlToken) return {}; // module load never starts a fake core
  const fake = new FakeRuntime();
  const instance = randomUUID();
  const runtime = {
    status: () => ({ ...fake.status(), instance, generation: options.generation || 0 }),
    start: () => fake.start(), stop: () => fake.stop(),
  };
  const control = await startControlService({
    controlToken: options.controlToken,
    adminKey: 'synthetic-backend-only-admin-canary',
    adminBaseURL: 'http://127.0.0.1:9', // accounts are deliberately unavailable
    runtime, allowOpaquePage: true,
  });
  const html = await Bun.file(new URL('./service.html', import.meta.url)).text();
  const operations = new Set(['/status', '/runtime/start', '/runtime/stop']);
  const service = Bun.serve({
    hostname: '127.0.0.1', port: options.port,
    async fetch(request) {
      if (request.headers.get('host') !== `127.0.0.1:${options.port}`) return new Response('Bad Host', { status: 403 });
      const url = new URL(request.url);
      if (url.pathname === '/' && !url.search && request.method === 'GET') {
        return new Response(html, { headers: {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'",
        } });
      }
      if (url.search || !operations.has(url.pathname)) return new Response('Not found', { status: 404 });
      const headers = new Headers();
      for (const name of ['authorization', 'origin', 'content-type', 'access-control-request-method', 'access-control-request-headers']) {
        if (request.headers.has(name)) headers.set(name, request.headers.get(name));
      }
      return fetch(control.url + url.pathname, {
        method: request.method, headers,
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer(),
        redirect: 'error', signal: AbortSignal.timeout(4000),
      });
    },
  });
  // Real Magpie host owns this process tree; no detach or standalone daemon.
  process.once('exit', () => service.stop(true));
  return {};
}
