// Explicit macOS stock-application probe. All identities and credentials are
// synthetic. It uses a fresh HOME and normal Web authentication, leaves the
// gateway management key list empty and blocks non-loopback outbound traffic.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync,
  openSync, closeSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { dirname, join } from 'node:path';

assert.equal(process.platform, 'darwin', 'this explicit sandbox probe is macOS-only');
const binary = realpathSync(process.argv[2] ?? '');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'mps-save-isolated-')));
const home = join(root, 'home'), configBase = join(root, 'config'), config = join(configBase, 'magpie');
const save = (path, value) => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
};
const reservePort = async () => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
};
const webPort = await reservePort(), gatewayPort = await reservePort();
const webKey = randomBytes(24).toString('base64url');
const user = 'isolated-save@example.invalid';
const syntheticToken = data => `e30.${Buffer.from(JSON.stringify(data)).toString('base64url')}.synthetic`;
const auth = { auth_mode: 'chatgpt', tokens: {
  id_token: syntheticToken({ email: user, 'https://api.openai.com/auth': {
    chatgpt_plan_type: 'plus', chatgpt_account_id: 'isolated-save-account',
  } }),
  access_token: syntheticToken({ exp: Math.floor(Date.now() / 1000) + 86400, sub: 'isolated-save' }),
  refresh_token: 'synthetic-refresh-token', account_id: 'isolated-save-account',
} };
save(join(home, '.codex', 'auth.json'), auth);
save(join(config, 'logins.json'), [{
  agent: 'codex', user, plan: 'plus', on: true, seen: new Date().toISOString(), auth,
}]);
save(join(config, 'settings.json'), {
  noAutoUpdate: true, noAutoDownload: true, gatewayMode: 'on',
});
save(join(config, 'providers.json'), {
  providers: [{ id: 'codex', name: '', key: '' }], nativeFetchCarried: true,
});
const sandbox = join(root, 'probe.sb');
writeFileSync(sandbox, `(version 1)
(allow default)
(deny file-read* file-write* (subpath ${JSON.stringify(homedir())}))
(allow file-read-metadata (subpath ${JSON.stringify(homedir())}))
(allow file-read* (literal ${JSON.stringify(binary)}))
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
`, { mode: 0o600 });
const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, TMPDIR: root,
  XDG_CONFIG_HOME: configBase, XDG_CACHE_HOME: join(root, 'cache'),
  XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'),
  CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
  MAGPIE_NO_KEYCHAIN: '1', MAGPIE_WEB_KEY: webKey,
  MAGPIE_ADDR: `127.0.0.1:${gatewayPort}`, DO_NOT_TRACK: '1',
  HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9',
  ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost,::1',
};
const version = execFileSync(binary, ['--version'], { env, encoding: 'utf8' }).trim();
const log = openSync(join(root, 'magpie.log'), 'a', 0o600);
const child = spawn('/usr/bin/sandbox-exec', ['-f', sandbox, binary, 'web',
  '--addr', `127.0.0.1:${webPort}`, '--no-open', '--gateway'], {
  env, cwd: root, stdio: ['ignore', log, log],
});
const exited = once(child, 'exit');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const base = `http://127.0.0.1:${webPort}`;
const proof = { version, root, mode: 'synthetic-isolated-web-handler', checks: [], results: [] };
let cookie;
async function request(path, body) {
  const response = await fetch(`${base}${path}`, {
    redirect: 'error', signal: AbortSignal.timeout(20000), method: body ? 'POST' : 'GET',
    headers: { Cookie: cookie, Origin: base, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, value: await response.json() };
}
function stored() { return JSON.parse(readFileSync(join(config, 'providers.json'), 'utf8')); }
const comparable = value => {
  const copy = structuredClone(value);
  for (const row of copy.providers) { delete row.accountProxies; delete row.edited; }
  return copy;
};
try {
  for (let attempt = 0; attempt < 150 && !cookie; attempt++) {
    assert.equal(child.exitCode, null, 'isolated application exited before startup');
    try {
      const response = await fetch(`${base}/?k=${webKey}`, {
        redirect: 'manual', signal: AbortSignal.timeout(1000),
      });
      cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
      await response.body?.cancel();
    } catch {}
    if (!cookie) await pause(200);
  }
  assert(cookie, 'isolated Web login did not complete');
  proof.checks.push('normal Web authentication in isolated configuration');
  const before = await request('/api/providers');
  assert.equal(before.status, 200);
  const codex = before.value.providers.find(row => row.id === 'codex');
  assert(codex?.account?.logins?.some(login => login.user === user), 'synthetic identity missing');
  proof.checks.push('only synthetic Codex identity is available');
  const baseline = stored();
  for (const [action, map] of [
    ['bind', { [user]: `http://magpie:${'a'.repeat(43)}@127.0.0.1:29111` }],
    ['restore', {}],
  ]) {
    const result = await request('/api/provider/save', { id: 'codex', accountProxies: map });
    proof.results.push({ action, status: result.status,
      error: typeof result.value.error === 'string' ? result.value.error.slice(0, 1000) : null });
    const after = await request('/api/providers');
    const saved = after.value.providers.find(row => row.id === 'codex');
    assert.equal(after.status, 200);
    assert.deepEqual(saved.accountProxies ?? {}, map);
    assert.deepEqual(comparable(stored()), comparable(baseline));
    proof.checks.push(`${action} readback and non-target stored settings preserved`);
  }
  console.log(JSON.stringify(proof, null, 2));
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGINT');
    const graceful = await Promise.race([exited.then(() => true), pause(5000).then(() => false)]);
    if (!graceful) { child.kill('SIGKILL'); await exited; }
  }
  closeSync(log);
  writeFileSync(join(root, 'proof.json'), JSON.stringify(proof, null, 2), { mode: 0o600 });
}
