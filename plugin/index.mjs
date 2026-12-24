// A new install can open its page immediately. Explicitly disabled capabilities
// stay disabled; account authorization and core downloads remain user actions.
let pageHost;
async function initialize(_input, options) {
  options = { experimentalPageService: true, profileEnabled: true,
    runtimeEnabled: true, accountsEnabled: true, port: 3477, ...options };
  if (options?.experimentalPageService !== true) return {};
  if (!pageHost) {
    pageHost = import('./src/page-host.mjs')
      .then(async ({ startMagpiePageHost }) => {
        let profileManager, backendFactory, bindingFactory, accountConnector, resumeConfigured = false;
        if (options.profileEnabled === true) {
          const { createMagpieProfileManager } = await import('./src/magpie-profile.mjs');
          profileManager = createMagpieProfileManager();
          if (options.runtimeEnabled === true || options.accountsEnabled === true) {
            const { createLocalAccountConnection } = await import('./src/page-account-connection.mjs');
            accountConnector = createLocalAccountConnection({ configDirectory: process.cwd() });
          }
          if (options.runtimeEnabled === true) {
            const { createPageBackend } = await import('./src/page-backend.mjs');
            backendFactory = async store => {
              const backend = createPageBackend({ root: profileManager.root, store, defaultConnector: accountConnector });
              await backend.initialize();
              return backend;
            };
            const { existsSync } = await import('node:fs');
            const { join } = await import('node:path');
            resumeConfigured = existsSync(join(profileManager.root, 'default', 'profile.sqlite'));
          }
          if (options.accountsEnabled === true) {
            const { createBindingOperations } = await import('./src/binding-operations.mjs');
            const { createMagpieAdmin } = await import('./src/magpie-admin.mjs');
            bindingFactory = ({ store, baseUrl, adminKey }) => createBindingOperations({
              store, admin: createMagpieAdmin({ baseUrl, adminKey }),
            });
          }
        }
        return startMagpiePageHost({ port: options.port, profileManager, backendFactory, bindingFactory,
          accountConnector: options.accountsEnabled === true ? accountConnector : undefined, resumeConfigured });
      })
      .catch(error => { pageHost = undefined; throw error; });
  }
  await pageHost;
  return {};
}

// Stock otherwise invokes every exported function as a plugin initializer.
export default Object.freeze({ server: initialize });

export async function openProfile(directory, key) {
  const { openStore } = await import('./src/store.mjs');
  return openStore(directory, key);
}

export async function profileBackend() {
  return import('./src/managed.mjs');
}

export async function coreBackend() {
  return import('./src/core-backend.mjs');
}
