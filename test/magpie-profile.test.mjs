import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMagpieProfileManager, magpieProfileRoot } from '../plugin/src/magpie-profile.mjs';

function fixture() {
  const configDirectory = mkdtempSync(join(tmpdir(), 'mps-magpie-profile-'));
  const keys = new Map();
  const provider = {
    async read(name) {
      return keys.has(name) ? Uint8Array.from(keys.get(name)) : null;
    },
    async create(name, key) {
      await new Promise(resolve => setTimeout(resolve, 100));
      if (keys.has(name)) throw new Error('KEY_EXISTS');
      keys.set(name, Uint8Array.from(key));
    },
  };
  return {
    configDirectory,
    provider,
    cleanup() {
      for (const key of keys.values()) key.fill(0);
      keys.clear();
      rmSync(configDirectory, { recursive: true, force: true });
    },
  };
}

test('Magpie profile mapping is stable under its config root and private', () => {
  const f = fixture();
  try {
    const first = magpieProfileRoot(f.configDirectory);
    const second = magpieProfileRoot(f.configDirectory);
    expect(first).toBe(second);
  } finally {
    f.cleanup();
  }
});

test('same-host page initialization shares one profile store promise', async () => {
  const f = fixture();
  let store;
  try {
    const manager = createMagpieProfileManager({
      configDirectory: f.configDirectory,
      provider: f.provider,
    });
    const [first, second] = await Promise.all([manager.open(), manager.open()]);
    store = first;
    expect(second).toBe(first);
    expect(first.controlToken()).toBe(second.controlToken());
  } finally {
    store?.close();
    f.cleanup();
  }
});

test('independent host initializers converge on one profile and token', async () => {
  const f = fixture();
  let stores = [];
  try {
    const managers = [1, 2].map(() => createMagpieProfileManager({
      configDirectory: f.configDirectory,
      provider: f.provider,
    }));
    stores = await Promise.all(managers.map(manager => manager.open()));
    expect(stores[0].controlToken()).toBe(stores[1].controlToken());
  } finally {
    for (const store of stores) store.close();
    f.cleanup();
  }
});
