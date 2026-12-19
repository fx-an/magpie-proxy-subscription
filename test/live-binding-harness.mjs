// Synthetic rehearsal of the explicit live acceptance script. No real account
// or Magpie instance participates. Its random test profile credential is
// created and deleted by the acceptance script.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';

const root = temporaryPrivateDirectory(tmpdir(), 'mps-live-harness-');
const key = 'synthetic-harness-administration-key';
const target = 'harness@example.invalid';
const keyFile = join(root, 'admin.key');
writeFileSync(keyFile, key, { mode: 0o600 });
let state = { id: 'codex', name: 'ChatGPT', chosen: [], accountProxies: {},
  account: { agent: 'codex', logins: [{ user: target, agent: 'codex', on: true, active: true }] } };
let writes = 0;
const server = createServer(async (request, response) => {
  response.setHeader('Content-Type', 'application/json');
  if (request.headers.authorization !== `Bearer ${key}`) {
    response.writeHead(401); response.end('{}'); return;
  }
  if (request.method === 'POST') {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const form = JSON.parse(Buffer.concat(chunks).toString());
    state = { ...state, ...form };
    if (!Object.keys(state.accountProxies).length) delete state.accountProxies;
    writes++;
  }
  response.end(JSON.stringify({ providers: [state] }));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./live-binding-validation.mjs', import.meta.url)),
    `http://127.0.0.1:${server.address().port}`, keyFile, target], {
    env: process.env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', chunk => { output += chunk; });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, output);
  assert.equal(writes, 2);
  assert.deepEqual(state.accountProxies ?? {}, {});
  assert.match(output, /"restored": true/);
  assert.match(output, /"testCredentialDeleted": true/);
  console.log('PASS synthetic rehearsal confirms two saves, original restoration and test credential deletion');
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
