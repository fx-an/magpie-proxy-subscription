import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { publicAddress } from './fetch.mjs';
import { coreRelease } from './core-releases.mjs';

const redirects = new Set([301, 302, 303, 307, 308]);
const assetHosts = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const proxyNames = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'all_proxy'];
const codes = new Set(['CORE_DOWNLOAD_FAILED', 'CORE_DOWNLOAD_TIMEOUT', 'CORE_DOWNLOAD_CANCELLED',
  'CORE_DOWNLOAD_BLOCKED', 'INVALID_CORE_ARCHIVE']);
class DownloadError extends Error {}
const failure = code => new DownloadError(code);
function checkedURL(value, initial) {
  let url;
  try { url = new URL(value); } catch { throw failure('CORE_DOWNLOAD_BLOCKED'); }
  if (typeof value !== 'string' || value.length > 8192 || url.protocol !== 'https:' ||
      url.username || url.password || url.hash || url.port && url.port !== '443' ||
      !(url.href === initial || assetHosts.has(url.hostname) && url.pathname.startsWith('/github-production-release-asset/')))
    throw failure('CORE_DOWNLOAD_BLOCKED');
  return url;
}
function cancellable(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}
function receive(send, url, address, expectedSize, signal) {
  return new Promise((resolve, reject) => {
    let req, response, settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true; signal.removeEventListener('abort', abort);
      if (error) { response?.destroy(); req?.destroy(); reject(error); }
      else resolve(result);
    };
    const abort = () => finish(signal.reason);
    try {
      if (signal.aborted) { finish(signal.reason); return; }
      req = send({
        hostname: address.address, family: address.family, port: 443,
        servername: url.hostname, path: url.pathname + url.search,
        method: 'GET', agent: false, rejectUnauthorized: true, maxHeaderSize: 16384,
        headers: { Host: url.host, Accept: 'application/octet-stream', 'Accept-Encoding': 'identity',
          'User-Agent': 'magpie-proxy-subscription/0.1.0' },
      }, incoming => {
        response = incoming;
        response.on('error', () => finish(failure('CORE_DOWNLOAD_FAILED')));
        if (settled) { response.destroy(); return; }
        if (redirects.has(response.statusCode)) {
          const locations = response.rawHeaders.filter((name, index) => index % 2 === 0 && name.toLowerCase() === 'location');
          const location = response.headers.location;
          if (locations.length !== 1 || typeof location !== 'string' || location.length > 8192)
            return finish(failure('CORE_DOWNLOAD_BLOCKED'));
          finish(null, { location }); response.destroy(); return;
        }
        if (response.statusCode !== 200) return finish(failure('CORE_DOWNLOAD_FAILED'));
        if (response.headers['content-encoding'] !== undefined &&
            response.headers['content-encoding'].toLowerCase() !== 'identity')
          return finish(failure('INVALID_CORE_ARCHIVE'));
        const size = response.headers['content-length'];
        if (size !== undefined && (!/^\d+$/.test(size) || Number(size) !== expectedSize))
          return finish(failure('INVALID_CORE_ARCHIVE'));
        const chunks = [];
        let bytes = 0;
        response.on('data', chunk => {
          if (settled) return;
          bytes += chunk.length;
          if (bytes > expectedSize) { finish(failure('INVALID_CORE_ARCHIVE')); return; }
          chunks.push(chunk);
        });
        response.on('aborted', () => finish(failure('CORE_DOWNLOAD_FAILED')));
        response.on('end', () => {
          if (!response.complete || bytes !== expectedSize) finish(failure('INVALID_CORE_ARCHIVE'));
          else finish(null, { bytes: Buffer.concat(chunks, bytes) });
        });
      });
      req.on('error', () => finish(failure('CORE_DOWNLOAD_FAILED')));
      signal.addEventListener('abort', abort, { once: true });
      req.end();
      if (signal.aborted) abort();
    } catch { finish(failure('CORE_DOWNLOAD_FAILED')); }
  });
}
async function receiveWithRuntime(fetcher, url, expectedSize, signal) {
  // Bun's standard fetch follows the host's existing proxy environment. Keep
  // proxy credentials inside the runtime, never copy them from logs or a page.
  const response = await cancellable(fetcher(url.href, {
    method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store', signal,
    tls: { rejectUnauthorized: true },
    headers: { Accept: 'application/octet-stream', 'Accept-Encoding': 'identity',
      'User-Agent': 'magpie-proxy-subscription/0.1.0' },
  }), signal);
  let reader;
  try {
    let headerSize = 0;
    for (const [key, value] of response.headers) headerSize += Buffer.byteLength(key + value);
    if (headerSize > 16384 || response.redirected) throw failure('CORE_DOWNLOAD_BLOCKED');
    if (redirects.has(response.status)) {
      const location = response.headers.get('location');
      if (!location || location.length > 8192) throw failure('CORE_DOWNLOAD_BLOCKED');
      return { location };
    }
    if (response.status !== 200) throw failure('CORE_DOWNLOAD_FAILED');
    const encoding = response.headers.get('content-encoding'), size = response.headers.get('content-length');
    if (encoding !== null && encoding.toLowerCase() !== 'identity' ||
        size !== null && (!/^\d+$/.test(size) || Number(size) !== expectedSize) || !response.body)
      throw failure('INVALID_CORE_ARCHIVE');
    const chunks = [];
    let bytes = 0;
    reader = response.body.getReader();
    for (;;) {
      const next = await cancellable(reader.read(), signal);
      if (next.done) break;
      bytes += next.value.length;
      if (bytes > expectedSize) throw failure('INVALID_CORE_ARCHIVE');
      chunks.push(Buffer.from(next.value));
    }
    if (bytes !== expectedSize) throw failure('INVALID_CORE_ARCHIVE');
    return { bytes: Buffer.concat(chunks, bytes) };
  } finally {
    if (reader) await reader.cancel().catch(() => {});
    else await response.body?.cancel().catch(() => {});
  }
}

