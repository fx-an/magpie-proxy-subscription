// Build a deterministic, offline validation distribution. Nothing is uploaded
// or published. Only enumerated product files and the pinned YAML dependency
// can enter the archive. Core binaries, profiles and handoffs are excluded.
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { readFileSync, lstatSync, readdirSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { distributionVersion } from './release-version.mjs';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
function requireValue(ok) { if (!ok) throw new Error('INVALID_PACKAGE_INPUT'); }
export function compressDistribution(bytes) {
  const archive = gzipSync(bytes, { level: 9 });
  // RFC 1952 OS=255 (unknown). Bun otherwise embeds the build OS here,
  // producing different archive digests for identical tar bytes.
  archive[9] = 255;
  return archive;
}
function tarFile(path, data) {
  const name = Buffer.from(path);
  requireValue(name.length < 100 && /^[A-Za-z0-9_./-]+$/.test(path) && !path.split('/').includes('..'));
  const header = Buffer.alloc(512);
  name.copy(header);
  const octal = (offset, size, value) => header.write(value.toString(8).padStart(size - 1, '0') + '\0', offset, size);
  octal(100, 8, 0o644); octal(108, 8, 0); octal(116, 8, 0);
  octal(124, 12, data.length); octal(136, 12, 0);
  header.fill(0x20, 148, 156); header[156] = 0x30;
  header.write('ustar\0', 257, 6); header.write('00', 263, 2);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return Buffer.concat([header, data, Buffer.alloc((512 - data.length % 512) % 512)]);
}
export function buildPluginPackage({ root = repo, output } = {}) {
  requireValue(typeof output === 'string' && isAbsolute(output));
  const plugin = join(root, 'plugin');
  const manifest = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'));
  requireValue(manifest.name === 'magpie-proxy-subscription' && manifest.private === true);
  const { stage } = distributionVersion(manifest.version);
  const lock = JSON.parse(readFileSync(join(plugin, 'package-lock.json'), 'utf8'));
  requireValue(lock.name === manifest.name && lock.version === manifest.version &&
    lock.packages?.['']?.name === manifest.name && lock.packages[''].version === manifest.version);
  const yaml = JSON.parse(readFileSync(join(plugin, 'node_modules/yaml/package.json'), 'utf8'));
  requireValue(yaml.name === 'yaml' && yaml.version === '2.9.1' && yaml.license === 'ISC' &&
    lock.packages['node_modules/yaml'].version === yaml.version &&
    lock.packages['node_modules/yaml'].integrity.startsWith('sha512-'));
  requireValue(readFileSync(join(plugin, 'LICENSE')).equals(readFileSync(join(root, 'LICENSE'))));
  requireValue(readFileSync(join(plugin, 'third-party/YAML-ISC.txt')).equals(readFileSync(join(plugin, 'node_modules/yaml/LICENSE'))));
  const entries = [];
  function collect(path) {
    const absolute = join(plugin, path), stat = lstatSync(absolute);
    requireValue(!stat.isSymbolicLink());
    if (stat.isDirectory()) {
      for (const item of readdirSync(absolute).sort()) collect(`${path}/${item}`);
    } else {
      requireValue(stat.isFile() && stat.nlink === 1 && stat.size <= 4 * 1024 * 1024);
      entries.push({ path, bytes: readFileSync(absolute) });
    }
  }
  for (const path of ['package.json', 'package-lock.json', 'index.mjs', 'pair.mjs', 'README.md', 'LICENSE',
    'THIRD_PARTY_NOTICES.md', 'src', 'page', 'service', 'third-party', 'node_modules/yaml']) collect(path);
  entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  requireValue(entries.length > 20 && entries.every(row => !/(?:^|\/)(?:runtime|\.git|\.env|key\.ref|profile\.sqlite)(?:\/|$)/.test(row.path)));
  const metadata = { name: manifest.name, version: manifest.version, stage,
    coreBundled: false, files: entries.map(({ path, bytes }) => ({ path, size: bytes.length, sha256: sha(bytes) })) };
  entries.push({ path: 'DISTRIBUTION.json', bytes: Buffer.from(JSON.stringify(metadata, null, 2) + '\n') });
  const archive = compressDistribution(Buffer.concat([...entries.map(row => tarFile(`package/${row.path}`, row.bytes)), Buffer.alloc(1024)]));
  mkdirSync(output, { recursive: true });
  const name = `${manifest.name}-${manifest.version}-${sha(archive).slice(0, 12)}.tgz`;
  const path = join(output, name);
  if (existsSync(path)) requireValue(readFileSync(path).equals(archive));
  else writeFileSync(path, archive, { flag: 'wx', mode: 0o600 });
  writeFileSync(`${path}.sha256`, `${sha(archive)}  ${name}\n`, { mode: 0o600 });
  return { archive: path, sha256: sha(archive), size: archive.length, files: entries.length, stage: metadata.stage };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = process.argv[2] ? resolve(process.argv[2]) : join(repo, 'runtime/package-validation');
  // The command always creates a local validation artifact, never a release.
  console.log(JSON.stringify(buildPluginPackage({ output }), null, 2));
}
