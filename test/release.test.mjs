import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from '../plugin/node_modules/yaml/dist/index.js';
import { buildRelease, releasePlan, verifyRelease, repositoryRoot } from '../scripts/release-artifacts.mjs';
import { distributionVersion } from '../scripts/release-version.mjs';
import { githubCLI, publicationContext, publishRelease } from '../scripts/publish-release.mjs';

const commit = 'a'.repeat(40);
function fixture(t, version = '0.1.0-rc.2') {
  const root = mkdtempSync(join(tmpdir(), 'mps-release-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(repositoryRoot, 'plugin'), join(root, 'plugin'), { recursive: true });
  cpSync(join(repositoryRoot, 'LICENSE'), join(root, 'LICENSE'));
  for (const file of ['package.json', 'package-lock.json']) {
    const path = join(root, 'plugin', file), record = JSON.parse(readFileSync(path));
    record.version = version;
    if (record.packages) record.packages[''].version = version;
    writeFileSync(path, JSON.stringify(record));
  }
  mkdirSync(join(root, 'docs/releases'), { recursive: true });
  writeFileSync(join(root, 'docs/releases', `${version}.md`), `# Magpie Proxy Subscription ${version}\n\nTest notes.\n`);
  const output = join(root, 'output'); mkdirSync(output);
  return { root, output, tag: `v${version}`, commit };
}
function built(t, version) {
  const f = fixture(t, version);
  return { ...f, record: buildRelease(f) };
}
function fakeGithub(record, initial = null) {
  let release = initial, tag = record.commit, failPublish, publications = 0;
  const calls = [];
  const asset = name => ({ name, state: 'uploaded', size: readFileSync(join(record.assets, name)).length });
  const github = {
    tagCommit() { calls.push('tag'); return tag; },
    inspect() { calls.push('inspect'); return release; },
    createDraft() {
      calls.push('create'); release = { tag_name: record.tag, body: readFileSync(record.notesFile, 'utf8'),
        prerelease: record.prerelease, draft: true, assets: [asset(record.archive), asset(`${record.archive}.sha256`)],
        html_url: 'https://github.com/example/repository/releases/tag/test' };
    },
    verifyAssets(_record, assets) { calls.push(`verify:${assets.length}`); },
    uploadMissing(_record, names) { calls.push('upload'); release.assets.push(...names.map(asset)); },
    publish() { calls.push('publish'); publications++; release.draft = false; if (failPublish) throw new Error('LOST_ACK'); },
  };
  return { github, calls, get release() { return release; }, get publications() { return publications; },
    set tag(value) { tag = value; }, losePublishAck() { failPublish = true; } };
}

test('version parsing distinguishes stable, candidate and development builds without accepting unsafe tags', () => {
  assert.equal(distributionVersion('0.1.0').stage, 'stable');
  assert.equal(distributionVersion('2.0.0-rc.10').prerelease, true);
  assert.equal(distributionVersion('0.1.0-dev.1').stage, 'development-validation-only');
  for (const version of ['01.0.0', '0.1.0-rc.0', '../0.1.0', '1.2.3\n', '1.2.3-beta.1', '1.2.3;exit'])
    assert.throws(() => distributionVersion(version));
});

test('release plan requires exact tag, manifest, lockfile, commit and versioned notes', t => {
  const f = fixture(t);
  assert.equal(releasePlan(f).prerelease, true);
  for (const change of [{ tag: 'v0.1.0' }, { tag: '0.1.0-rc.2' }, { commit: 'main' }, { tag: 'v0.1.0-dev.1' }])
    assert.throws(() => releasePlan({ ...f, ...change }));
  const path = join(f.root, 'plugin/package-lock.json'), lock = JSON.parse(readFileSync(path));
  writeFileSync(path, JSON.stringify({ ...lock, version: '0.1.0' }));
  assert.throws(() => releasePlan(f), /RELEASE_VERSION_MISMATCH/);
});

test('missing, wrong-version and injected release notes fail before packaging', t => {
  const f = fixture(t), path = join(f.root, 'docs/releases/0.1.0-rc.2.md');
  for (const notes of ['# Wrong version\n', '# Magpie Proxy Subscription 0.1.0-rc.2\n\n<!-- magpie-release:x -->']) {
    writeFileSync(path, notes); assert.throws(() => releasePlan(f), /INVALID_RELEASE_NOTES/);
  }
  rmSync(path); assert.throws(() => releasePlan(f));
});

test('stable and candidate releases reproduce two public assets with checksum and source verification', t => {
  for (const version of ['0.1.0-rc.2', '0.1.0']) {
    const f = built(t, version);
    assert.equal(f.record.prerelease, version.includes('-rc.'));
    assert.deepEqual(verifyRelease(f), f.record);
    assert.match(readFileSync(f.record.notesFile, 'utf8'), new RegExp(`magpie-release:${commit}`));
    assert.throws(() => buildRelease(f), /RELEASE_OUTPUT_NOT_EMPTY/);
  }
});

test('tampered metadata, checksum, archive, notes and unexpected assets block publishing', t => {
  for (const kind of ['metadata', 'checksum', 'archive', 'notes', 'extra', 'source']) {
    const f = built(t);
    if (kind === 'metadata') {
      const p = join(f.output, 'release.json'), r = JSON.parse(readFileSync(p)); r.commit = 'b'.repeat(40); writeFileSync(p, JSON.stringify(r));
    } else if (kind === 'checksum') writeFileSync(join(f.record.assets, `${f.record.archive}.sha256`), 'wrong');
    else if (kind === 'archive') writeFileSync(join(f.record.assets, f.record.archive), 'wrong');
    else if (kind === 'notes') writeFileSync(f.record.notesFile, 'wrong');
    else if (kind === 'extra') writeFileSync(join(f.record.assets, 'private.json'), 'wrong');
    else writeFileSync(join(f.root, 'plugin/src/unreviewed.mjs'), 'export default 1;');
    assert.throws(() => verifyRelease(f), /RELEASE_|UNEXPECTED_RELEASE/);
  }
});

test('manual dispatch, branches and invalid contexts cannot reach publication', () => {
  const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/v0.1.0-rc.2',
    RELEASE_TAG: 'v0.1.0-rc.2', RELEASE_COMMIT: commit, GITHUB_REPOSITORY: 'owner/repo' };
  assert.equal(publicationContext(env).tag, 'v0.1.0-rc.2');
  for (const change of [{ GITHUB_ACTIONS: 'false' }, { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { GITHUB_REF: 'refs/heads/main' }, { GITHUB_REPOSITORY: '../repo' }, { RELEASE_COMMIT: 'main' }])
    assert.throws(() => publicationContext({ ...env, ...change }), /PUBLICATION_CONTEXT_FORBIDDEN/);
});

test('new releases upload to draft and verify before the only publication write', t => {
  const { record } = built(t), f = fakeGithub(record);
  assert.equal(publishRelease({ record, github: f.github }).status, 'published');
  assert.equal(f.publications, 1);
  assert.deepEqual(f.calls, ['tag', 'inspect', 'create', 'inspect', 'verify:2', 'tag', 'publish', 'inspect', 'verify:2']);
  f.calls.length = 0;
  assert.equal(publishRelease({ record, github: f.github }).status, 'already-published');
  assert.equal(f.publications, 1); assert(!f.calls.includes('create')); assert(!f.calls.includes('publish'));
});

test('only matching drafts resume missing uploads and existing bytes must verify first', t => {
  const { record } = built(t), f = fakeGithub(record); f.github.createDraft();
  f.release.assets.pop(); f.calls.length = 0;
  assert.equal(publishRelease({ record, github: f.github }).status, 'published');
  assert(f.calls.indexOf('verify:1') < f.calls.indexOf('upload'));
  assert(f.calls.indexOf('verify:2') < f.calls.indexOf('publish'));
});

test('foreign notes, unexpected assets and moved tags never get overwritten or published', t => {
  for (const kind of ['notes', 'asset', 'tag', 'bytes']) {
    const { record } = built(t), f = fakeGithub(record); f.github.createDraft(); f.calls.length = 0;
    if (kind === 'notes') f.release.body = 'Manual draft';
    if (kind === 'asset') f.release.assets.push({ name: 'other.tgz', state: 'uploaded' });
    if (kind === 'tag') f.tag = 'b'.repeat(40);
    if (kind === 'bytes') f.github.verifyAssets = () => { throw new Error('REMOTE_ASSET_DIGEST_MISMATCH'); };
    assert.throws(() => publishRelease({ record, github: f.github }));
    assert.equal(f.publications, 0); assert(!f.calls.includes('upload')); assert(!f.calls.includes('create'));
  }
});

test('lost publication acknowledgement is read back without another publish request', t => {
  const { record } = built(t), f = fakeGithub(record); f.losePublishAck();
  assert.equal(publishRelease({ record, github: f.github }).status, 'published');
  assert.equal(f.publications, 1);
});

test('lost draft acknowledgement stops writes and an explicit rerun resumes the matching partial draft', t => {
  const { record } = built(t), f = fakeGithub(record), create = f.github.createDraft;
  f.github.createDraft = () => { create(); f.release.assets.pop(); throw new Error('LOST_CREATE_ACK'); };
  assert.throws(() => publishRelease({ record, github: f.github }), /LOST_CREATE_ACK/);
  assert.equal(f.publications, 0); assert.equal(f.calls.filter(call => call === 'create').length, 1);
  f.github.createDraft = create;
  assert.equal(publishRelease({ record, github: f.github }).status, 'published');
  assert.equal(f.calls.filter(call => call === 'create').length, 1);
});

test('a tag moved during draft upload blocks final publication', t => {
  const { record } = built(t), f = fakeGithub(record); let reads = 0;
  f.github.tagCommit = () => ++reads === 1 ? commit : 'b'.repeat(40);
  assert.throws(() => publishRelease({ record, github: f.github }), /REMOTE_TAG_MOVED/);
  assert.equal(f.publications, 0); assert.equal(f.release.draft, true);
});

test('GitHub adapter resolves annotated tags and paginates draft discovery', t => {
  const { record } = built(t), calls = [], tagSHA = 'b'.repeat(40);
  const release = { tag_name: record.tag, draft: true };
  const adapter = githubCLI('owner/repo', args => {
    calls.push(args); const path = args[3];
    const body = path.endsWith(`/git/ref/tags/${record.tag}`) ? { object: { type: 'tag', sha: tagSHA } }
      : path.endsWith(`/git/tags/${tagSHA}`) ? { object: { type: 'commit', sha: commit } }
      : path.endsWith('page=1') ? Array.from({ length: 100 }, () => ({ tag_name: 'other' })) : [release];
    return { status: 0, stdout: `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(body)}` };
  });
  assert.equal(adapter.tagCommit(record.tag), commit);
  assert.deepEqual(adapter.inspect(record.tag), release);
  assert.equal(calls.filter(args => args[3].includes('releases?')).length, 2);
});

test('GitHub adapter uses verify-tag, draft uploads and never clobbers existing assets', t => {
  for (const version of ['0.1.0-rc.2', '0.1.0']) {
    const { record } = built(t, version), calls = [];
    const adapter = githubCLI('owner/repo', args => { calls.push(args); return { status: 0, stdout: '' }; });
    adapter.createDraft(record); adapter.uploadMissing(record, [record.archive]); adapter.publish(record);
    assert(calls[0].includes('--draft')); assert(calls[0].includes('--verify-tag'));
    assert(calls[2].includes('--verify-tag')); assert(calls[2].includes('--draft=false'));
    assert(calls[2].includes(`--latest=${!record.prerelease}`));
    assert(!calls.flat().includes('--clobber'));
  }
});

test('remote assets must download as exactly the locally verified bytes', t => {
  const { record } = built(t);
  const assets = [record.archive, `${record.archive}.sha256`].map(name =>
    ({ name, size: readFileSync(join(record.assets, name)).length }));
  let corrupt = false;
  const adapter = githubCLI('owner/repo', args => {
    assert.deepEqual(args.slice(0, 2), ['release', 'download']);
    const directory = args[args.indexOf('--dir') + 1];
    for (const asset of assets) writeFileSync(join(directory, asset.name),
      corrupt ? Buffer.from('changed') : readFileSync(join(record.assets, asset.name)));
    return { status: 0, stdout: '' };
  });
  adapter.verifyAssets(record, assets);
  corrupt = true;
  assert.throws(() => adapter.verifyAssets(record, assets), /REMOTE_ASSET_DIGEST_MISMATCH/);
});

test('workflow publishes only tag pushes after the reused six-platform validation and verified build', () => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8'));
  const platforms = parse(readFileSync(new URL('../.github/workflows/platforms.yml', import.meta.url), 'utf8'));
  assert.deepEqual(workflow.on.push.tags, ['v*']);
  assert.equal(workflow.permissions.contents, 'read');
  assert.equal(workflow.jobs.publish.permissions.contents, 'write');
  assert.equal(workflow.jobs.validate.uses, './.github/workflows/platforms.yml');
  assert.equal(platforms.jobs.platform.strategy.matrix.include.length, 6);
  assert('workflow_call' in platforms.on);
  assert.deepEqual(workflow.jobs.publish.needs, ['plan', 'validate', 'build']);
  assert.match(workflow.jobs.publish.if, /github.event_name == 'push'/);
  assert.deepEqual(workflow.jobs.build.needs, ['plan']);
  assert.equal(workflow.on.workflow_dispatch.inputs.macos_arm64_runner.default, 'macos-26');
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.macos_arm64_runner.options, ['macos-26', 'macos-15']);
  assert(platforms.on.push.paths.includes('.github/workflows/release.yml'));
  assert.equal(workflow.jobs.build.outputs.artifact_id, '${{ steps.distribution.outputs.artifact-id }}');
  const upload = workflow.jobs.build.steps.find(step => step.id === 'distribution');
  assert.match(upload.with.name, /github.run_attempt/);
  const download = workflow.jobs.publish.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
  assert.equal(download.with['artifact-ids'], '${{ needs.build.outputs.artifact_id }}');
  for (const job of Object.values(workflow.jobs)) for (const step of job.steps ?? [])
    if (step.uses) assert.match(step.uses, /@[a-f0-9]{40}$/);
});
