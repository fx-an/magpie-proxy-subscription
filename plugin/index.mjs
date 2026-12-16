// Loading the plugin, including from a CLI host, must not activate a profile.
export default async function initialize() {
  return {};
}

// Backend-only entry. The host adapter must supply a trusted directory and key.
export async function openProfile(directory, key) {
  const { openStore } = await import('./src/store.mjs');
  return openStore(directory, key);
}

// No implicit host discovery, profile creation or Keychain access on load.
export async function profileBackend() {
  return import('./src/managed.mjs');
}

// Loading this API does not locate, download, install or execute a core.
export async function coreBackend() {
  return import('./src/core-backend.mjs');
}
