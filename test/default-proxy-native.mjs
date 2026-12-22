// Explicit isolated native CLI validation. It never opens the user's profile.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { createLocalAccountConnection } from '../plugin/src/page-account-connection.mjs';
const binary = process.argv[2];
assert(binary?.startsWith('/') && process.argv.length === 3);
const root = temporaryPrivateDirectory(tmpdir(), 'mps-native-default-');
const configBase = join(root, 'config'), config = join(configBase, 'magpie'), home = join(root, 'home');
for (const path of [configBase, config, home]) mkdirSync(path, { mode: 0o700 });
const original = { proxy: 'direct', noAutoUpdate: true, noAutoDownload: true, noAccountDiscovery: true,
  gatewayMode: 'off', pluginProxy: 'http://127.0.0.1:9', updateProxy: 'http://127.0.0.1:9' };
writeFileSync(join(config, 'settings.json'), JSON.stringify(original), { mode: 0o600 });
const providers = '{"providers":[]}'; writeFileSync(join(config, 'providers.json'), providers, { mode: 0o600 });
const env = { ...process.env, HOME: home, USERPROFILE: home, CFFIXED_USER_HOME: home,
  XDG_CONFIG_HOME: configBase, XDG_CACHE_HOME: join(root, 'cache'), XDG_DATA_HOME: join(root, 'data'),
  XDG_STATE_HOME: join(root, 'state'), MAGPIE_NO_ACCOUNTS: '1', MAGPIE_NO_KEYCHAIN: '1',
  MAGPIE_EXE: binary, MAGPIE_ADDR: '127.0.0.1:3425' };
try {
  const where = execFileSync(binary, ['data', 'where'], { env, encoding: 'utf8', timeout: 30000 });
  assert(where.split(/\r?\n/).some(line => line === `files: ${config}`), 'native CLI did not select isolated config');
  const connector = createLocalAccountConnection({ binary, address: env.MAGPIE_ADDR, configDirectory: config, env });
  assert.equal(await connector.readDefaultProxy(), 'direct');
  const managed = 'http://magpie:' + 'a'.repeat(43) + '@127.0.0.1:24001';
  await connector.writeDefaultProxy(managed); assert.equal(await connector.readDefaultProxy(), managed);
  await connector.writeDefaultProxy(''); assert.equal(await connector.readDefaultProxy(), '');
  await connector.writeDefaultProxy('direct'); assert.equal(await connector.readDefaultProxy(), 'direct');
  const after = JSON.parse(readFileSync(join(config, 'settings.json'), 'utf8'));
  for (const [key, value] of Object.entries(original)) assert.equal(after[key], value, `unrelated setting ${key} changed`);
  assert.equal(readFileSync(join(config, 'providers.json'), 'utf8'), providers);
  console.log('PASS installed official CLI isolated proxy read, authenticated value write, readback and original restore');
  console.log('PASS provider configuration and unrelated native proxy settings remain unchanged');
} finally { rmSync(root, { recursive: true, force: true }); }
