import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { subscriptionTitle } from './subscription-title.mjs';

const limit = 4 * 1024 * 1024;
const redirects = new Set([301, 302, 303, 307, 308]);
const codes = new Set(['FETCH_FAILED', 'FETCH_TIMEOUT', 'FETCH_CANCELLED', 'DESTINATION_BLOCKED',
  'REDIRECT_BLOCKED', 'REDIRECT_LIMIT', 'RESPONSE_TOO_LARGE', 'UNSUPPORTED_ENCODING', 'HTTP_FAILED']);
class FetchFailure extends Error {}
function fail(code) { throw new FetchFailure(code); }
const denied4 = new BlockList();
for (const [ip, prefix] of [['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8],
  ['169.254.0.0',16], ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24], ['192.88.99.0',24],
  ['192.168.0.0',16], ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24], ['224.0.0.0',3]])
  denied4.addSubnet(ip, prefix, 'ipv4');
const allowed6 = new BlockList(), denied6 = new BlockList();
allowed6.addSubnet('2000::', 3, 'ipv6');
for (const [ip, prefix] of [['2001::',23], ['2001:db8::',32], ['2002::',16], ['3fff::',20]])
  denied6.addSubnet(ip, prefix, 'ipv6');

export function publicAddress(ip) {
  const family = isIP(ip);
  return family === 4 ? !denied4.check(ip, 'ipv4') : family === 6 &&
    allowed6.check(ip, 'ipv6') && !denied6.check(ip, 'ipv6');
}
function destination(value) {
  let url;
  try { url = new URL(value); } catch { fail('DESTINATION_BLOCKED'); }
  // Local sources and literal addresses require a future explicit source policy.
  if (typeof value !== 'string' || value.length > 8192 || url.protocol !== 'https:' ||
    url.username || url.password || url.hash || isIP(url.hostname.replace(/^\[|\]$/g, '')) ||
    !url.hostname.includes('.') || !url.hostname.split('.').every(label =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) fail('DESTINATION_BLOCKED');
  return url;
}
function stopped(signal) { if (signal.aborted) throw signal.reason; }
function guarded(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}
function download(send, url, address, signal) {
  return new Promise((resolve, reject) => {
    let req, settled = false;
    const abort = () => { finish(signal.reason); req?.destroy(); };
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(result);
    };
    try {
      stopped(signal);
      req = send({ hostname: address.address, family: address.family, port: url.port || 443,
        servername: url.hostname, path: url.pathname + url.search, method: 'GET', agent: false,
        rejectUnauthorized: true, maxHeaderSize: 16384,
        headers: { Host: url.host, Accept: 'application/yaml, application/json, text/plain',
          'Accept-Encoding': 'identity', 'User-Agent': 'magpie-proxy-subscription/0.1.0' } }, response => {
        const rejectResponse = code => {
          finish(new FetchFailure(code));
          response.destroy();
        };
        // Install listeners even on discarded responses so socket failures cannot
        // produce an unhandled event or leave the overall promise pending.
        response.on('error', () => finish(new FetchFailure('FETCH_FAILED')));
        if (redirects.has(response.statusCode)) {
          const locations = response.rawHeaders.filter((_, i) => i % 2 === 0 && response.rawHeaders[i].toLowerCase() === 'location');
          const location = response.headers.location;
          if (locations.length !== 1 || typeof location !== 'string' || location.length > 8192)
            return rejectResponse('REDIRECT_BLOCKED');
          finish(null, { location });
          response.destroy();
          return;
        }
        if (response.statusCode !== 200) return rejectResponse('HTTP_FAILED');
        const encoding = response.headers['content-encoding'];
        if (encoding !== undefined && encoding.toLowerCase() !== 'identity') return rejectResponse('UNSUPPORTED_ENCODING');
        const size = response.headers['content-length'];
        if (size !== undefined && (!/^\d+$/.test(size) || Number(size) > limit)) return rejectResponse('RESPONSE_TOO_LARGE');
        const chunks = [];
        let bytes = 0;
        response.on('data', chunk => {
          if (settled) return;
          bytes += chunk.length;
          if (bytes > limit) { rejectResponse('RESPONSE_TOO_LARGE'); return; }
          chunks.push(chunk);
        });
        response.on('end', () => {
          if (!response.complete) finish(new FetchFailure('FETCH_FAILED'));
          else finish(null, { bytes: Buffer.concat(chunks, bytes), title: subscriptionTitle(response.headers) });
        });
        response.on('aborted', () => finish(new FetchFailure('FETCH_FAILED')));
      });
      signal.addEventListener('abort', abort, { once: true });
      req.on('error', () => finish(new FetchFailure('FETCH_FAILED')));
      req.end();
      if (signal.aborted) abort();
    } catch { finish(new FetchFailure('FETCH_FAILED')); }
  });
}

// Dependencies are trusted backend test seams, never accepted from page DTOs.
// Every hop resolves afresh, rejects mixed answers, and connects to one checked
// address while retaining the original Host and TLS certificate identity.
export function subscriptionFetcher({ resolve = host => lookup(host, { all: true, verbatim: true }), send = request } = {}) {
  return async function fetchSubscription(value, { timeoutMs = 15000, signal: caller, metadata = false } = {}) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000 ||
      (caller !== undefined && !(caller instanceof AbortSignal))) throw new Error('INVALID_FETCH_OPTIONS');
    const controller = new AbortController();
    const cancel = () => controller.abort(new FetchFailure('FETCH_CANCELLED'));
    const timer = setTimeout(() => controller.abort(new FetchFailure('FETCH_TIMEOUT')), timeoutMs);
    caller?.addEventListener('abort', cancel, { once: true });
    if (caller?.aborted) cancel();
    const signal = controller.signal;
    try {
      let url = destination(value);
      const origin = url.origin;
      for (let hop = 0; ; hop++) {
        stopped(signal);
        const addresses = await guarded(resolve(url.hostname), signal);
        stopped(signal);
        if (!Array.isArray(addresses) || !addresses.length || addresses.length > 16 ||
          !addresses.every(a => a && a.family === isIP(a.address) && publicAddress(a.address))) fail('DESTINATION_BLOCKED');
        const result = await download(send, url, addresses[0], signal);
        stopped(signal);
        if (result.bytes) return metadata ? result : result.bytes;
        if (hop === 3) fail('REDIRECT_LIMIT');
        let next;
        try { next = destination(new URL(result.location, url).href); } catch { fail('REDIRECT_BLOCKED'); }
        if (next.origin !== origin) fail('REDIRECT_BLOCKED');
        url = next;
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw new FetchFailure(error instanceof FetchFailure && codes.has(error.message) ? error.message : 'FETCH_FAILED');
    } finally {
      clearTimeout(timer);
      caller?.removeEventListener('abort', cancel);
    }
  };
}

export const fetchSubscription = subscriptionFetcher();
