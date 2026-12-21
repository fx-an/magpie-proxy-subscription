// Disposable acceptance server. Synthetic keys live only inside the supplied
// private test directory. Product entry points never import this file.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMagpieProfileManager } from '../../plugin/src/magpie-profile.mjs';
import { startMagpiePageHost } from '../../plugin/src/page-host.mjs';
const [root, port = '0'] = process.argv.slice(2);
const keyFile = join(root, 'synthetic-keys.json');
const provider = {
  async read(id) { const values = existsSync(keyFile) ? JSON.parse(readFileSync(keyFile, 'utf8')) : {}; return values[id] ? Buffer.from(values[id], 'base64url') : null; },
  async create(id, key) {
    const values = existsSync(keyFile) ? JSON.parse(readFileSync(keyFile, 'utf8')) : {};
    if (values[id]) throw new Error('TEST_KEY_EXISTS');
    values[id] = key.toString('base64url'); writeFileSync(keyFile, JSON.stringify(values), { mode: 0o600 });
  },
};
const host = await startMagpiePageHost({ configDirectory: root, port: Number(port), authorizationProvider: provider,
  profileManager: createMagpieProfileManager({ configDirectory: root, provider }) });
writeFileSync(join(root, 'server.json'), JSON.stringify({ url: host.url, handoff: host.handoffPath }), { mode: 0o600 });
process.on('SIGTERM', () => host.close().then(() => process.exit(0)));