// The release and transport are trusted backend dependencies. Page input cannot
// supply a URL, version, proxy, timeout, checksum or destination policy.
export function coreDownloader({ resolve = host => lookup(host, { all: true, verbatim: true }), send = request, fetcher } = {}) {
  return async function download(release = coreRelease(), { signal: caller, timeoutMs = 180000 } = {}) {
    const archive = release?.archive;
    if (!archive || !Number.isSafeInteger(archive.size) || archive.size < 1 || archive.size > 32 * 1024 * 1024 ||
        !/^[a-f0-9]{64}$/.test(archive.sha256) ||
        archive.url !== `https://github.com/MetaCubeX/mihomo/releases/download/v${release.version}/${archive.name}` ||
        !/^\d+\.\d+\.\d+$/.test(release.version) || !/^mihomo-[a-z0-9.-]+\.(gz|zip)$/.test(archive.name))
      throw failure('CORE_DOWNLOAD_BLOCKED');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 180000 ||
        caller !== undefined && !(caller instanceof AbortSignal)) throw new Error('INVALID_DOWNLOAD_OPTIONS');
    const controller = new AbortController();
    const cancel = () => controller.abort(failure('CORE_DOWNLOAD_CANCELLED'));
    const timer = setTimeout(() => controller.abort(failure('CORE_DOWNLOAD_TIMEOUT')), timeoutMs);
    caller?.addEventListener('abort', cancel, { once: true });
    if (caller?.aborted) cancel();
    const signal = controller.signal;
    try {
      let url = checkedURL(archive.url, archive.url);
      for (let hop = 0; ; hop++) {
        if (signal.aborted) throw signal.reason;
        const addresses = await cancellable(resolve(url.hostname), signal);
        if (signal.aborted) throw signal.reason;
        if (!Array.isArray(addresses) || !addresses.length || addresses.length > 16 ||
            !addresses.every(value => value && value.family === isIP(value.address) && publicAddress(value.address)))
          throw failure('CORE_DOWNLOAD_BLOCKED');
        // Magpie keeps its proxy in MAGPIE_*_PROXY and wraps global fetch.
        // Inspect presence only and let that wrapper retain all proxy handling.
        const inheritedProxy = typeof Bun === 'object' && send === request &&
          proxyNames.some(name => Boolean(process.env[name] || process.env[`MAGPIE_${name}`]));
        const runtimeFetch = fetcher ?? (inheritedProxy ? globalThis.fetch : undefined);
        const result = runtimeFetch ? await receiveWithRuntime(runtimeFetch, url, archive.size, signal)
          : await receive(send, url, addresses[0], archive.size, signal);
        if (signal.aborted) throw signal.reason;
        if (result.bytes) {
          if (createHash('sha256').update(result.bytes).digest('hex') !== archive.sha256)
            throw failure('INVALID_CORE_ARCHIVE');
          return result.bytes;
        }
        if (hop === 3) throw failure('CORE_DOWNLOAD_BLOCKED');
        url = checkedURL(new URL(result.location, url).href, archive.url);
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw failure(error instanceof DownloadError && codes.has(error.message) ? error.message : 'CORE_DOWNLOAD_FAILED');
    } finally {
      clearTimeout(timer); caller?.removeEventListener('abort', cancel);
    }
  };
}
export const downloadCoreArchive = coreDownloader();
