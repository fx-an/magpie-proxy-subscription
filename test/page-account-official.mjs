// Explicit installed macOS acceptance. Only fresh configuration, random
// experiment-owned credentials and loopback traffic are permitted.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { createLocalAccountConnection, parseGatewayKeyListing } from '../plugin/src/page-account-connection.mjs';
import { createPageAuthorization } from '../plugin/src/page-authorization.mjs';
import { authorizationKeys } from '../plugin/src/page-auth-store.mjs';

assert.equal(process.platform, 'darwin');
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const [binary, mode, suppliedWork] = process.argv.slice(2);
assert(binary?.startsWith('/') && ['--system', '--synthetic', '--child-system', '--child-synthetic'].includes(mode));
const system = mode.endsWith('system'), childMode = mode.startsWith('--child');
if (!childMode) {
  const work = temporaryPrivateDirectory(join(repo, 'runtime'), 'account-official-');
  for (const name of ['home', 'config', 'config/magpie', 'cache', 'data', 'state']) mkdirSync(join(work, name), { mode: 0o700 });
  const sandbox = join(work, 'isolation.sb'), realHome = homedir();
  writeFileSync(sandbox, `(version 1)
(allow default)
(deny file-read* file-write* (subpath ${JSON.stringify(realHome)}))
(allow file-read-metadata (subpath ${JSON.stringify(realHome)}))
(allow file-read* (subpath ${JSON.stringify(repo)}))
(allow file-read* file-write* (subpath ${JSON.stringify(work)}))
${system ? `(allow file-read* file-write* (subpath ${JSON.stringify(join(realHome, 'Library/Keychains'))}))
(allow file-read* (literal ${JSON.stringify(join(realHome, 'Library/Preferences/com.apple.security.plist'))}))` : ''}
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
`, { mode: 0o600 });
  const env = {
    PATH: `${join(repo, '.tools/bun-1.4.2')}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: system ? realHome : join(work, 'home'), XDG_CONFIG_HOME: join(work, 'config'), XDG_CACHE_HOME: join(work, 'cache'),
    XDG_DATA_HOME: join(work, 'data'), XDG_STATE_HOME: join(work, 'state'), TMPDIR: work,
    MAGPIE_NO_ACCOUNTS: '1', MAGPIE_NO_KEYCHAIN: '1', MAGPIE_BUN: process.execPath,
    CODEX_HOME: join(work, 'home/.codex'), CLAUDE_CONFIG_DIR: join(work, 'home/.claude'),
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9',
    NO_PROXY: '127.0.0.1,localhost,::1', BUN_INSTALL_AUTO: 'disable', DO_NOT_TRACK: '1',
  };
  execFileSync('/usr/bin/sandbox-exec', ['-f', sandbox, process.execPath, fileURLToPath(import.meta.url),
    binary, system ? '--child-system' : '--child-synthetic', work], { env, cwd: work, stdio: 'inherit', timeout: 150000 });
  console.log(`PROOF ${join(work, 'proof.json')}`);
} else {
  const work = suppliedWork, config = join(work, 'config/magpie');
  assert(work?.startsWith(join(repo, 'runtime/account-official-')));
  writeFileSync(join(config, 'settings.json'), JSON.stringify({
    noAutoUpdate: true, noAutoDownload: true, noAccountDiscovery: true, gatewayMode: 'on',
  }), { mode: 0o600 });
  writeFileSync(join(config, 'plugins.json'), '{"plugins":[]}', { mode: 0o600 });
  const port = async () => {
    const server = createServer();
    await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolveListen); });
    const value = server.address().port; await new Promise(resolveClose => server.close(resolveClose)); return value;
  };
  const gatewayPort = await port(), webPort = await port();
  const env = { ...process.env, MAGPIE_ADDR: `127.0.0.1:${gatewayPort}`, MAGPIE_EXE: binary };
  const cli = args => execFileSync(binary, args, { env, cwd: config, encoding: 'utf8', timeout: 30000 });
  const version = cli(['--version']).trim();
  const original = parseGatewayKeyListing(cli(['gateway-key', 'list'])).map(row => row.id).sort();
  assert.deepEqual(original, []);
  const logs = [];
  const child = spawn(binary, ['web', '--addr', `127.0.0.1:${webPort}`, '--no-open', '--gateway'],
    { env, cwd: config, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', data => logs.push(data.toString())); child.stderr.on('data', data => logs.push(data.toString()));
  const pause = ms => new Promise(resolvePause => setTimeout(resolvePause, ms));
  const keys = new Map(), owned = new Set(), handles = [], checks = [];
  const realProvider = authorizationKeys();
  const provider = system ? {
    read: name => realProvider.read(name),
    async create(name, key) { owned.add(name); await realProvider.create(name, key); },
  } : {
    async read(name) { return keys.has(name) ? Buffer.from(keys.get(name)) : null; },
    async create(name, key) { assert(!keys.has(name)); keys.set(name, Buffer.from(key)); },
  };
  const root = join(work, 'authorization-root'); mkdirSync(root, { mode: 0o700 });
  const connector = createLocalAccountConnection({ binary, address: env.MAGPIE_ADDR, configDirectory: config, env });
  const open = () => { const value = createPageAuthorization({ root, provider, accountConnector: connector, canDisconnectAccounts: async () => true }); handles.push(value); return value; };
  const record = message => { checks.push(message); console.log(`PASS ${message}`); };
  let primary;
  try {
    for (let n = 0; ; n++) {
      assert(child.exitCode === null, 'official Magpie exited');
      try {
        const res = await fetch(`http://127.0.0.1:${gatewayPort}/v1/models`, { signal: AbortSignal.timeout(500) });
        await res.body?.cancel(); break;
      } catch { if (n >= 100) throw new Error('OFFICIAL_GATEWAY_START_FAILED'); await pause(100); }
    }
    const auth = open(), password = 'synthetic-official-password-482193';
    await auth.initialize(auth.issueSetup().code, password);
    const session = await auth.login(password, 'embedded');
    assert.equal((await auth.connectAccounts(session.id, password)).connected, true);
    record('official CLI creates one dedicated key with models none, mcp none and local admin verified by the running gateway');
    const rows = parseGatewayKeyListing(cli(['gateway-key', 'list']));
    assert.equal(rows.length, 1); assert.match(rows[0].name, /^mps-subscription-/);
    const credential = await auth.accountCredentials(session.id);
    assert.equal(credential.baseUrl, `http://127.0.0.1:${gatewayPort}`);
    await auth.close();
    const reopened = open(), next = await reopened.login(password, 'embedded');
    assert.equal((await reopened.accountCredentials(next.id)).adminKey, credential.adminKey);
    record('reopened authorization store preserves the same dedicated key and authenticates against the official gateway');
    if (system) {
      const ref = readFileSync(join(root, 'authorization/key.ref'), 'utf8');
      const output = execFileSync(process.execPath, ['-e', `
        import assert from 'node:assert/strict';
        import {authorizationKeys} from ${JSON.stringify(new URL('../plugin/src/page-auth-store.mjs', import.meta.url).href)};
        const key = await authorizationKeys().read(${JSON.stringify(ref)});
        assert.equal(key?.length, 32); key.fill(0); console.log('reopened');
      `], { env, cwd: config, encoding: 'utf8', timeout: 30000 });
      assert.equal(output.trim(), 'reopened');
      record('a new Bun process retrieves only this experiment-owned authorization key from the real system credential store');
    }
    await reopened.disconnectAccounts(next.id, password);
    assert.deepEqual(parseGatewayKeyListing(cli(['gateway-key', 'list'])).map(row => row.id).sort(), original);
    record('disconnect removes exactly the dedicated key and official CLI readback confirms its absence');
  } catch (error) { primary = error; }
  finally {
    for (const handle of handles) await handle.close();
    // Keep uncertain key intent and private config for recovery on failure.
    child.kill('SIGINT');
    await Promise.race([new Promise(resolveExit => child.once('exit', resolveExit)), pause(5000)]);
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await new Promise(resolveExit => child.once('exit', resolveExit)); }
    if (system && !primary) for (const name of owned) {
      await Bun.secrets.delete({ service: 'magpie-proxy-subscription.authorization.v1', name });
      assert.equal(await realProvider.read(name), null);
    }
    if (system && !primary) record('the experiment-owned system credential was deleted and absence verified');
    writeFileSync(join(work, 'magpie.log'), logs.join(''), { mode: 0o600 });
    writeFileSync(join(work, 'proof.json'), JSON.stringify({ version, bun: Bun.version, systemCredentials: system,
      realAccounts: false, publicNetwork: false, checks, passed: !primary }, null, 2), { mode: 0o600 });
  }
  if (primary) throw primary;
}
