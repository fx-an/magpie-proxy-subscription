// Disposable acceptance server. Synthetic keys live only inside the supplied
// private test directory. Product entry points never import this file.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createMagpieProfileManager } from '../../plugin/src/magpie-profile.mjs';
import { startMagpiePageHost } from '../../plugin/src/page-host.mjs';
import { createBindingOperations } from '../../plugin/src/binding-operations.mjs';
import { createMagpieAdmin } from '../../plugin/src/magpie-admin.mjs';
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
const accountFile = join(root, 'synthetic-account-key.json');
const readAccount = () => existsSync(accountFile) ? JSON.parse(readFileSync(accountFile, 'utf8')) : null;
const accountConnector = process.env.MPS_AUTH_TEST_ACCOUNTS === '1' ? {
  async prepare() { return { name: `mps-subscription-${randomBytes(16).toString('hex')}`, adminKey: randomBytes(32).toString('base64url'),
    baseUrl: 'http://127.0.0.1:3425', id: 'synthetic-browser-key', before: [] }; },
  async connect(intent) { if (readAccount()) throw new Error('TEST_DUPLICATE_KEY'); writeFileSync(accountFile, JSON.stringify(intent), { mode: 0o600 }); return intent; },
  async verify(intent) { if (readAccount()?.adminKey !== intent.adminKey) throw new Error('ADMIN_UNAUTHORIZED'); return { baseUrl: intent.baseUrl }; },
  async remove(intent) { if (readAccount()?.id !== intent.id) throw new Error('TEST_KEY_MISMATCH'); writeFileSync(accountFile, 'null', { mode: 0o600 }); },
} : undefined;
const host = await startMagpiePageHost({ configDirectory: root, port: Number(port), authorizationProvider: provider,
  accountConnector, bindingFactory: accountConnector ? ({ store, baseUrl, adminKey }) => createBindingOperations({ store,
    admin: createMagpieAdmin({ baseUrl, adminKey, request: async url => {
      if (!url.endsWith('/providers')) throw new Error('UNEXPECTED_TEST_WRITE');
      return { providers: [{ id: 'codex', name: 'ChatGPT', chosen: [], account: { agent: 'codex',
        logins: [{ user: 'browser-test@example.invalid', agent: 'codex', on: true, active: true }] } }] };
    } }) }) : undefined,
  profileManager: createMagpieProfileManager({ configDirectory: root, provider }) });
writeFileSync(join(root, 'server.json'), JSON.stringify({ url: host.url, handoff: host.handoffPath }), { mode: 0o600 });
process.on('SIGTERM', () => host.close().then(() => process.exit(0)));
