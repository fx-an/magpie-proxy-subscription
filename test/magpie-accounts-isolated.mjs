// Explicit stock-application account matrix. Every identity and credential is
// synthetic, configuration is temporary and OS policy blocks public traffic.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import http from 'node:http';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, readFileSync,
  openSync, closeSync, unlinkSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMagpieAdmin } from '../plugin/src/magpie-admin.mjs';

assert.equal(process.platform, 'darwin');
const [binary] = process.argv.slice(2);
assert(binary?.startsWith('/') && process.argv.length === 3);
const root = realpathSync(mkdtempSync(join(tmpdir(), 'mps-account-matrix-')));
const repo = fileURLToPath(new URL('..', import.meta.url));
const home = join(root, 'home'), configBase = join(root, 'config'), config = join(configBase, 'magpie');
for (const path of [home, configBase, config, join(home, '.codex'), join(home, '.claude')])
  mkdirSync(path, { mode: 0o700 });
const save = (path, data) => writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
const future = new Date(Date.now() + 86400000);
const user = agent => `matrix-${agent}@example.invalid`;
const jwt = data => `e30.${Buffer.from(JSON.stringify(data)).toString('base64url')}.synthetic`;
const codex = { auth_mode: 'chatgpt', tokens: {
  id_token: jwt({ email: user('codex'), 'https://api.openai.com/auth': {
    chatgpt_plan_type: 'plus', chatgpt_account_id: 'synthetic-matrix',
  } }), access_token: jwt({ exp: Math.floor(future.getTime() / 1000), sub: 'synthetic-matrix' }),
  refresh_token: 'synthetic-codex-refresh', account_id: 'synthetic-matrix',
} };
const claude = { claudeAiOauth: { accessToken: 'synthetic-claude-access',
  refreshToken: 'synthetic-claude-refresh', expiresAt: future.getTime(), subscriptionType: 'pro' } };
