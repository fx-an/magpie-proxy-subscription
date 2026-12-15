// THROWAWAY independent native UI wrapper; existing control.mjs is unchanged.
import { appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { startControlService } from '../../runtime/control.mjs';
import { FakeRuntime } from '../../runtime/runtime.mjs';

export default async function (_input, options = {}) {
  const audit = value => appendFileSync(options.audit, JSON.stringify(value) + '\n');
  audit({ event: 'module', hasToken: !!options.controlToken, starts: 0 });
  if (!options.controlToken) return {};
  const runtime = new FakeRuntime();
  const adminCanary = randomBytes(32).toString('base64url');
  const control = await startControlService({
    controlToken: options.controlToken,
    adminKey: adminCanary,
    adminBaseURL: 'http://127.0.0.1:9', runtime, allowOpaquePage: true,
  });
  const html = await Bun.file(new URL('./service.html', import.meta.url)).text();
  const frontend = await Promise.all(['./page/index.html', './page/app.js', '../driver.js'].map(p => Bun.file(new URL(p, import.meta.url)).text()));
  const forbidden = [adminCanary, "['synthetic', 'backend', 'only', 'native', 'admin', 'canary']", 'synthetic-backend-only-native-admin-canary'];
  const canaryAbsent = ![html, ...frontend, JSON.stringify(options)].some(text => forbidden.some(secret => text.includes(secret)));
  if (!canaryAbsent) throw new Error('Backend-only credential found in frontend/options');
  audit({ event: 'canary', frontendAndOptionsAbsent: canaryAbsent, checkedAssets: 4, randomBackendCanary: true });
  const host = `127.0.0.1:${options.port}`;
  const operations = new Set(['/status', '/runtime/start', '/runtime/stop']);
  const service = Bun.serve({ hostname: '127.0.0.1', port: options.port,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.headers.get('host') !== host) return new Response('Bad Host', { status: 403 });
      if (url.pathname === '/' && !url.search && request.method === 'GET') {
        audit({ event: 'html', origin: request.headers.get('origin'), ...runtime.status() });
        return new Response(html, { headers: {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
          // Native has no web reverse proxy to expand 'self' for opaque WK frames.
          'Content-Security-Policy': `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; connect-src http://${host}; frame-ancestors wails://localhost; base-uri 'none'; form-action 'none'`,
        } });
      }
      if (url.search || !operations.has(url.pathname)) return new Response('Not found', { status: 404 });
      const headers = new Headers();
      for (const name of ['authorization', 'origin', 'content-type', 'access-control-request-method', 'access-control-request-headers']) {
        if (request.headers.has(name)) headers.set(name, request.headers.get(name));
      }
      // Do not translate Origin. Only the original fixed business route is forwarded.
      const response = await fetch(control.url + url.pathname, {
        method: request.method, headers, redirect: 'error', signal: AbortSignal.timeout(4000),
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer(),
      });
      audit({ event: 'request', path: url.pathname, method: request.method,
        origin: request.headers.get('origin'), host: request.headers.get('host'),
        authorizationPresent: request.headers.has('authorization'), code: response.status, ...runtime.status() });
      return response;
    },
  });
  process.once('exit', () => service.stop(true));
  return {};
}
