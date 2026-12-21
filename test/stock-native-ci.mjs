// CI-only fixed official GUI acquisition and native page acceptance. Never
// imported by the product, never installs into a user's application directory.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';

assert.equal(process.env.CI, 'true', 'only disposable CI runners may use this native host probe');
assert.equal(typeof Bun, 'object', 'the pinned Bun runtime is required');
const assets = JSON.parse(readFileSync(new URL('./fixtures/magpie-v6758-assets.json', import.meta.url), 'utf8'));
const platform = `${process.platform}/${process.arch}`;
const asset = assets[platform];
assert(asset, 'unsupported stock host platform');
assert(!process.env.EXPECTED_PLATFORM || process.env.EXPECTED_PLATFORM === process.platform);
assert(!process.env.EXPECTED_ARCH || process.env.EXPECTED_ARCH === process.arch);
const root = temporaryPrivateDirectory(tmpdir(), 'mps-official-native-');
const repo = fileURLToPath(new URL('..', import.meta.url));
const runtime = join(repo, 'runtime');
const previous = new Set(existsSync(runtime) ? readdirSync(runtime) : []);
try {
  let url = new URL(asset.url), bytes;
  const signal = AbortSignal.timeout(120000);
  for (let hop = 0; hop < 6; hop++) {
    assert(url.protocol === 'https:' &&
      ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname));
    const response = await fetch(url, { redirect: 'manual', signal });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      assert(location);
      url = new URL(location, url);
      continue;
    }
    assert.equal(response.status, 200, 'official GUI download failed');
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.length;
      assert(size <= asset.size, 'official GUI exceeds fixed asset size');
      chunks.push(chunk);
    }
    bytes = Buffer.concat(chunks, size);
    break;
  }
  assert.equal(bytes?.length, asset.size);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), asset.sha256);
  const archive = join(root, asset.name);
  writeFileSync(archive, bytes, { flag: 'wx', mode: 0o600 });
  let binary = archive;
  if (process.platform === 'darwin') {
    execFileSync('/usr/bin/ditto', ['-x', '-k', archive, root], { stdio: 'inherit', timeout: 60000 });
    binary = join(root, 'magpie.app/Contents/MacOS/magpie');
    assert(existsSync(binary), 'fixed official archive has an unexpected app layout');
  } else if (process.platform === 'linux') chmodSync(binary, 0o700);
  console.log(`PASS official Magpie 0.1.6758 ${platform} GUI asset size and SHA-256 verified`);
  execFileSync(process.execPath, [
    fileURLToPath(new URL('./page-installed-accounts.mjs', import.meta.url)), binary, '--ci',
  ], { stdio: 'inherit', timeout: 360000, env: { ...process.env,
    MPS_MAGPIE_ASSET_ROOT: root,
    WEBKIT_DISABLE_COMPOSITING_MODE: '1', WEBKIT_DISABLE_DMABUF_RENDERER: '1',
  } });
  execFileSync(process.execPath, [
    fileURLToPath(new URL('./page-installed-accounts.mjs', import.meta.url)), binary, '--ci-authorization',
  ], { stdio: 'inherit', timeout: 360000, env: { ...process.env,
    MPS_MAGPIE_ASSET_ROOT: root,
    WEBKIT_DISABLE_COMPOSITING_MODE: '1', WEBKIT_DISABLE_DMABUF_RENDERER: '1',
  } });
  execFileSync(process.execPath, [
    fileURLToPath(new URL('./package-install-isolated.mjs', import.meta.url)), binary, '--ci',
  ], { stdio: 'inherit', timeout: 360000, env: { ...process.env, MPS_MAGPIE_ASSET_ROOT: root } });
} catch (error) {
  if (existsSync(runtime)) {
    for (const name of readdirSync(runtime).filter(name =>
      name.startsWith('installed-accounts-') && !previous.has(name))) {
      for (const file of ['result.json', 'magpie.log', 'proof.json']) {
        const path = join(runtime, name, file);
        if (existsSync(path)) console.error(`Synthetic ${file}\n${readFileSync(path, 'utf8').slice(-12000)}`);
      }
    }
  }
  throw error;
} finally {
  rmSync(root, { recursive: true, force: true });
}
