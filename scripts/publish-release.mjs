import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyRelease } from './release-artifacts.mjs';

function requireValue(ok, code) { if (!ok) throw new Error(code); }
export function publicationContext(env) {
  requireValue(env.GITHUB_ACTIONS === 'true' && env.GITHUB_EVENT_NAME === 'push' &&
    env.GITHUB_REF === `refs/tags/${env.RELEASE_TAG}` &&
    env.RELEASE_COMMIT?.length === 40 && /^[a-f0-9]{40}$/.test(env.RELEASE_COMMIT) &&
    /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(env.GITHUB_REPOSITORY ?? '') &&
    env.GITHUB_REPOSITORY.trim() === env.GITHUB_REPOSITORY &&
    !['.', '..'].includes(env.GITHUB_REPOSITORY.split('/')[1]),
    'PUBLICATION_CONTEXT_FORBIDDEN');
  return { tag: env.RELEASE_TAG, commit: env.RELEASE_COMMIT, repository: env.GITHUB_REPOSITORY };
}

export function publishRelease({ record, github }) {
  const notes = readFileSync(record.notesFile, 'utf8').trim();
  function checkTag() { requireValue(github.tagCommit(record.tag) === record.commit, 'REMOTE_TAG_MOVED'); }
  function checkRelease(release) {
    requireValue(release?.tag_name === record.tag && release.prerelease === record.prerelease &&
      release.body?.trim() === notes, 'EXISTING_RELEASE_CONFLICT');
    const expected = [record.archive, `${record.archive}.sha256`];
    const assets = release.assets ?? [];
    requireValue(assets.length <= 2 && new Set(assets.map(asset => asset.name)).size === assets.length &&
      assets.every(asset => expected.includes(asset.name) && asset.state === 'uploaded'),
      'EXISTING_RELEASE_ASSET_CONFLICT');
    github.verifyAssets(record, assets);
    return expected.filter(name => !assets.some(asset => asset.name === name));
  }
  checkTag();
  let release = github.inspect(record.tag);
  if (!release) {
    // A failed acknowledgement leaves a draft for explicit rerun. No release
    // or upload write is automatically replayed in this invocation.
    github.createDraft(record);
    release = github.inspect(record.tag);
  }
  let missing = checkRelease(release);
  if (!release.draft) {
    requireValue(missing.length === 0, 'PUBLISHED_RELEASE_INCOMPLETE');
    return { status: 'already-published', url: release.html_url };
  }
  if (missing.length) {
    github.uploadMissing(record, missing);
    release = github.inspect(record.tag);
    requireValue(release?.draft === true, 'RELEASE_CHANGED_DURING_UPLOAD');
    missing = checkRelease(release);
  }
  requireValue(missing.length === 0, 'RELEASE_ASSETS_INCOMPLETE');
  checkTag();
  try { github.publish(record); }
  catch (error) {
    // Publishing may have succeeded despite a lost response. Reconcile once,
    // never submit another publication request here.
    release = github.inspect(record.tag);
    if (!release || release.draft) throw error;
  }
  release = github.inspect(record.tag);
  requireValue(release && !release.draft && checkRelease(release).length === 0, 'PUBLICATION_UNCONFIRMED');
  return { status: 'published', url: release.html_url };
}

export function githubCLI(repository, run = args => spawnSync('gh', args, {
  encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024,
  env: { ...process.env, GH_HOST: 'github.com' },
})) {
  function command(args) {
    const result = run(args);
    if (result.status !== 0) throw new Error('GITHUB_RELEASE_COMMAND_FAILED');
    return result.stdout;
  }
  function json(path, optional = false) {
    const result = run(['api', '--hostname', 'github.com', path, '--include']);
    const status = result.stdout?.match(/^HTTP\/[\d.]+ (\d{3})/m)?.[1];
    if (optional && status === '404') return null;
    requireValue(result.status === 0 && status === '200', 'GITHUB_RELEASE_READ_FAILED');
    const separator = result.stdout.search(/\r?\n\r?\n/);
    requireValue(separator !== -1, 'GITHUB_RELEASE_RESPONSE_INVALID');
    return JSON.parse(result.stdout.slice(separator).trim());
  }
  const adapter = {
    inspect(tag) {
      // The releases list includes drafts visible to this token. Paginate so
      // rerunning an older tag cannot mistake an existing release for absence.
      for (let page = 1; ; page++) {
        const rows = json(`repos/${repository}/releases?per_page=100&page=${page}`);
        requireValue(Array.isArray(rows), 'GITHUB_RELEASE_RESPONSE_INVALID');
        const found = rows.find(row => row.tag_name === tag);
        if (found) return found;
        if (rows.length < 100) return null;
      }
    },
    tagCommit(tag) {
      let object = json(`repos/${repository}/git/ref/tags/${tag}`).object;
      for (let i = 0; object?.type === 'tag' && i < 5; i++) {
        requireValue(/^[a-f0-9]{40}$/.test(object.sha), 'INVALID_REMOTE_TAG');
        object = json(`repos/${repository}/git/tags/${object.sha}`).object;
      }
      requireValue(object?.type === 'commit' && /^[a-f0-9]{40}$/.test(object.sha), 'INVALID_REMOTE_TAG');
      return object.sha;
    },
    createDraft(record) {
      command(['release', 'create', record.tag, join(record.assets, record.archive),
        join(record.assets, `${record.archive}.sha256`), '--repo', repository, '--verify-tag',
        '--target', record.commit, '--draft', '--latest=false', `--prerelease=${record.prerelease}`,
        '--title', `Magpie Proxy Subscription ${record.version}`, '--notes-file', record.notesFile]);
    },
    uploadMissing(record, names) {
      command(['release', 'upload', record.tag, ...names.map(name => join(record.assets, name)), '--repo', repository]);
    },
    verifyAssets(record, assets) {
      if (!assets.length) return;
      const directory = mkdtempSync(join(tmpdir(), 'mps-release-download-'));
      try {
        command(['release', 'download', record.tag, '--repo', repository, '--dir', directory,
          ...assets.flatMap(asset => ['--pattern', asset.name])]);
        for (const asset of assets) {
          const expected = readFileSync(join(record.assets, asset.name));
          requireValue(asset.size === expected.length &&
            readFileSync(join(directory, asset.name)).equals(expected), 'REMOTE_ASSET_DIGEST_MISMATCH');
        }
      } finally { rmSync(directory, { recursive: true, force: true }); }
    },
    publish(record) {
      command(['release', 'edit', record.tag, '--repo', repository, '--verify-tag', '--draft=false',
        `--prerelease=${record.prerelease}`, `--latest=${!record.prerelease}`]);
    },
  };
  return adapter;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { tag, commit, repository } = publicationContext(process.env);
  const record = verifyRelease({ tag, commit, output: resolve(process.argv[2]) });
  console.log(JSON.stringify(publishRelease({ record, github: githubCLI(repository) }), null, 2));
}
