import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';

export const makeControlToken = () => randomBytes(32).toString('base64url');
const MAX_STATE_BYTES = 8 * 1024 * 1024;

function clientError(status, code) {
  const error = new Error(code);
  error.status = status;
  error.code = code;
  return error;
}

function publicState(store, runtime) {
  const data = store.view();
  const sources = data.sources.map(row => ({
    id: row.id,
    name: row.name,
    generation: row.generation,
    revision: row.revision,
    status: row.status,
    last_error: /^[A-Z][A-Z0-9_]{0,63}$/.test(row.last_error ?? '') ? row.last_error : null,
    attempted: row.attempted,
    succeeded: row.succeeded,
    refresh_interval_ms: row.refresh_interval_ms,
    next_refresh_at: row.next_refresh_at,
  }));
  const nodes = data.nodes.map(row => ({
    source: row.source, revision: row.revision, id: row.id, name: row.name, protocol: row.protocol,
  }));
  const groups = data.groups.map(row => ({
    source: row.source, revision: row.revision, index: row.index,
    name: row.name, type: row.type,
    members: row.members.map(member => member.node !== undefined
      ? { node: member.node } : { group: member.group }),
  }));
  const exits = data.exits.map(row => ({
    id: row.id, name: row.name, source: row.source, revision: row.revision, node: row.node,
    generation: row.generation, port: row.port, host: '127.0.0.1', enabled: Boolean(row.enabled),
    needsReview: Boolean(row.needsReview), nodeName: row.nodeName,
  }));
  const statuses = runtime.status().map(row => ({
    exit: row.exit, generation: row.generation, state: row.state,
    last_error: /^[A-Z][A-Z0-9_]{0,63}$/.test(row.last_error ?? '') ? row.last_error : null,
    ingress: row.ingress === 'forwarding' ? 'forwarding' : 'rejecting',
  }));
  return { sources, nodes, groups, exits, runtime: statuses };
}

export async function startControlService({ controlToken, store, runtime, allowOpaquePage = false } = {}) {
  if (typeof allowOpaquePage !== 'boolean') throw new Error('INVALID_CONTROL_OPTIONS');
  if (!/^[A-Za-z0-9_-]{43}$/.test(controlToken || '') ||
      !store || typeof store.view !== 'function' || !runtime || typeof runtime.status !== 'function')
    throw new Error('INVALID_CONTROL_OPTIONS');

  const expected = Buffer.from(`Bearer ${controlToken}`);
  let host, closing;
  const server = http.createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const send = (status, value, headers = {}) => {
      if (!res.destroyed) {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
        res.end(value === undefined ? undefined : typeof value === 'string' ? value : JSON.stringify(value));
      }
    };
    try {
      if (closing) throw clientError(503, 'service_closing');
      if (req.headers.host !== host) throw clientError(403, 'bad_host');
      if (req.url !== '/v1/state') throw clientError(404, 'not_found');
      if (allowOpaquePage && req.method === 'OPTIONS') {
        if (req.headers.origin !== 'null') throw clientError(403, 'bad_origin');
        if (req.headers['access-control-request-method'] !== 'GET') throw clientError(403, 'bad_preflight_method');
        const requested = (req.headers['access-control-request-headers'] || '').split(',').map(value => value.trim().toLowerCase());
        if (requested.length !== 1 || requested[0] !== 'authorization') throw clientError(403, 'bad_preflight_headers');
        if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) > 0) {
          req.resume(); throw clientError(400, 'preflight_body_forbidden');
        }
        return send(204, undefined, {
          'Access-Control-Allow-Origin': 'null',
          'Access-Control-Allow-Methods': 'GET',
          'Access-Control-Allow-Headers': 'authorization',
          Vary: 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers',
        });
      }
      const supplied = Buffer.from(req.headers.authorization || '');
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        req.resume();
        throw clientError(401, 'unauthorized');
      }
      if (req.headers.origin && req.headers.origin !== 'null') { req.resume(); throw clientError(403, 'bad_origin'); }
      if (req.method !== 'GET') { req.resume(); throw clientError(405, 'method_not_allowed'); }
      if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) > 0) {
        req.resume(); throw clientError(400, 'request_body_forbidden');
      }
      if (allowOpaquePage && req.headers.origin === 'null') {
        res.setHeader('Access-Control-Allow-Origin', 'null');
        res.setHeader('Vary', 'Origin');
      }
      const body = JSON.stringify(publicState(store, runtime));
      if (Buffer.byteLength(body) > MAX_STATE_BYTES) throw clientError(503, 'state_too_large');
      return send(200, body);
    } catch (error) {
      send(error.status ?? 503, { error: error.code ?? 'state_unavailable' });
    }
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 5000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
      server.removeListener('error', reject);
      resolve();
    });
  }).catch(() => {
    server.close();
    throw new Error('CONTROL_LISTEN_FAILED');
  });
  host = `127.0.0.1:${server.address().port}`;
  return Object.freeze({
    url: `http://${host}`,
    close() {
      if (closing) return closing;
      closing = new Promise(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      return closing;
    },
  });
}

// The profile database, not a page's options snapshot, owns this credential.
// This explicit adapter is the only supported way to start a profile-bound
// instance, and remains inert until its caller invokes it.
export async function startProfileControlService({ store, runtime, allowOpaquePage = false } = {}) {
  if (!store || typeof store.controlToken !== 'function') throw new Error('INVALID_CONTROL_OPTIONS');
  return startControlService({
    controlToken: store.controlToken(),
    store,
    runtime,
    allowOpaquePage,
  });
}
