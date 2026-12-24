// Explicit installed-Magpie CLI experiment. All package copies, settings and
// profile records live in a new temporary directory. No network is permitted.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync,
  writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPluginPackage } from '../scripts/package-plugin.mjs';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { openProfile } from '../plugin/index.mjs';

const ci = process.argv[3] === '--ci' && process.env.CI === 'true';
if (ci) {
  assert.equal(typeof Bun, 'object');
  assert(isAbsolute(process.env.MPS_MAGPIE_ASSET_ROOT ?? ''));
}
assert(process.platform === 'darwin' || ci, 'other platforms require disposable CI');
assert(process.argv.length === 3 || ci && process.argv.length === 4);
const binary = realpathSync(process.argv[2] ?? '');
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const root = temporaryPrivateDirectory(tmpdir(), 'mps-package-install-');
const home = join(root, 'home'), configBase = join(root, 'config'), config = join(configBase, 'magpie');
for (const path of [home, configBase, config]) mkdirSync(path, { mode: 0o700 });
writeFileSync(join(config, 'settings.json'), JSON.stringify({
  noAutoUpdate: true, noAutoDownload: true, noAccountDiscovery: true, gatewayMode: 'on',
}), { mode: 0o600 });
const sandbox = join(root, 'probe.sb');
writeFileSync(sandbox, `(version 1)
(allow default)
(deny file-read* file-write* (subpath ${JSON.stringify(homedir())}))
(allow file-read-metadata (subpath ${JSON.stringify(homedir())}))
(allow file-read* (subpath ${JSON.stringify(repo)}))
${ci ? `(allow file-read* (subpath ${JSON.stringify(process.env.MPS_MAGPIE_ASSET_ROOT)}))
(allow file-read* (literal ${JSON.stringify(process.execPath)}))` : ''}
(deny network-outbound)
`, { mode: 0o600 });
const env = { ...(ci ? process.env : {}),
  PATH: ci ? process.env.PATH : '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, TMPDIR: root,
  XDG_CONFIG_HOME: configBase, XDG_CACHE_HOME: join(root, 'cache'),
  XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'),
  CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
  MAGPIE_NO_ACCOUNTS: '1', MAGPIE_NO_KEYCHAIN: '1',
  MAGPIE_BUN: ci ? process.execPath : join(repo, '.tools/bun-1.4.2/bun'),
  DO_NOT_TRACK: '1', BUN_INSTALL_AUTO: 'disable',
  HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9',
  ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost,::1',
};
if (ci && process.platform === 'win32') Object.assign(env, {
  USERPROFILE: home, APPDATA: join(root, 'appdata'), LOCALAPPDATA: join(root, 'localappdata'),
  TEMP: root, TMP: root,
});
const invoke = (commandEnv, ...args) => process.platform === 'darwin'
  ? execFileSync('/usr/bin/sandbox-exec', ['-f', sandbox, binary, ...args], {
    env: commandEnv, cwd: root, encoding: 'utf8', timeout: 60000,
  }) : execFileSync(binary, args, { env: commandEnv, cwd: root, encoding: 'utf8', timeout: 120000 });
const cli = (...args) => invoke(env, ...args);
const proof = { version: cli('--version').trim(), root, checks: [] };
function record(check) { proof.checks.push(check); console.log(`PASS ${check}`); }
const unpack = (archive, directory) => {
  mkdirSync(directory, { mode: 0o700 });
  execFileSync(process.platform === 'win32' ? 'tar.exe' : '/usr/bin/tar',
    ['-xzf', archive, '-C', directory]);
  return join(directory, 'package');
};
const first = buildPluginPackage({ output: join(root, 'artifact-one') });
const firstManifest = JSON.parse(readFileSync(join(repo, 'plugin/package.json'), 'utf8'));
const nextVersion = firstManifest.version.replace(/\.(\d+)$/, (_, n) => `.${Number(n) + 1}`);
proof.pluginVersion = firstManifest.version;
proof.distributionStage = first.stage;
const installed = unpack(first.archive, join(root, 'install'));
cli('plugin', 'add', installed);
const options = { experimentalPageService: false, profileEnabled: false,
  runtimeEnabled: false, accountsEnabled: false, port: 3477 };