const claudeProfile = { emailAddress: user('claude'), accountUuid: 'synthetic-claude-account' };
save(join(home, '.codex/auth.json'), codex);
save(join(home, '.claude/.credentials.json'), claude);
save(join(home, '.claude.json'), { oauthAccount: claudeProfile });
const login = (agent, auth, extra = {}) => ({
  agent, user: user(agent), on: true, plan: 'synthetic', seen: new Date().toISOString(), auth, ...extra,
});
save(join(config, 'logins.json'), [
  login('codex', codex), login('claude', claude, { profile: claudeProfile }),
  login('gemini', { refresh_token: 'synthetic-gemini-refresh' }, { project: 'synthetic-project' }),
  login('copilot', { oauth_token: 'synthetic-copilot-token' }),
  login('chatgpt-api', { clientId: 'synthetic-chatgpt-client', hostId: 'urn:uuid:synthetic-host',
    sub: 'synthetic-subject', email: user('chatgpt-api'), access: 'synthetic-chatgpt-access',
    refresh: 'synthetic-chatgpt-refresh', expires: future.toISOString() }),
]);
save(join(config, 'settings.json'), { noAutoUpdate: true, noAutoDownload: true, gatewayMode: 'on' });
const plugin = join(root, 'matrix-plugin.mjs');
writeFileSync(plugin, `export default async()=>({
  config(config){config.provider??={};config.provider['matrix-plugin']={
    name:'Synthetic matrix plugin',models:{'synthetic-model':{name:'Synthetic model'}}};},
  auth:{provider:'matrix-plugin',methods:[{type:'oauth',label:'Synthetic OAuth'},{type:'api',label:'Synthetic API'}]},
  provider:{id:'matrix-plugin',models:async provider=>provider.models}
});`, { mode: 0o600 });
save(join(config, 'plugins.json'), { plugins: [{ spec: plugin }] });
save(join(config, 'plugin-auth.json'), {
  'matrix-plugin': { type: 'oauth', accountId: user('plugin-oauth'), access: 'synthetic-plugin-access',
    refresh: 'synthetic-plugin-refresh', expires: future.getTime() },
  'matrix-plugin#1': { type: 'api', accountId: user('plugin-api'), key: 'synthetic-plugin-api-key' },
});
save(join(config, 'providers.json'), { nativeFetchCarried: true, providers: [
  ...['codex', 'claude', 'gemini', 'copilot', 'chatgpt-api'].map(id => ({
    id, name: '', key: '', off: true, maxRPM: 17, maxConcurrency: 2,
    pinUpstream: true, unredacted: true, countFree: true, billing: 'payg', unlisted: true,
    proxy: 'http://127.0.0.1:9',
    ...(id === 'claude' ? { isolated: true } : {}),
  })),
  { id: 'synthetic-custom-keys', name: 'Matrix custom API', chat: 'http://127.0.0.1:9/v1',
    key: 'synthetic-first-key', keys: [{ key: 'synthetic-second-key' }], off: true },
  { id: 'synthetic-preset-keys', name: 'OpenRouter', preset: 'openrouter',
    chat: 'https://openrouter.ai/api/v1', decide: 'https://openrouter.ai/api/v1',
    icon: 'openrouter', catalog: 'openrouter', keysUrl: 'https://openrouter.ai/keys',
    website: 'https://openrouter.ai', key: 'synthetic-preset-first',
    keys: [{ key: 'synthetic-preset-second' }], off: true },
  { id: 'matrix-plugin', name: '', key: '', off: true, pinUpstream: true,
    unredacted: true, countFree: true, billing: 'payg', maxRPM: 17 },
] });
const server = createServer();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const key = randomBytes(32).toString('base64url');
const keyFile = join(root, 'admin.key');
writeFileSync(keyFile, key, { mode: 0o600 });
const sandbox = join(root, 'isolation.sb');
writeFileSync(sandbox, `(version 1)
(allow default)
(deny file-read* file-write* (subpath ${JSON.stringify(homedir())}))
(allow file-read-metadata (subpath ${JSON.stringify(homedir())}))
(allow file-read* (literal ${JSON.stringify(binary)}))
(allow file-read* (subpath ${JSON.stringify(repo)}))
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
`, { mode: 0o600 });
const env = { PATH: `${join(repo, '.tools/bun-1.4.2')}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, TMPDIR: root,
  XDG_CONFIG_HOME: configBase, XDG_CACHE_HOME: join(root, 'cache'),
  XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'),
  CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
  MAGPIE_NO_KEYCHAIN: '1', MAGPIE_ADDR: `127.0.0.1:${port}`, DO_NOT_TRACK: '1',
  MAGPIE_BUN: join(repo, '.tools/bun-1.4.2/bun'),
  HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9',
  ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost,::1',
};
const cli = (...args) => execFileSync('/usr/bin/sandbox-exec',
  ['-f', sandbox, binary, 'gateway-key', ...args],
  { env, encoding: 'utf8', timeout: 30000, ...(args[0] === 'add' ? { input: `${key}\n` } : {}) });
const stored = () => {
  const data = JSON.parse(readFileSync(join(config, 'providers.json'), 'utf8'));
  for (const row of data.providers) delete row.edited;
  return data;
};
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const listProviders = () => new Promise((resolve, reject) => {
  const request = http.get(`http://127.0.0.1:${port}/v1/magpie/admin/providers`, {
    headers: { Authorization: `Bearer ${key}` }, timeout: 1000,
  }, response => {
    let body = '';
    response.on('data', chunk => { body += chunk; });
    response.on('error', reject);
    response.on('end', () => {
      try {
        assert.equal(response.statusCode, 200);
        resolve(JSON.parse(body));
      } catch (error) { reject(error); }
    });
  });
  request.on('timeout', () => request.destroy(new Error('timeout')));
  request.on('error', reject);
});
let child, log, id;
const proof = { root, checks: [], mode: 'official-application-synthetic-account-matrix' };
console.log(`Official account matrix ${root}`);
try {
  cli('add', 'synthetic-account-matrix', '--key', '-');
  id = JSON.parse(readFileSync(join(config, 'caller-keys.json'), 'utf8'))
    .find(row => row.name === 'synthetic-account-matrix').id;
  cli('admin', id, 'local');
  proof.version = execFileSync(binary, ['--version'], { env, encoding: 'utf8' }).trim();
  log = openSync(join(root, 'magpie.log'), 'a', 0o600);
  child = spawn('/usr/bin/sandbox-exec', ['-f', sandbox, binary, 'serve'],
    { env, cwd: root, stdio: ['ignore', log, log] });
  const admin = createMagpieAdmin({ baseUrl: `http://127.0.0.1:${port}`, adminKey: key });
  let listed;
  for (let i = 0; i < 150; i++) {
    assert.equal(child.exitCode, null, 'isolated application exited');
    try {
      listed = await listProviders();
      break;
    } catch {}
    await pause(100);
  }
  assert(listed?.providers, 'official Management API did not start');
  for (let i = 0; i < 150 && !listed.providers.some(row => row.id === 'matrix-plugin'); i++) {
    await pause(200);
    listed = await listProviders();
  }
  assert(listed.providers.some(row => row.id === 'matrix-plugin'), 'synthetic plugin discovery did not finish');
  // Only synthetic DTOs may be persisted for diagnosis in this isolated probe.
  save(join(root, 'public-synthetic.json'), listed);
  const targets = ['codex', 'claude', 'gemini', 'copilot', 'chatgpt-api',
    'synthetic-custom-keys', 'synthetic-preset-keys']
    .map(provider => ({ provider }));
  targets.push({ provider: 'matrix-plugin', target: user('plugin-oauth') },
    { provider: 'matrix-plugin', target: user('plugin-api') });
  for (const entry of targets) {
    const { provider } = entry;
    console.log(`Checking ${provider}`);
    const row = listed.providers.find(row => row.id === provider);
    assert(row, `synthetic provider missing ${provider}`);
    const target = entry.target ?? (row.keyList?.length ? row.keyList[1].id : user(provider));
    const before = await admin.observe(target, undefined, provider);
    const baseline = stored();
    const desired = { kind: 'proxy', value: `http://magpie:${'c'.repeat(43)}@127.0.0.1:29111` };
    const after = await admin.saveProxy(before, desired);
    assert.deepEqual(after.currentValue, desired);
    const changed = structuredClone(baseline);
    const persisted = changed.providers.find(row => row.id === provider);
    persisted.accountProxies = { ...(persisted.accountProxies ?? {}), [target.toLowerCase().trim()]: desired.value };
    assert.deepEqual(stored(), changed, `${provider} non-target persisted setting changed`);
    await admin.saveProxy(after, before.currentValue);
    assert.deepEqual((await admin.observe(target, undefined, provider)).currentValue, before.currentValue);
    assert.deepEqual(stored(), baseline, `${provider} persisted original not restored`);
    proof.checks.push(`${provider} official API bind and restore preserve complete non-target stored settings`);
    console.log(`PASS ${proof.checks.at(-1)}`);
  }
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGINT');
    if (!await Promise.race([exited.then(() => true), pause(5000).then(() => false)])) {
      child.kill('SIGKILL'); await exited;
    }
  }
  if (log !== undefined) closeSync(log);
  if (id) {
    cli('remove', id);
    assert.equal(JSON.parse(readFileSync(join(config, 'caller-keys.json'), 'utf8'))
      .some(row => row.id === id), false);
    proof.managementKeyRevoked = true;
  }
  unlinkSync(keyFile);
  save(join(root, 'proof.json'), proof);
  console.log(`Evidence ${join(root, 'proof.json')}`);
}
