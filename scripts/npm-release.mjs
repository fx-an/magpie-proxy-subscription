import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releasePlan, repositoryRoot } from './release-artifacts.mjs';
import { distributionVersion } from './release-version.mjs';
import { githubCLI, publicationContext } from './publish-release.mjs';

export const npmRegistry = 'https://registry.npmjs.org/';
export const npmName = 'magpie-proxy-subscription';
const hash = (algorithm, bytes, encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function requireValue(ok, code) { if (!ok) throw new Error(code); }
function npmRun(args, options = {}) {
  // npm.cmd needs a shell on Windows. Our arguments are generated internally.
  const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args,
    { encoding: 'utf8', timeout: 120000, ...options, shell: process.platform === 'win32' });
  requireValue(!result.error && result.status === 0, 'NPM_COMMAND_FAILED');
  return result.stdout;
}

export function npmPlan({ root = repositoryRoot, tag, commit } = {}) {
  const plan = releasePlan({ root, tag, commit });
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const nested = JSON.parse(readFileSync(join(root, 'plugin/package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const offlineLock = JSON.parse(readFileSync(join(root, 'plugin/package-lock.json'), 'utf8'));
  requireValue(manifest.name === npmName && manifest.version === plan.version && manifest.private === false &&
    manifest.main === './plugin/index.mjs' && manifest.scripts === undefined &&
    manifest.repository?.url === 'git+https://github.com/fx-an/magpie-proxy-subscription.git' &&
    manifest.publishConfig?.registry === npmRegistry && manifest.publishConfig?.access === 'public' &&
    same(manifest.dependencies, nested.dependencies) &&
    same(manifest.magpie, { ...nested.magpie, page: { ...nested.magpie.page, file: `plugin/${nested.magpie.page.file}` } }),
  'NPM_MANIFEST_MISMATCH');
  requireValue(lock.name === npmName && lock.version === plan.version && lock.lockfileVersion === 3 &&
    lock.packages?.['']?.name === npmName && lock.packages[''].version === plan.version &&
    same(lock.packages[''].dependencies, manifest.dependencies) &&
    lock.packages['node_modules/yaml']?.version === '2.9.1' &&
    lock.packages['node_modules/yaml'].integrity === offlineLock.packages['node_modules/yaml'].integrity &&
    Object.keys(lock.packages).sort().join(',') === ',node_modules/yaml', 'NPM_LOCK_MISMATCH');
  const files = ['plugin/index.mjs', 'plugin/package.json', 'plugin/src', 'plugin/page', 'plugin/service',
    'plugin/third-party', 'plugin/LICENSE', 'plugin/THIRD_PARTY_NOTICES.md', 'plugin/README.md'];
  requireValue(same(manifest.files, files), 'NPM_FILES_MISMATCH');
  function inspect(path) {
    const stat = lstatSync(join(root, path));
    requireValue(!stat.isSymbolicLink() && (stat.isDirectory() || stat.isFile()), 'UNSAFE_NPM_SOURCE');
    if (stat.isDirectory()) for (const name of readdirSync(join(root, path))) inspect(`${path}/${name}`);
  }
  for (const path of [...files, 'package.json', 'README.md', 'LICENSE']) inspect(path);
  return { name: npmName, version: plan.version, tag, commit, channel: plan.prerelease ? 'next' : 'latest' };
}

export function buildNpmRelease({ root = repositoryRoot, tag, commit, output } = {}) {
  const plan = npmPlan({ root, tag, commit });
  requireValue(typeof output === 'string', 'INVALID_NPM_OUTPUT');
  mkdirSync(output, { recursive: true });
  requireValue(readdirSync(output).length === 0, 'NPM_OUTPUT_NOT_EMPTY');
  const assets = join(output, 'assets');
  mkdirSync(assets);
  const temporary = mkdtempSync(join(tmpdir(), 'mps-npm-pack-'));
  const stage = join(temporary, 'source'), cache = join(temporary, 'cache');
  mkdirSync(stage);
  const manifest = JSON.parse(readFileSync(join(root, 'package.json')));
  function copy(path) {
    const source = join(root, path), target = join(stage, path);
    if (lstatSync(source).isDirectory()) {
      mkdirSync(target, { recursive: true, mode: 0o755 });
      for (const name of readdirSync(source)) copy(`${path}/${name}`);
    } else {
      mkdirSync(dirname(target), { recursive: true, mode: 0o755 });
      writeFileSync(target, readFileSync(source), { mode: 0o644 });
      chmodSync(target, 0o644);
    }
  }
  let packed;
  try {
    for (const path of ['package.json', 'README.md', 'LICENSE', ...manifest.files]) copy(path);
    const result = JSON.parse(npmRun(['pack', '--ignore-scripts', '--json', '--registry', npmRegistry,
      '--cache', cache, '--pack-destination', assets], { cwd: stage }));
    requireValue(Array.isArray(result) && result.length === 1, 'INVALID_NPM_PACK_RESULT');
    packed = result[0];
  } finally { rmSync(temporary, { recursive: true, force: true }); }
  requireValue(packed.name === plan.name && packed.version === plan.version &&
    packed.filename === `${plan.name}-${plan.version}.tgz` && packed.bundled?.length === 0, 'INVALID_NPM_PACK_RESULT');
  const paths = packed.files.map(row => row.path);
  const allowed = path => /^(?:package\.json|README\.md|LICENSE|plugin\/(?:index\.mjs|package\.json|README\.md|LICENSE|THIRD_PARTY_NOTICES\.md|(?:src|page|service|third-party)\/[A-Za-z0-9_./-]+))$/.test(path);
  requireValue(new Set(paths).size === paths.length && paths.every(path => allowed(path) &&
    !path.split('/').some(part => ['..', 'node_modules', 'runtime', 'test', '.git', '.env', 'profile.sqlite', 'key.ref'].includes(part))) &&
    ['package.json', 'LICENSE', 'plugin/index.mjs', 'plugin/package.json', 'plugin/page/index.html',
      'plugin/page/bootstrap.js', 'plugin/src/page-host.mjs', 'plugin/third-party/YAML-ISC.txt'].every(path => paths.includes(path)),
  'UNEXPECTED_NPM_PACKAGE_FILE');
  const bytes = readFileSync(join(assets, packed.filename));
  const record = { ...plan, archive: packed.filename, size: bytes.length,
    sha256: hash('sha256', bytes), integrity: `sha512-${hash('sha512', bytes, 'base64')}`, files: paths.sort() };
  requireValue(record.integrity === packed.integrity && record.size === packed.size, 'NPM_PACK_DIGEST_MISMATCH');
  writeFileSync(join(output, 'npm-release.json'), JSON.stringify(record, null, 2) + '\n');
  writeFileSync(join(assets, `${record.archive}.sha256`), `${record.sha256}  ${record.archive}\n`);
  return record;
}

export function verifyNpmRelease({ root = repositoryRoot, tag, commit, output } = {}) {
  const record = JSON.parse(readFileSync(join(output, 'npm-release.json'), 'utf8'));
  const fresh = mkdtempSync(join(tmpdir(), 'mps-npm-verify-'));
  try {
    const expected = buildNpmRelease({ root, tag, commit, output: fresh });
    requireValue(same(record, expected), 'NPM_RELEASE_METADATA_MISMATCH');
    const assets = join(output, 'assets');
    requireValue(readdirSync(assets).sort().join(',') ===
      [record.archive, `${record.archive}.sha256`].sort().join(','), 'UNEXPECTED_NPM_RELEASE_ASSET');
    for (const name of [record.archive, `${record.archive}.sha256`]) {
      requireValue(lstatSync(join(assets, name)).isFile() && !lstatSync(join(assets, name)).isSymbolicLink() &&
        readFileSync(join(assets, name)).equals(readFileSync(join(fresh, 'assets', name))), 'NPM_RELEASE_BYTES_MISMATCH');
    }
    return record;
  } finally { rmSync(fresh, { recursive: true, force: true }); }
}

export function npmPublicationContext(env = process.env) {
  const context = publicationContext(env);
  requireValue(env.GITHUB_REPOSITORY === 'fx-an/magpie-proxy-subscription', 'NPM_REPOSITORY_FORBIDDEN');
  return context;
}

export function registryClient({ fetcher = fetch } = {}) {
  async function json(path) {
    const response = await fetcher(`${npmRegistry}${path}`, { redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (response.status === 404) return null;
    requireValue(response.ok, 'NPM_REGISTRY_READ_FAILED');
    return response.json();
  }
  return {
    version: (name, version) => json(`${encodeURIComponent(name)}/${encodeURIComponent(version)}`),
    tags: name => json(`-/package/${encodeURIComponent(name)}/dist-tags`),
    async download(version) {
      requireValue(version.dist?.tarball?.startsWith(`${npmRegistry}${npmName}/-/`), 'UNEXPECTED_NPM_TARBALL_URL');
      const response = await fetcher(version.dist.tarball, { redirect: 'error', signal: AbortSignal.timeout(30000) });
      requireValue(response.ok && Number(response.headers.get('content-length') ?? 0) <= 4 * 1024 * 1024, 'NPM_DOWNLOAD_FAILED');
      const bytes = Buffer.from(await response.arrayBuffer());
      requireValue(bytes.length <= 4 * 1024 * 1024, 'NPM_DOWNLOAD_FAILED');
      return bytes;
    },
  };
}

export async function verifyRegistry({ record, registry = registryClient(), visibilityAttempts = 1,
  pause = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let remote;
  for (let attempt = 0; attempt < visibilityAttempts; attempt++) {
    remote = await registry.version(record.name, record.version);
    if (remote || attempt + 1 === visibilityAttempts) break;
    // npm may acknowledge a publish before its public version is visible.
    // Retry only the 404 read. Never retry the upload or hide a byte conflict.
    await pause(10000);
  }
  requireValue(remote?.name === record.name && remote.version === record.version &&
    remote.dist?.integrity === record.integrity, 'NPM_REMOTE_VERSION_MISMATCH');
  const bytes = await registry.download(remote);
  requireValue(bytes.length === record.size && hash('sha256', bytes) === record.sha256, 'NPM_REMOTE_BYTES_MISMATCH');
  return remote;
}

function versionOrder(a, b) {
  const parts = value => {
    const { version } = distributionVersion(value);
    const [base, rc] = version.split('-rc.');
    return [...base.split('.').map(Number), rc === undefined ? Infinity : Number(rc)];
  };
  const x = parts(a), y = parts(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

export async function publishNpmRelease({ record, directory, registry = registryClient(), publish,
  pause = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const existing = await registry.version(record.name, record.version);
  if (existing) {
    await verifyRegistry({ record, registry });
    return { status: 'already-published', version: record.version };
  }
  const tags = await registry.tags(record.name);
  requireValue(!tags?.[record.channel] || versionOrder(tags[record.channel], record.version) <= 0, 'NPM_CHANNEL_DOWNGRADE_FORBIDDEN');
  let writeError;
  try {
    requireValue(typeof publish === 'function', 'NPM_PUBLISH_ADAPTER_REQUIRED');
    await publish(join(directory, 'assets', record.archive), record.channel);
  } catch (error) { writeError = error; }
  // A lost acknowledgement is reconciled with reads. Never repeat the write.
  await verifyRegistry({ record, registry, visibilityAttempts: 13, pause });
  const after = await registry.tags(record.name);
  requireValue(after?.[record.channel] === record.version, 'NPM_DIST_TAG_MISMATCH');
  return { status: 'published', version: record.version, ...(writeError ? { reconciled: true } : {}) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, directory] = process.argv.slice(2);
  requireValue(typeof directory === 'string', 'INVALID_NPM_COMMAND');
  const output = resolve(directory);
  const commit = process.env.RELEASE_COMMIT;
  const tag = process.env.RELEASE_TAG;
  let result;
  if (command === 'build') result = buildNpmRelease({ tag, commit, output });
  else if (command === 'verify') result = verifyNpmRelease({ tag, commit, output });
  else if (command === 'verify-registry') {
    const record = verifyNpmRelease({ tag, commit, output });
    await verifyRegistry({ record, visibilityAttempts: 13 });
    result = { status: 'verified', version: record.version, integrity: record.integrity };
  } else if (command === 'publish') {
    const context = npmPublicationContext();
    const record = verifyNpmRelease({ tag, commit, output });
    const github = githubCLI(context.repository);
    const checkTag = () => requireValue(github.tagCommit(context.tag) === context.commit, 'REMOTE_TAG_MOVED');
    checkTag();
    result = await publishNpmRelease({ record, directory: output,
      publish: async (archive, channel) => {
        checkTag();
        npmRun(['publish', archive, '--ignore-scripts', '--access', 'public', '--tag', channel,
          '--registry', npmRegistry, '--fetch-retries=0'], { stdio: 'inherit', timeout: 180000 });
      } });
    checkTag();
  } else throw new Error('INVALID_NPM_COMMAND');
  console.log(JSON.stringify(result, null, 2));
}