const entries = () => JSON.parse(readFileSync(join(config, 'plugins.json'), 'utf8')).plugins;
const current = () => entries().find(row => row.spec === installed);
assert(current(), 'fresh install must be registered at the extracted package path');
assert.equal(current().options, undefined, 'fresh install must not require capability options');
cli('plugin', 'options', installed, JSON.stringify(options));
assert.deepEqual(current().options, options);
assert.equal(existsSync(join(config, 'magpie-proxy-subscription/default/profile.sqlite')), false);
record('stock CLI registers without capability setup and preserves explicit disabled options without creating a profile');

const profilePath = join(config, 'magpie-proxy-subscription', 'default');
mkdirSync(join(config, 'magpie-proxy-subscription'), { mode: 0o700, recursive: true });
const profileKey = new Uint8Array(32).fill(91);
let store = await openProfile(profilePath, profileKey);
const source = store.addSource('Upgrade canary', 'https://example.invalid/?token=synthetic-upgrade');
store.publish(store.beginRefresh(source), [{ name: 'Canary', protocol: 'socks5', connection: 'synthetic-upgrade-node' }]);
store.close();
const profileBytes = readFileSync(join(profilePath, 'profile.sqlite'));
const sourceCopy = join(root, 'next-source');
mkdirSync(sourceCopy, { mode: 0o700 });
cpSync(join(repo, 'plugin'), join(sourceCopy, 'plugin'), { recursive: true });
cpSync(join(repo, 'LICENSE'), join(sourceCopy, 'LICENSE'));
for (const name of ['package.json', 'package-lock.json']) {
  const path = join(sourceCopy, 'plugin', name);
  const value = JSON.parse(readFileSync(path, 'utf8'));
  value.version = nextVersion;
  if (value.packages) value.packages[''].version = value.version;
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
}
writeFileSync(join(sourceCopy, 'plugin/src/install-upgrade-canary.txt'), 'synthetic upgrade package\n', { mode: 0o600 });
const next = buildPluginPackage({ root: sourceCopy, output: join(root, 'artifact-two') });
assert.notEqual(next.sha256, first.sha256);
const prepared = unpack(next.archive, join(root, 'prepared-upgrade'));
cli('plugin', 'off', installed);
renameSync(installed, join(root, 'previous-package'));
renameSync(prepared, installed);
cli('plugin', 'on', installed);
assert.equal(JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')).version, nextVersion);
assert.deepEqual(current().options, options);
assert(readFileSync(join(profilePath, 'profile.sqlite')).equals(profileBytes));
store = await openProfile(profilePath, profileKey);
assert.equal(store.view().sources[0].name, 'Upgrade canary');
assert.equal(store.view().nodes.length, 1);
store.close();
record('same-path package upgrade preserves plugin options and the existing encrypted profile');

const beforeRemove = readFileSync(join(profilePath, 'profile.sqlite'));
cli('plugin', 'off', installed);
cli('plugin', 'rm', installed);
assert.equal(current(), undefined);
assert(existsSync(join(installed, 'index.mjs')), 'removing registration must preserve the user-owned local package');
assert(readFileSync(join(profilePath, 'profile.sqlite')).equals(beforeRemove));
record('stock disable and remove preserve user-owned package files and recovery data');

const rootConfigBase = join(root, 'root-entry-config'), rootConfig = join(rootConfigBase, 'magpie');
mkdirSync(rootConfig, { recursive: true, mode: 0o700 });
cpSync(join(config, 'settings.json'), join(rootConfig, 'settings.json'));
const rootEnv = { ...env, XDG_CONFIG_HOME: rootConfigBase };
if (process.platform === 'win32') {
  rootEnv.APPDATA = rootConfigBase;
  rootEnv.LOCALAPPDATA = rootConfigBase;
}
invoke(rootEnv, 'plugin', 'add', repo);
const rootEntries = JSON.parse(readFileSync(join(rootConfig, 'plugins.json'), 'utf8')).plugins;
assert.equal(rootEntries.length, 1);
assert.equal(rootEntries[0].spec, repo);
assert.equal(rootEntries[0].options, undefined);
assert.equal(existsSync(join(rootConfig, 'magpie-proxy-subscription/default/profile.sqlite')), false);
invoke(rootEnv, 'plugin', 'off', repo);
invoke(rootEnv, 'plugin', 'rm', repo);
record('stock CLI accepts the GitHub-layout repository root without capability configuration');
writeFileSync(join(root, 'proof.json'), JSON.stringify(proof, null, 2), { mode: 0o600 });
console.log(`Evidence ${join(root, 'proof.json')}`);
