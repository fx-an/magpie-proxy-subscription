import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from '../plugin/node_modules/yaml/dist/index.js';
import { repositoryRoot } from '../scripts/release-artifacts.mjs';
import { buildNpmRelease, npmPlan, npmPublicationContext, publishNpmRelease, registryClient,
  verifyNpmRelease, verifyRegistry } from '../scripts/npm-release.mjs';

const commit = 'a'.repeat(40);
function fixture(t, version = '0.1.0-rc.3') {
  const root = mkdtempSync(join(tmpdir(), 'mps-npm-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(repositoryRoot, 'plugin'), join(root, 'plugin'), { recursive: true });
  for (const name of ['package.json', 'package-lock.json', 'README.md', 'LICENSE'])
    cpSync(join(repositoryRoot, name), join(root, name));
  for (const name of ['package.json', 'package-lock.json', 'plugin/package.json', 'plugin/package-lock.json']) {
    const path = join(root, name), value = JSON.parse(readFileSync(path));
    value.version = version;
    if (value.packages) value.packages[''].version = version;
    writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
  }
  mkdirSync(join(root, 'docs/releases'), { recursive: true });
  writeFileSync(join(root, 'docs/releases', `${version}.md`), `# Magpie Proxy Subscription ${version}\n\nSynthetic notes.\n`);
  return { root, output: join(root, 'output'), tag: `v${version}`, commit };
}
function change(f, name, mutate) {
  const path = join(f.root, name), value = JSON.parse(readFileSync(path)); mutate(value);
  writeFileSync(path, JSON.stringify(value));
}
function fakeRegistry(record, bytes) {
  let version = null, tags = {}, writes = 0;
  const registry = { version: async () => version, tags: async () => tags, download: async () => bytes };
  const publish = async () => {
    writes++; version = { name: record.name, version: record.version, dist: { integrity: record.integrity } };
    tags[record.channel] = record.version;
  };
  return { registry, publish, get writes() { return writes; }, get version() { return version; },
    set version(value) { version = value; }, set tags(value) { tags = value; } };
}
function built(t, version) {
  const f = fixture(t, version), record = buildNpmRelease(f);
  return { ...f, record, bytes: readFileSync(join(f.output, 'assets', record.archive)) };
}

test('npm plan uses public root metadata and keeps the offline manifest private', t => {
  for (const [version, channel] of [['0.1.0-rc.3', 'next'], ['0.1.0', 'latest']]) {
    const f = fixture(t, version);
    assert.equal(npmPlan(f).channel, channel);
    assert.equal(JSON.parse(readFileSync(join(f.root, 'plugin/package.json'))).private, true);
    assert.throws(() => npmPlan({ ...f, tag: 'v0.2.0' }));
  }
  assert.throws(() => npmPlan(fixture(t, '0.1.0-dev.1')), /DEVELOPMENT_RELEASE_FORBIDDEN/);
});

test('private roots, wrong repositories, lifecycle scripts and expanded file lists block npm builds', t => {
  for (const mutate of [
    m => { m.private = true; }, m => { m.repository.url = 'git+https://github.com/example/fork.git'; },
    m => { m.scripts = { prepublishOnly: 'exit 0' }; }, m => { m.publishConfig.registry = 'https://registry.invalid/'; },
    m => { m.magpie.page.file = 'missing.html'; }, m => { m.dependencies.yaml = '*'; },
    m => { m.version = '0.1.0'; }, m => { m.files.push('runtime'); },
  ]) {
    const f = fixture(t); change(f, 'package.json', mutate);
    assert.throws(() => npmPlan(f), /NPM_(MANIFEST|FILES)_MISMATCH/);
  }
});

test('root lock mismatches and additional dependencies are rejected', t => {
  for (const mutate of [
    m => { m.version = '0.1.0'; }, m => { m.packages[''].version = '0.1.0'; },
    m => { m.packages['node_modules/yaml'].integrity = 'sha512-wrong'; },
    m => { m.packages['node_modules/extra'] = { version: '1.0.0' }; },
  ]) {
    const f = fixture(t); change(f, 'package-lock.json', mutate);
    assert.throws(() => npmPlan(f), /NPM_LOCK_MISMATCH/);
  }
});

test('npm package reproduces bytes and includes only product files and licenses', t => {
  const f = built(t);
  chmodSync(join(f.root, 'README.md'), 0o600);
  const second = buildNpmRelease({ ...f, output: join(f.root, 'second') });
  assert.equal(second.sha256, f.record.sha256);
  assert.deepEqual(verifyNpmRelease(f), f.record);
  assert(f.record.files.includes('plugin/README.md'));
  assert(!f.record.files.some(name => /(?:^|\/)(?:node_modules|runtime|test|\.git|\.env)(?:\/|$)/.test(name)));
  assert.throws(() => buildNpmRelease(f), /NPM_OUTPUT_NOT_EMPTY/);
});

test('npm archive, metadata, checksum, source changes and extra assets fail verification', t => {
  for (const kind of ['archive', 'record', 'checksum', 'extra', 'source']) {
    const f = built(t);
    if (kind === 'archive') writeFileSync(join(f.output, 'assets', f.record.archive), 'tampered');
    else if (kind === 'record') {
      const record = { ...f.record, commit: 'b'.repeat(40) };
      writeFileSync(join(f.output, 'npm-release.json'), JSON.stringify(record));
    } else if (kind === 'checksum') writeFileSync(join(f.output, 'assets', `${f.record.archive}.sha256`), 'wrong');
    else if (kind === 'extra') writeFileSync(join(f.output, 'assets/secret.json'), 'synthetic');
    else writeFileSync(join(f.root, 'plugin/src/unreviewed.mjs'), 'export default 1;\n');
    assert.throws(() => verifyNpmRelease(f), /NPM_RELEASE_|UNEXPECTED_NPM_RELEASE/);
  }
});

test('npm product symlinks cannot inject files into publication', t => {
  if (process.platform === 'win32') return;
  const f = fixture(t);
  symlinkSync(join(f.root, 'LICENSE'), join(f.root, 'plugin/src/linked-license'));
  assert.throws(() => npmPlan(f), /UNSAFE_NPM_SOURCE/);
});

test('npm publication requires the expected repository and push-tag event', () => {
  const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/v0.1.0-rc.3',
    RELEASE_TAG: 'v0.1.0-rc.3', RELEASE_COMMIT: commit, GITHUB_REPOSITORY: 'fx-an/magpie-proxy-subscription' };
  assert.equal(npmPublicationContext(env).commit, commit);
  for (const mutation of [{ GITHUB_ACTIONS: '' }, { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { GITHUB_REF: 'refs/heads/main' }, { GITHUB_REPOSITORY: 'example/fork' }])
    assert.throws(() => npmPublicationContext({ ...env, ...mutation }));
});

test('npm publication writes once, verifies remote bytes and skips the same published version', async t => {
  const f = built(t), fake = fakeRegistry(f.record, f.bytes);
  const args = { record: f.record, directory: f.output, registry: fake.registry, publish: fake.publish };
  assert.equal((await publishNpmRelease(args)).status, 'published');
  assert.equal(fake.writes, 1);
  fake.tags = { next: '9.0.0-rc.1' };
  assert.equal((await publishNpmRelease(args)).status, 'already-published');
  assert.equal(fake.writes, 1, 'rerunning an older version must not move the channel backwards');
});

test('lost npm publication response is reconciled without another upload', async t => {
  const f = built(t), fake = fakeRegistry(f.record, f.bytes);
  const result = await publishNpmRelease({ record: f.record, directory: f.output, registry: fake.registry,
    publish: async () => { await fake.publish(); throw new Error('LOST_ACK'); } });
  assert.equal(result.reconciled, true);
  assert.equal(fake.writes, 1);
});

test('npm propagation retries only absent version reads and never repeats an accepted upload', async t => {
  const f = built(t), fake = fakeRegistry(f.record, f.bytes);
  let pending = 3, pauses = 0;
  const registry = { ...fake.registry, version: async () => {
    if (!fake.writes || pending-- > 0) return null;
    return fake.version;
  } };
  const result = await publishNpmRelease({ record: f.record, directory: f.output, registry,
    publish: fake.publish, pause: async ms => { assert.equal(ms, 10000); pauses++; } });
  assert.equal(result.status, 'published');
  assert.equal(pauses, 3);
  assert.equal(fake.writes, 1);
});

test('npm visibility waits are bounded and registry errors or conflicts fail immediately', async () => {
  const record = { name: 'magpie-proxy-subscription', version: '0.1.0-rc.3', integrity: 'expected' };
  for (const kind of ['absent', 'error', 'conflict']) {
    let reads = 0, pauses = 0, downloads = 0;
    const registry = { version: async () => {
      reads++;
      if (kind === 'error') throw new Error('NPM_REGISTRY_READ_FAILED');
      if (kind === 'conflict') return { ...record, dist: { integrity: 'wrong' } };
      return null;
    }, download: async () => { downloads++; } };
    await assert.rejects(verifyRegistry({ record, registry, visibilityAttempts: 13,
      pause: async ms => { assert.equal(ms, 10000); pauses++; } }),
    kind === 'error' ? /NPM_REGISTRY_READ_FAILED/ : /NPM_REMOTE_VERSION_MISMATCH/);
    assert.equal(reads, kind === 'absent' ? 13 : 1);
    assert.equal(pauses, kind === 'absent' ? 12 : 0);
    assert.equal(downloads, 0);
  }
});

test('conflicting versions, damaged remote bytes and wrong tags cannot be reported as published', async t => {
  for (const kind of ['integrity', 'bytes', 'tag', 'failed-write']) {
    const f = built(t), fake = fakeRegistry(f.record, kind === 'bytes' ? Buffer.from('wrong') : f.bytes);
    await assert.rejects(publishNpmRelease({ record: f.record, directory: f.output, registry: fake.registry,
      pause: async () => {},
      publish: async () => {
        if (kind === 'failed-write') throw new Error('DENIED');
        await fake.publish();
        if (kind === 'integrity') fake.version.dist.integrity = 'wrong';
        if (kind === 'tag') fake.tags = { next: '0.0.1' };
      } }), /NPM_REMOTE_|NPM_DIST_TAG/);
    assert(fake.writes <= 1);
  }
});

test('npm publication refuses to downgrade next and latest channels', async t => {
  for (const [version, channel, newer] of [
    ['0.1.0-rc.3', 'next', '0.1.0-rc.4'], ['0.1.0', 'latest', '0.2.0'],
  ]) {
    const f = built(t, version), fake = fakeRegistry(f.record, f.bytes);
    fake.tags = { [channel]: newer };
    await assert.rejects(publishNpmRelease({ record: f.record, directory: f.output,
      registry: fake.registry, publish: fake.publish }), /NPM_CHANNEL_DOWNGRADE_FORBIDDEN/);
    assert.equal(fake.writes, 0);
  }
});

test('registry reads treat only 404 as absent and downloads stay on the official package endpoint', async () => {
  const registry = registryClient({ fetcher: async () => ({ status: 404 }) });
  assert.equal(await registry.version('magpie-proxy-subscription', '0.1.0'), null);
  await assert.rejects(registry.download({ dist: { tarball: 'https://example.invalid/package.tgz' } }),
    /UNEXPECTED_NPM_TARBALL_URL/);
  await assert.rejects(registryClient({ fetcher: async () => ({ status: 401, ok: false }) }).tags('x'),
    /NPM_REGISTRY_READ_FAILED/);
});

test('npm job uses OIDC, immutable artifact IDs, tag-only publication and an independent recovery path', () => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8'));
  const platforms = parse(readFileSync(new URL('../.github/workflows/platforms.yml', import.meta.url), 'utf8'));
  const job = workflow.jobs['npm-publish'];
  assert.match(job.if, /github.event_name == 'push'/);
  assert.deepEqual(job.needs, ['plan', 'validate', 'build', 'npm-package']);
  assert.equal(job.permissions['id-token'], 'write');
  assert.equal(job.permissions.contents, 'read');
  assert.equal(job.concurrency['cancel-in-progress'], false);
  assert(!job.needs.includes('publish'), 'GitHub and npm publication must recover independently');
  assert.equal(workflow.jobs['npm-package'].outputs.artifact_id, '${{ steps.npm_artifact.outputs.artifact-id }}');
  assert(platforms.on.push.paths.includes('package-lock.json'));
  for (const item of Object.values(workflow.jobs)) for (const step of item.steps ?? []) {
    if (step.uses) assert.match(step.uses, /@[a-f0-9]{40}$/);
    assert(!JSON.stringify(step).includes('NPM_TOKEN'));
  }
});
