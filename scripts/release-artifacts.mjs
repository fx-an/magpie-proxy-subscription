import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync, mkdirSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { distributionVersion } from './release-version.mjs';
import { buildPluginPackage } from './package-plugin.mjs';

export const repositoryRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const sha = value => createHash('sha256').update(value).digest('hex');
function requireValue(ok, code = 'INVALID_RELEASE_INPUT') { if (!ok) throw new Error(code); }

export function releasePlan({ root = repositoryRoot, tag, commit } = {}) {
  requireValue(typeof tag === 'string' && tag.startsWith('v'));
  requireValue(typeof commit === 'string' && commit.length === 40 && /^[a-f0-9]{40}$/.test(commit));
  const manifest = JSON.parse(readFileSync(join(root, 'plugin/package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(root, 'plugin/package-lock.json'), 'utf8'));
  const version = distributionVersion(tag.slice(1));
  requireValue(version.stage !== 'development-validation-only', 'DEVELOPMENT_RELEASE_FORBIDDEN');
  requireValue(manifest.name === 'magpie-proxy-subscription' && manifest.private === true &&
    manifest.version === version.version && lock.version === version.version &&
    lock.name === manifest.name && lock.packages?.['']?.name === manifest.name &&
    lock.packages[''].version === version.version, 'RELEASE_VERSION_MISMATCH');
  const notesPath = join(root, 'docs/releases', `${version.version}.md`);
  const notesStat = lstatSync(notesPath);
  requireValue(notesStat.isFile() && !notesStat.isSymbolicLink() && notesStat.size <= 64 * 1024);
  const notes = readFileSync(notesPath, 'utf8').trim();
  requireValue(notes.startsWith(`# Magpie Proxy Subscription ${version.version}\n`) &&
    !/<!-- magpie-release:/.test(notes), 'INVALID_RELEASE_NOTES');
  return { name: manifest.name, ...version, tag, commit, notes };
}

export function buildRelease({ root = repositoryRoot, tag, commit, output } = {}) {
  const plan = releasePlan({ root, tag, commit });
  requireValue(typeof output === 'string' && readdirSync(output).length === 0, 'RELEASE_OUTPUT_NOT_EMPTY');
  const first = buildPluginPackage({ root, output: join(output, 'first') });
  const second = buildPluginPackage({ root, output: join(output, 'second') });
  requireValue(readFileSync(first.archive).equals(readFileSync(second.archive)), 'NON_REPRODUCIBLE_RELEASE');
  const archive = basename(first.archive), assets = join(output, 'assets');
  mkdirSync(assets);
  writeFileSync(join(assets, archive), readFileSync(first.archive));
  writeFileSync(join(assets, `${archive}.sha256`), `${first.sha256}  ${archive}\n`);
  const record = { tag, commit, version: plan.version, prerelease: plan.prerelease,
    archive, sha256: first.sha256, size: first.size };
  writeFileSync(join(output, 'release.json'), JSON.stringify(record, null, 2) + '\n');
  writeFileSync(join(output, 'release-notes.md'),
    `${plan.notes}\n\nSHA-256\n\n\`\`\`text\n${first.sha256}  ${archive}\n\`\`\`\n\n<!-- magpie-release:${commit} -->\n`);
  return verifyRelease({ root, tag, commit, output });
}

export function verifyRelease({ root = repositoryRoot, tag, commit, output } = {}) {
  const plan = releasePlan({ root, tag, commit });
  const record = JSON.parse(readFileSync(join(output, 'release.json'), 'utf8'));
  requireValue(record.tag === tag && record.commit === commit && record.version === plan.version &&
    record.prerelease === plan.prerelease && /^[a-f0-9]{64}$/.test(record.sha256) &&
    record.archive === `${plan.name}-${plan.version}-${record.sha256.slice(0, 12)}.tgz`,
    'RELEASE_METADATA_MISMATCH');
  const assets = join(output, 'assets');
  requireValue(readdirSync(assets).sort().join(',') === [record.archive, `${record.archive}.sha256`].sort().join(','),
    'UNEXPECTED_RELEASE_ASSET');
  for (const name of [record.archive, `${record.archive}.sha256`]) {
    const stat = lstatSync(join(assets, name));
    requireValue(stat.isFile() && !stat.isSymbolicLink(), 'UNSAFE_RELEASE_ASSET');
  }
  const bytes = readFileSync(join(assets, record.archive));
  requireValue(sha(bytes) === record.sha256 && bytes.length === record.size, 'RELEASE_DIGEST_MISMATCH');
  requireValue(readFileSync(join(assets, `${record.archive}.sha256`), 'utf8') ===
    `${record.sha256}  ${record.archive}\n`, 'RELEASE_CHECKSUM_MISMATCH');
  requireValue(readFileSync(join(output, 'release-notes.md'), 'utf8') ===
    `${plan.notes}\n\nSHA-256\n\n\`\`\`text\n${record.sha256}  ${record.archive}\n\`\`\`\n\n<!-- magpie-release:${commit} -->\n`,
    'RELEASE_NOTES_MISMATCH');
  const fresh = mkdtempSync(join(tmpdir(), 'mps-release-source-'));
  try {
    requireValue(buildPluginPackage({ root, output: fresh }).sha256 === record.sha256, 'RELEASE_SOURCE_MISMATCH');
  } finally { rmSync(fresh, { recursive: true, force: true }); }
  return { ...record, assets, notesFile: join(output, 'release-notes.md') };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, tag, commit, directory] = process.argv.slice(2);
  const output = directory && resolve(directory);
  let result;
  if (command === 'plan') result = releasePlan({ tag, commit });
  else if (command === 'build') { mkdirSync(output, { recursive: true }); result = buildRelease({ tag, commit, output }); }
  else if (command === 'verify') result = verifyRelease({ tag, commit, output });
  else throw new Error('INVALID_RELEASE_COMMAND');
  console.log(JSON.stringify(result, null, 2));
}
