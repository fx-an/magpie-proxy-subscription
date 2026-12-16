// Loading the plugin, including from a CLI host, must not activate a profile.
async function initialize() {
  return {};
}

// Stock otherwise invokes every exported function as a plugin initializer,
// including the backend helpers below. Its explicit server form selects one.
export default Object.freeze({ server: initialize });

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
