import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, writeFileSync, mkdirSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildPluginPackage, compressDistribution } from '../scripts/package-plugin.mjs';
import { distributionVersion } from '../scripts/release-version.mjs';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function extract(archive, output) {
  const tar = gunzipSync(readFileSync(archive)), files = new Map();
  for (let offset = 0; offset < tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const text = (a, b) => header.subarray(a, b).toString('utf8').replace(/\0.*$/s, '');
    const name = text(0, 100), size = parseInt(text(124, 136), 8);
    assert.match(name, /^package\/[A-Za-z0-9_./-]+$/);
    assert.equal(name.split('/').includes('..'), false);
    assert.equal(files.has(name), false);
    assert.equal(header[156], 0x30);
    const sum = parseInt(text(148, 156).trim(), 8);
    const checked = Buffer.from(header); checked.fill(32, 148, 156);
    assert.equal(checked.reduce((a, b) => a + b, 0), sum);
    const bytes = tar.subarray(offset + 512, offset + 512 + size);
    files.set(name, bytes);
    if (output) { const path = join(output, name); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes); }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
function fixture(t) {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-package-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('distribution gzip is platform-neutral with a fixed compressed fixture across the pinned runtimes', () => {
  const input = Buffer.from('Magpie reproducible distribution\n');
  const archive = compressDistribution(input);
  assert.equal(archive[9], 255);
  assert.equal(archive.readUInt32LE(4), 0);
  assert.deepEqual(gunzipSync(archive), input);
  assert.equal(archive.toString('hex'), '1f8b08000000000002fff34d4c2fc84c55284a2d28ca4f294dce4cca495548c92c2e29ca4c2a2dc9cccfe30200ca50e3a321000000');
});

test('distribution is byte-reproducible, complete and excludes local runtime and cores', t => {
  const root = fixture(t);
  const a = buildPluginPackage({ output: join(root, 'a') });
  const b = buildPluginPackage({ output: join(root, 'b') });
  assert.equal(a.sha256, b.sha256);
  assert.equal(digest(readFileSync(a.archive)), a.sha256);
  const manifest = JSON.parse(readFileSync(join(repo, 'plugin/package.json'), 'utf8'));
  assert.equal(manifest.magpie.name, '代理订阅');
  assert.equal(a.stage, distributionVersion(manifest.version).stage);
  const files = extract(a.archive);
  assert.equal(files.size, a.files);
  assert.equal(files.has('package/LICENSE'), true);
  assert.equal(files.has('package/README.md'), true);
  assert.equal(files.has('package/service/help.js'), true);
  assert.equal(files.has('package/src/page-listener.mjs'), true);
  assert.equal(files.has('package/node_modules/yaml/LICENSE'), true);
  assert.equal(files.has('package/third-party/YAML-ISC.txt'), true);
  const metadata = JSON.parse(files.get('package/DISTRIBUTION.json'));
  assert.equal(metadata.version, manifest.version);
  assert.equal(metadata.stage, a.stage);
  assert.equal(metadata.coreBundled, false);
  for (const row of metadata.files) {
    assert.equal(digest(files.get(`package/${row.path}`)), row.sha256);
    assert.equal(files.get(`package/${row.path}`).length, row.size);
  }
  assert.equal([...files.keys()].some(path => /(?:^|\/)(?:runtime|test|spikes|\.cache|\.git)(?:\/|$)/.test(path)), false);
});

test('distribution metadata requires a consistent version and never claims publication', t => {
  const root = fixture(t), source = join(root, 'source');
  mkdirSync(source);
  cpSync(join(repo, 'plugin'), join(source, 'plugin'), { recursive: true });
  cpSync(join(repo, 'LICENSE'), join(source, 'LICENSE'));
  const manifestPath = join(source, 'plugin/package.json');
  const lockPath = join(source, 'plugin/package-lock.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  function setVersion(version, privateValue = true) {
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, version, private: privateValue }));
    writeFileSync(lockPath, JSON.stringify({ ...lock, version,
      packages: { ...lock.packages, '': { ...lock.packages[''], version } } }));
  }
  for (const [version, stage] of [
    ['0.1.0-dev.2', 'development-validation-only'], ['0.1.0-rc.2', 'release-candidate'],
    ['0.1.0', 'stable'], ['0.2.0-rc.1', 'release-candidate'], ['1.2.3', 'stable'],
  ]) {
    setVersion(version);
    const artifact = buildPluginPackage({ root: source, output: join(root, 'out') });
    assert.equal(artifact.stage, stage);
    const metadata = JSON.parse(extract(artifact.archive).get('package/DISTRIBUTION.json'));
    assert.equal(metadata.stage, stage);
    assert.equal(metadata.version, version);
    assert.equal(metadata.published, undefined);
  }
  for (const version of ['v0.1.0', '0.1.0-rc.0', '0.1.0-rc.01', '01.2.3', '0.1.0-beta.1', '1.2.3+metadata']) {
    setVersion(version);
    assert.throws(() => buildPluginPackage({ root: source, output: join(root, 'out') }), /INVALID_PACKAGE_INPUT/);
  }
  setVersion('0.1.0-rc.2', false);
  assert.throws(() => buildPluginPackage({ root: source, output: join(root, 'out') }), /INVALID_PACKAGE_INPUT/);
});

