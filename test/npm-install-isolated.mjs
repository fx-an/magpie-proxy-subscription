// Install the real npm tarball in disposable directories. Product smoke and
// stock Magpie registration cannot read the user's configuration or keychain.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const archive = resolve(process.argv[2] ?? '');
assert(archive.endsWith('.tgz') && existsSync(archive));
const binary = process.argv[3] && realpathSync(process.argv[3]);
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'mps-npm-install-'));
const home = join(root, 'home'), app = join(root, 'app'), configBase = join(root, 'config');
for (const path of [home, app, join(configBase, 'magpie')]) mkdirSync(path, { recursive: true, mode: 0o700 });
const userconfig = join(home, '.npmrc');
writeFileSync(userconfig, '', { mode: 0o600 });
writeFileSync(join(app, 'package.json'), '{"private":true}\n');
writeFileSync(join(configBase, 'magpie/settings.json'), JSON.stringify({
  noAutoUpdate: true, noAutoDownload: true, noAccountDiscovery: true, gatewayMode: 'on',
}), { mode: 0o600 });
const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: configBase,
  XDG_CACHE_HOME: join(root, 'cache'), XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'),
  APPDATA: configBase, LOCALAPPDATA: configBase, TMPDIR: root, TEMP: root, TMP: root,
  NPM_CONFIG_USERCONFIG: userconfig, NPM_CONFIG_CACHE: join(root, 'npm-cache'),
  CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
  MAGPIE_NO_ACCOUNTS: '1', MAGPIE_NO_KEYCHAIN: '1', MAGPIE_BUN: process.execPath,
  DO_NOT_TRACK: '1', BUN_INSTALL_AUTO: 'disable', NODE_PATH: '' };
delete env.NODE_AUTH_TOKEN;
delete env.NPM_TOKEN;
execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm',
  ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/',
    '--fetch-retries=0', '--fetch-timeout=30000', archive],
  { cwd: app, env, encoding: 'utf8', timeout: 120000, shell: process.platform === 'win32' });
const installed = join(app, 'node_modules/magpie-proxy-subscription');
const manifest = JSON.parse(readFileSync(join(installed, 'package.json')));
const lock = JSON.parse(readFileSync(join(app, 'package-lock.json')));
const expected = JSON.parse(readFileSync(join(repo, 'plugin/package-lock.json')));
assert.equal(lock.packages['node_modules/yaml'].integrity, expected.packages['node_modules/yaml'].integrity);
assert.equal(JSON.parse(readFileSync(join(app, 'node_modules/yaml/package.json'))).version, '2.9.1');
assert(existsSync(join(installed, manifest.main)));
assert(existsSync(join(installed, manifest.magpie.page.file)));
assert(!existsSync(join(installed, 'node_modules/yaml')), 'npm supplies the dependency at the installation root');
const proof = { version: manifest.version, root, checks: ['real npm tarball installs the pinned YAML dependency without lifecycle scripts'] };
const sandbox = join(root, 'smoke.sb');
writeFileSync(sandbox, `(version 1)
(allow default)
(deny file-read* file-write* (subpath ${JSON.stringify(homedir())}))
(allow file-read-metadata (subpath ${JSON.stringify(homedir())}))
(allow file-read* (subpath ${JSON.stringify(repo)}))
${binary ? `(allow file-read* (literal ${JSON.stringify(binary)}))` : ''}
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
`);
const probeEnv = { ...env, HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9',
  ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: 'localhost,127.0.0.1,::1', MAGPIE_ADDR: '', MAGPIE_EXE: '' };
const invoke = (executable, args, cwd) => process.platform === 'darwin'
  ? execFileSync('/usr/bin/sandbox-exec', ['-f', sandbox, executable, ...args],
    { cwd, env: probeEnv, encoding: 'utf8', timeout: 60000 })
  : execFileSync(executable, args, { cwd, env: probeEnv, encoding: 'utf8', timeout: 60000 });
const smoke = join(root, 'smoke.mjs');
writeFileSync(smoke, `
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {get} from 'node:http';
import entry from './app/node_modules/magpie-proxy-subscription/${manifest.main.slice(2)}';
let secrets=0;
Bun.secrets={get(){secrets++;throw Error('UNEXPECTED_SECRET_READ')},
  set(){secrets++;throw Error('UNEXPECTED_SECRET_WRITE')},delete(){secrets++;throw Error('UNEXPECTED_SECRET_DELETE')}};
await entry.server({},{experimentalPageService:false});
assert(!existsSync('magpie-proxy-subscription'));
await entry.server({},{port:0});
const directory=join(process.cwd(),'magpie-proxy-subscription');
const descriptor=readdirSync(directory).find(name=>/^page-service-\\d+\\.json$/.test(name));
assert(descriptor);
const {url}=JSON.parse(readFileSync(join(directory,descriptor),'utf8'));
assert.equal(new URL(url).hostname,'127.0.0.1');
const response=await new Promise((resolve,reject)=>{
  get(url,{agent:false},res=>{
    let body='';
    res.setEncoding('utf8');
    res.on('data',part=>{body+=part});
    res.on('end',()=>resolve({status:res.statusCode,body}));
    res.on('error',reject);
  }).on('error',reject);
});
assert.equal(response.status,200);
assert.match(response.body,/<title>代理管理<\\/title>/);
assert(!existsSync(join(directory,'default','profile.sqlite')));
assert.equal(secrets,0);
console.log('npm entry and page ready without credentials, profile, core download or model requests');
process.exit(0);
`);
assert.match(invoke(process.execPath, [smoke], root), /npm entry and page ready/);
proof.checks.push('installed npm entry serves its page with zero system-credential calls and no business profile');
if (binary) {
  const cli = (...args) => invoke(binary, args, root);
  cli('plugin', 'add', installed);
  const entries = () => JSON.parse(readFileSync(join(configBase, 'magpie/plugins.json'))).plugins;
  const current = () => entries().find(row => row.spec === installed);
  assert(current());
  assert.equal(current().options, undefined);
  cli('plugin', 'off', installed);
  cli('plugin', 'rm', installed);
  assert.equal(current(), undefined);
  assert(existsSync(join(installed, manifest.main)));
  assert(!existsSync(join(configBase, 'magpie/magpie-proxy-subscription/default/profile.sqlite')));
  proof.checks.push('stock Magpie registers, disables and removes the npm-installed package without touching user configuration');
}
writeFileSync(join(root, 'proof.json'), JSON.stringify(proof, null, 2), { mode: 0o600 });
console.log(JSON.stringify(proof, null, 2));
