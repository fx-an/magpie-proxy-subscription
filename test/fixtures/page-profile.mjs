// Test-only backend adapter. Persists synthetic keys in an isolated test
// directory so the official-host restart experiment can reopen its profile.
// This module is never imported by the product entry point.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMagpieProfileManager } from '../../plugin/src/magpie-profile.mjs';
import { systemKeys } from '../../plugin/src/managed.mjs';
import { startMagpiePageHost } from '../../plugin/src/page-host.mjs';

export function populateProfileFixture(store, configDirectory, { exitPort = 29111 } = {}) {
  if (store.view().sources.length === 0) {
    const source = store.addSource('<img src=x onerror=alert(1)>', 'https://catalog.invalid/?token=synthetic-url-canary');
    store.publishSubscription(store.beginRefresh(source), JSON.stringify({
      proxies: [{ name: 'Synthetic Node', type: 'socks5', server: 'proxy.invalid', port: 1080,
        username: 'synthetic-user', password: 'synthetic-node-canary' }],
    }));
    const row = store.view().nodes[0];
    store.createExit('Synthetic Exit', { source, revision: row.revision, node: row.id }, exitPort);
  }
  writeFileSync(join(configDirectory, 'page-profile-test-private.json'), JSON.stringify({
    controlToken: store.controlToken(), source: 'synthetic-url-canary',
    node: 'synthetic-node-canary', exit: store.material(store.view().exits[0].id, 1).auth,
  }), { mode: 0o600 });
}

export async function startProfileFixture({ configDirectory = process.cwd(), port } = {}) {
  const keyFile = join(configDirectory, 'page-profile-test-keys.json');
  const provider = systemKeys({
    get({ name }) {
      return existsSync(keyFile) ? JSON.parse(readFileSync(keyFile, 'utf8'))[name] ?? null : null;
    },
    set({ name, value }) {
      const keys = existsSync(keyFile) ? JSON.parse(readFileSync(keyFile, 'utf8')) : {};
      if (Object.hasOwn(keys, name)) throw new Error('TEST_KEY_EXISTS');
      keys[name] = value;
      writeFileSync(keyFile, JSON.stringify(keys), { mode: 0o600 });
    },
  });
  const manager = createMagpieProfileManager({ configDirectory, provider });
  return startMagpiePageHost({ localAccess: false, configDirectory, port, profileManager: {
    async open() {
      const store = await manager.open();
      try {
        populateProfileFixture(store, configDirectory);
        return store;
      } catch (error) {
        store.close();
        throw error;
      }
    },
  } });
}
