// Throwaway browser fixture, NOT Magpie. Bootstrap is deliberately synthetic.
// Run locally, visit the printed URL, then stop the managed job. No dependencies.
import http from 'node:http';
import { once } from 'node:events';
import { makeControlToken, startControlService } from './runtime/control.mjs';
import { FakeRuntime } from './runtime/runtime.mjs';

const token = makeControlToken();
const adminKey = `synthetic-browser-admin-${makeControlToken()}`;
const seen = [];
const upstream = http.createServer((req, res) => {
  seen.push({ origin: req.headers.origin ?? null, path: req.url,
    backendKey: req.headers.authorization === `Bearer ${adminKey}` });
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ providers: [{ id: 'fake', name: 'Synthetic',
    secret: adminKey, accounts: [{ id: 'fake-account', label: 'Synthetic account' }] }] }));
});
upstream.listen(0, '127.0.0.1');
await once(upstream, 'listening');
const settings = { controlToken: token, adminKey,
  adminBaseURL: `http://127.0.0.1:${upstream.address().port}/` };
const strict = await startControlService({ ...settings, runtime: new FakeRuntime() });
const opaque = await startControlService({ ...settings, runtime: new FakeRuntime(), allowOpaquePage: true });

const frameScript = [
  'const results = {};',
  `const token = ${JSON.stringify(token)};`,
  `const opaque = ${JSON.stringify(opaque.url)};`,
  `const strict = ${JSON.stringify(strict.url)};`,
  'async function ask(base, path, credential = token, method = "GET") {',
  '  const headers = { Authorization: `Bearer ${credential}` };',
  '  const options = { method, headers, signal: AbortSignal.timeout(2500) };',
  '  if (method === "POST") { headers["Content-Type"] = "application/json"; options.body = JSON.stringify({ confirm: true }); }',
  '  const response = await fetch(base + path, options);',
  '  if (!response.ok) throw new Error("HTTP refused");',
  '  return response.json();',
  '}',
  'try {',
  '  results.opaqueOrigin = location.origin === "null";',
  // location.origin reflects URL origin, not a sandbox document's effective
  // security origin. The parent independently verifies the message event origin.
  '  results.initiallyStopped = !(await ask(opaque, "/status")).running;',
  '  try { await ask(strict, "/status"); results.strictBlocked = false; } catch { results.strictBlocked = true; }',
  '  try { await ask(opaque, "/status", "wrong"); results.wrongTokenBlocked = false; } catch { results.wrongTokenBlocked = true; }',
  '  const accounts = await ask(opaque, "/accounts");',
  '  results.filteredAccountDTO = accounts.providers[0].accounts[0].id === "fake-account" && !JSON.stringify(accounts).includes("synthetic-browser-admin");',
  '  results.startWorked = (await ask(opaque, "/runtime/start", token, "POST")).running === true;',
  '  results.stopWorked = (await ask(opaque, "/runtime/stop", token, "POST")).running === false;',
  '} catch (error) { results.failed = error.name; }',
  'parent.postMessage({ protocol: "p0-opaque-results", results }, "*");',
].join('\n');

const parentScript = [
  'window.p0Result = null;',
  'addEventListener("message", async event => {',
  '  if (event.source !== document.querySelector("iframe").contentWindow || event.data?.protocol !== "p0-opaque-results") return;',
  '  const results = event.data.results;',
  '  results.opaqueOrigin = event.origin === "null";',
  '  try {',
  `    await fetch(${JSON.stringify(opaque.url + '/status')}, { headers: { Authorization: ${JSON.stringify('Bearer ' + token)} }, signal: AbortSignal.timeout(2500) });`,
  '    results.ordinaryOriginBlocked = false;',
  '  } catch { results.ordinaryOriginBlocked = true; }',
  '  window.p0Result = results;',
  '  document.querySelector("pre").textContent = JSON.stringify(results, null, 2);',
  '  document.querySelector("h1").textContent = "Opaque-origin experiment complete";',
  '});',
].join('\n');

const page = http.createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.url === '/metrics') {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ requests: seen, running: opaque.server.listening }));
    return;
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (req.url === '/frame') {
    res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'unsafe-inline'; connect-src ${strict.url} ${opaque.url}`);
    res.end(`<!doctype html><meta charset="utf-8"><script type="module">${frameScript}</script><p>Synthetic frame</p>`);
  } else if (req.url === '/') {
    res.setHeader('Content-Security-Policy', `default-src 'none'; frame-src 'self'; script-src 'unsafe-inline'; connect-src ${opaque.url}`);
    res.end(`<!doctype html><meta charset="utf-8"><h1>Opaque-origin experiment</h1><p>Not Magpie. Synthetic bootstrap, accounts and core only.</p><pre>Waiting…</pre><script>${parentScript}</script><iframe sandbox="allow-scripts" src="/frame"></iframe>`);
  } else {
    res.statusCode = 404; res.end('Not found');
  }
});
page.listen(0, '127.0.0.1');
await once(page, 'listening');
console.log(`Synthetic browser fixture: http://127.0.0.1:${page.address().port}/`);

let closing;
async function close() {
  if (closing) return closing;
  closing = (async () => {
    clearTimeout(expiry);
    await opaque.close(); await strict.close();
    for (const server of [page, upstream]) {
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    }
  })();
  return closing;
}
const expiry = setTimeout(() => close().catch(() => { process.exitCode = 1; }), 180_000);
process.once('SIGTERM', () => close().catch(() => { process.exitCode = 1; }));
process.once('SIGINT', () => close().catch(() => { process.exitCode = 1; }));
