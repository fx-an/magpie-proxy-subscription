// THROWAWAY P0 component experiment. Not a Magpie plugin or production server.
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';

export const makeControlToken = () => randomBytes(32).toString('base64url');

export function navigationWithToken(serviceURL, controlToken) {
  const url = new URL(serviceURL);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('Loopback only');
  url.hash = new URLSearchParams({ control: controlToken }).toString();
  return url.toString();
}

export function consumeNavigationToken(href) {
  const url = new URL(href);
  const token = new URLSearchParams(url.hash.slice(1)).get('control');
  url.hash = '';
  return { token, cleanURL: url.toString() };
}

class ClientError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

async function bodyOf(req, limit) {
  const chunks = [];
  let size = 0;
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > limit) { req.resume(); throw new ClientError(413, 'body_too_large'); }
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) { req.resume(); throw new ClientError(413, 'body_too_large'); }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new ClientError(400, 'invalid_json'); }
}

function confirmed(body) {
  if (!body || Array.isArray(body) || typeof body !== 'object' ||
      Object.keys(body).length !== 1 || body.confirm !== true) {
    throw new ClientError(400, 'explicit_confirmation_required');
  }
}

async function limitedText(response, limit) {
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('Upstream size limit');
      parts.push(Buffer.from(value));
    }
    return Buffer.concat(parts).toString('utf8');
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export async function startControlService({ controlToken, adminKey, adminBaseURL, runtime, maxBody = 1024, allowOpaquePage = false }) {
  if (typeof allowOpaquePage !== 'boolean') throw new Error('allowOpaquePage must be an explicit boolean');
  if (!/^[A-Za-z0-9_-]{43}$/.test(controlToken || '')) throw new Error('A 256-bit control token is required');
  if (typeof adminKey !== 'string' || !adminKey) throw new Error('A server-only admin key is required');
  const base = new URL(adminBaseURL);
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || base.username || base.password || base.search || base.hash || base.pathname !== '/') {
    throw new Error('Only a configured loopback admin origin is allowed');
  }
  const expected = Buffer.from(`Bearer ${controlToken}`);
  const operations = new Map([['/status', 'GET'], ['/accounts', 'GET'], ['/runtime/start', 'POST'], ['/runtime/stop', 'POST']]);
  let host;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const send = (status, value) => {
      if (!res.destroyed) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); }
    };
    try {
      if (req.headers.host !== host) throw new ClientError(403, 'bad_host');
      const operationMethod = operations.get(req.url);
      if (allowOpaquePage && req.method === 'OPTIONS') {
        // A preflight has no bearer token. It grants only browser permission to
        // ATTEMPT a later request; it never authorizes/executes any operation.
        // null is an opaque-origin marker, not the identity of our plugin page.
        if (req.headers.origin !== 'null') throw new ClientError(403, 'bad_origin');
        if (!operationMethod) throw new ClientError(404, 'not_found');
        if (req.headers['access-control-request-method'] !== operationMethod) throw new ClientError(403, 'bad_preflight_method');
        const requested = (req.headers['access-control-request-headers'] || '').split(',').map(s => s.trim().toLowerCase());
        const allowed = operationMethod === 'POST' ? ['authorization', 'content-type'] : ['authorization'];
        if (!requested.includes('authorization') || requested.length !== new Set(requested).size ||
            requested.some(name => !allowed.includes(name))) throw new ClientError(403, 'bad_preflight_headers');
        if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) > 0) {
          req.resume(); throw new ClientError(400, 'preflight_body_forbidden');
        }
        res.writeHead(204, {
          'Access-Control-Allow-Origin': 'null',
          'Access-Control-Allow-Methods': operationMethod,
          'Access-Control-Allow-Headers': requested.join(', '),
          Vary: 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers',
        });
        return res.end();
      }
      const supplied = Buffer.from(req.headers.authorization || '');
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new ClientError(401, 'unauthorized');
      // Sandboxed pages may send null. It is accepted only AFTER token auth,
      // never treated as an identity. Other browser origins are not allowed.
      if (req.headers.origin && req.headers.origin !== 'null') throw new ClientError(403, 'bad_origin');
      if (allowOpaquePage && req.headers.origin === 'null' && operationMethod === req.method) {
        // Only an authenticated fixed business operation receives a CORS grant.
        res.setHeader('Access-Control-Allow-Origin', 'null');
        res.setHeader('Vary', 'Origin');
      }
      if (req.method === 'GET' && req.url === '/status') return send(200, runtime.status());
      if (req.method === 'GET' && req.url === '/accounts') {
        try {
          // Construct from server-owned values: no browser headers, paths or body.
          const upstream = await fetch(new URL('/v1/magpie/admin/providers', base), {
            headers: { Authorization: `Bearer ${adminKey}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(1500), redirect: 'error',
          });
          if (!upstream.ok) throw new Error('Upstream refused');
          const data = JSON.parse(await limitedText(upstream, 64 * 1024));
          // Synthetic DTO only: real Magpie providers shape is NOT tested here.
          const providers = data.providers.map(p => ({ id: String(p.id), name: String(p.name),
            accounts: p.accounts.map(a => ({ id: String(a.id), label: String(a.label) })) }));
          return send(200, { providers });
        } catch { throw new ClientError(502, 'admin_unavailable'); }
      }
      if (req.method === 'POST' && ['/runtime/start', '/runtime/stop'].includes(req.url)) {
        if ((req.headers['content-type'] || '').split(';')[0] !== 'application/json') throw new ClientError(415, 'json_required');
        confirmed(await bodyOf(req, maxBody));
        if (req.url === '/runtime/start') await runtime.start(); else await runtime.stop();
        return send(200, runtime.status());
      }
      throw new ClientError(404, 'not_found');
    } catch (err) {
      // Never reflect errors from backend, runtime, submitted body or credentials.
      send(err instanceof ClientError ? err.status : 500, { error: err instanceof ClientError ? err.code : 'operation_failed' });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject); server.listen(0, '127.0.0.1', resolve);
  });
  host = `127.0.0.1:${server.address().port}`;
  return { url: `http://${host}`, server, async close() {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await runtime.stop();
  } };
}