test('extracted distribution runs without repository dependencies or network installation', async t => {
  const root = fixture(t);
  const artifact = buildPluginPackage({ output: join(root, 'artifact') });
  extract(artifact.archive, root);
  const program = join(root, 'smoke.mjs');
  writeFileSync(program, `
    import assert from 'node:assert/strict';
    import entry, {openProfile} from './package/index.mjs';
    assert.deepEqual(await entry.server({},{experimentalPageService:false}),{});
    const store=await openProfile(${JSON.stringify(join(root, 'private-profile'))},new Uint8Array(32).fill(7));
    try {
      const source=store.addSource('Standalone','https://127.0.0.1/');
      store.publishSubscription(store.beginRefresh(source),'proxies:\\n  - {name: Standalone, type: socks5, server: proxy.invalid, port: 1080}');
      assert.equal(store.view().nodes.length,1);
    } finally {store.close();}
    console.log('standalone smoke passed');
  `);
  const result = execFileSync(process.execPath, [program], { cwd: root,
    env: { ...process.env, BUN_INSTALL_AUTO: 'disable', NODE_PATH: '' }, encoding: 'utf8', timeout: 30000 });
  assert.match(result, /standalone smoke passed/);
});

test('GitHub package includes its nested entry and opens a fresh page without saved capability options', t => {
  const root = fixture(t);
  const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const offline = JSON.parse(readFileSync(join(repo, 'plugin/package.json'), 'utf8'));
  assert.equal(manifest.name, offline.name);
  assert.equal(manifest.version, offline.version);
  assert.equal(manifest.private, false);
  assert.deepEqual(manifest.dependencies, offline.dependencies);
  assert.deepEqual(manifest.magpie, { ...offline.magpie,
    page: { ...offline.magpie.page, file: `plugin/${offline.magpie.page.file}` } });
  assert.equal(manifest.scripts, undefined, 'GitHub installs must not need lifecycle scripts');
  execFileSync(process.execPath, ['pm', 'pack', '--ignore-scripts', '--quiet',
    '--destination', root], { cwd: repo, encoding: 'utf8', timeout: 30000 });
  const archive = join(root, `${manifest.name}-${manifest.version}.tgz`);
  const names = execFileSync(process.platform === 'win32' ? 'tar.exe' : 'tar',
    ['-tzf', archive], { encoding: 'utf8' }).trim().split(/\r?\n/);
  assert.equal(names.some(name => /(?:^|\/)(?:runtime|test|spikes|\.cache|\.git|node_modules)(?:\/|$)/.test(name)), false);
  execFileSync(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-xzf', archive, '-C', root]);
  const installed = join(root, 'package');
  assert(existsSync(join(installed, manifest.main)));
  assert(existsSync(join(installed, manifest.magpie.page.file)));
  // The package manager supplies the declared dependency at the root. Keep
  // this smoke test offline and prove nested modules resolve that placement.
  mkdirSync(join(installed, 'node_modules'));
  cpSync(join(repo, 'plugin/node_modules/yaml'), join(installed, 'node_modules/yaml'), { recursive: true });
  const config = join(root, 'settings');
  mkdirSync(config);
  const program = join(root, 'fresh-install.mjs');
  writeFileSync(program, `
    import assert from 'node:assert/strict';
    import {existsSync, readFileSync, readdirSync} from 'node:fs';
    import {join} from 'node:path';
    import entry from './package/${manifest.main.replace(/^\.\//, '')}';
    let secrets = 0;
    Bun.secrets = {get(){secrets++;throw Error('UNEXPECTED_SECRET_READ')},
      set(){secrets++;throw Error('UNEXPECTED_SECRET_WRITE')},
      delete(){secrets++;throw Error('UNEXPECTED_SECRET_DELETE')}};
    await entry.server({}, {experimentalPageService:false});
    assert.equal(existsSync('magpie-proxy-subscription'),false);
    await entry.server({}, {port:0});
    const root = join(process.cwd(),'magpie-proxy-subscription');
    const file = readdirSync(root).find(name=>/^page-service-\\d+\\.json$/.test(name));
    assert(file);
    const {url} = JSON.parse(readFileSync(join(root,file),'utf8'));
    const response = await fetch(url);
    assert.equal(response.status,200);
    assert.match(await response.text(),/<title>代理管理<\\/title>/);
    assert.equal(existsSync(join(root,'default','profile.sqlite')),false);
    assert.equal(secrets,0);
    console.log('fresh page ready without account authorization, core download or secret access');
    process.exit(0);
  `);
  const result = execFileSync(process.execPath, [program], { cwd: config,
    env: { ...process.env, HOME: config, USERPROFILE: config, BUN_INSTALL_AUTO: 'disable',
      NODE_PATH: '', MAGPIE_EXE: '', MAGPIE_ADDR: '' },
    encoding: 'utf8', timeout: 30000 });
  assert.match(result, /fresh page ready/);
});

test('unknown dependency version, altered license and source symlinks reject packaging', t => {
  const root = fixture(t);
  const source = join(root, 'source');
  mkdirSync(source);
  cpSync(join(repo, 'plugin'), join(source, 'plugin'), { recursive: true });
  cpSync(join(repo, 'LICENSE'), join(source, 'LICENSE'));
  const license = join(source, 'plugin/LICENSE'), original = readFileSync(license);
  writeFileSync(license, 'wrong license');
  assert.throws(() => buildPluginPackage({ root: source, output: join(root, 'out') }), /INVALID_PACKAGE_INPUT/);
  writeFileSync(license, original);
  const dependency = join(source, 'plugin/node_modules/yaml/package.json');
  const yaml = JSON.parse(readFileSync(dependency));
  writeFileSync(dependency, JSON.stringify({ ...yaml, version: '999.0.0' }));
  assert.throws(() => buildPluginPackage({ root: source, output: join(root, 'out') }), /INVALID_PACKAGE_INPUT/);
  writeFileSync(dependency, JSON.stringify(yaml));
  if (process.platform !== 'win32') {
    symlinkSync(join(source, 'LICENSE'), join(source, 'plugin/src/linked-license'));
    assert.throws(() => buildPluginPackage({ root: source, output: join(root, 'out') }), /INVALID_PACKAGE_INPUT/);
  }
});

test('manifest and root lockfile versions must identify the same distribution', t => {
  const root = fixture(t), source = join(root, 'source');
  mkdirSync(source);
  cpSync(join(repo, 'plugin'), join(source, 'plugin'), { recursive: true });
  cpSync(join(repo, 'LICENSE'), join(source, 'LICENSE'));
  const path = join(source, 'plugin/package-lock.json');
  const original = JSON.parse(readFileSync(path, 'utf8'));
  for (const mutate of [
    lock => { lock.version = '0.1.0-dev.999'; },
    lock => { lock.packages[''].version = '0.1.0-dev.999'; },
    lock => { lock.packages[''].name = 'another-package'; },
  ]) {
    const lock = structuredClone(original);
    mutate(lock);
    writeFileSync(path, JSON.stringify(lock));
    assert.throws(() => buildPluginPackage({ root: source, output: join(root, 'out') }), /INVALID_PACKAGE_INPUT/);
  }
});
