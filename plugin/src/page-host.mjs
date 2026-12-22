import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync,
  readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertPrivateDirectory, assertPrivateFile } from './filesystem.mjs';
import { magpieProfileRoot } from './magpie-profile.mjs';
import { startPageService } from './page-service.mjs';
import { createPageAuthorization } from './page-authorization.mjs';

// The private handoff is for the local pairing CLI. No page, URL or Magpie
// options value contains the issuer credential.
export async function startMagpiePageHost({ port = 3477, configDirectory = process.cwd(), profileManager, backendFactory, bindingFactory, authorizationProvider, accountConnector, localAccess = true, resumeConfigured = false } = {}) {
  const root = magpieProfileRoot(configDirectory);
  let service;
  const authorization = createPageAuthorization({ root, provider: authorizationProvider, accountConnector,
    localAccess, localCapabilities: ['profile.read', ...(profileManager ? ['profile.manage'] : []), ...(backendFactory ? ['runtime.operate'] : [])],
    canDisconnectAccounts: async () => Boolean(service && !await service.hasAccountBindings()) });
  service = await startPageService({ port, profileManager, backendFactory, bindingFactory, authorization });
  if (resumeConfigured) {
    try { await service.resumeConfiguredBackend(); }
    catch { await service.close(); throw new Error('PROFILE_UNAVAILABLE'); }
  }
  let path, identity;
  try {
    assertPrivateDirectory(root);
    path = join(root, `page-service-${new URL(service.url).port}.json`);
    // The port is already owned. A handoff left by a previous host may be
    // replaced only after its type, ownership and private permissions match.
    try { assertPrivateFile(path, lstatSync(path)); unlinkSync(path); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      writeFileSync(fd, JSON.stringify({ version: 1, url: service.url, issuer: service.issuer, instance: service.instance }));
      fsyncSync(fd);
      identity = fstatSync(fd);
      assertPrivateFile(path, identity);
    } finally { closeSync(fd); }
  } catch {
    await service.close();
    throw new Error('PAGE_HANDOFF_UNAVAILABLE');
  }
  const removeOwnHandoff = () => {
    try {
      const current = lstatSync(path);
      if (current.dev === identity.dev && current.ino === identity.ino &&
          JSON.parse(readFileSync(path, 'utf8')).instance === service.instance) unlinkSync(path);
    } catch { /* An uncertain or replacement handoff is left untouched. */ }
  };
  process.once('exit', removeOwnHandoff);
  let closing;
  return Object.freeze({
    url: service.url, handoffPath: path,
    close() {
      if (!closing) closing = service.close().then(() => {
        removeOwnHandoff();
        process.removeListener('exit', removeOwnHandoff);
      });
      return closing;
    },
  });
}
