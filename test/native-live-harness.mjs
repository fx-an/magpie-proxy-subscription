// Explicit rehearsal of the native --live path against a synthetic local API.
// Requires the installed macOS binary, touches no real Magpie account.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, unlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [binary] = process.argv.slice(2);
assert(binary?.startsWith('/') && process.argv.length === 3);
const root = realpathSync(mkdtempSync(join(tmpdir(), 'mps-native-live-harness-')));
const key = 'synthetic-native-live-administration-key';
const target = 'native-live-harness@example.invalid';
const keyFile = join(root, 'admin.key');
writeFileSync(keyFile, key, { mode: 0o600 });
let state = { id: 'codex', name: 'ChatGPT', chosen: [], accountProxies: {},
  account: { agent: 'codex', logins: [{ user: target, agent: 'codex', on: true, active: true }] } };
const original = structuredClone(state);
let writes = 0;
const server = createServer(async (request, response) => {
  response.setHeader('Content-Type', 'application/json');
  if (request.headers.authorization !== `Bearer ${key}`) {
    response.writeHead(401); response.end('{}'); return;
  }
  if (request.method === 'POST') {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    state = { ...state, ...JSON.parse(Buffer.concat(chunks).toString()) };
    writes++;
  }
  response.end(JSON.stringify({ providers: [state] }));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const child = spawn(process.execPath, [
    fileURLToPath(new URL('./page-installed-accounts.mjs', import.meta.url)),
    binary, '--live', `http://127.0.0.1:${server.address().port}`, keyFile, target,
  ], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { text += chunk; });
  const [code] = await once(child, 'close');
  console.log(text);
  assert.equal(code, 0, 'synthetic native live-path rehearsal failed');
  assert.equal(writes, 2);
  assert.deepEqual(state, original);
  console.log('PASS native live-path rehearsal performs two synthetic saves and restores the complete original state');
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  unlinkSync(keyFile);
}
