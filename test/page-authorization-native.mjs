// Explicit real OS credential lifecycle for the independent authorization
// namespace. All created items have new random references owned by this run.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { authorizationKeys } from '../plugin/src/page-auth-store.mjs';
import { createPageAuthorization } from '../plugin/src/page-authorization.mjs';

assert.equal(typeof Bun.secrets?.delete, 'function');
const root = temporaryPrivateDirectory(tmpdir(), 'mps-native-authorization-'), handles = [], owned = new Set(), checks = [];
const base = authorizationKeys(), password = 'synthetic-native-authorization-password';
const provider = { read: name => base.read(name), async create(name, key) { owned.add(name); await base.create(name, key); } };
const record = message => { checks.push(message); console.log(`PASS ${message}`); };
let primary;
try {
  const auth = createPageAuthorization({ root, provider }); handles.push(auth);
  await auth.initialize(auth.issueSetup().code, password);
  const first = await auth.login(password, 'browser', true);
  await auth.preferences(first.id, true);
  record('independent authorization state initialized with a fresh real system credential');
  await auth.close();
  const output = execFileSync(process.execPath, ['-e', `
    import assert from 'node:assert/strict';
    import {createPageAuthorization} from ${JSON.stringify(new URL('../plugin/src/page-authorization.mjs', import.meta.url).href)};
    const auth = createPageAuthorization({root:process.env.MPS_AUTH_TEST_ROOT});
    try {
      const session = await auth.login(${JSON.stringify(password)}, 'embedded');
      assert.equal(session.openInBrowser, true);
      assert.equal(session.capabilities.includes('accounts.bind'), false);
      console.log('reopened');
    } finally { await auth.close(); }
  `], { env: { ...process.env, MPS_AUTH_TEST_ROOT: root }, encoding: 'utf8', timeout: 60000 });
  assert.equal(output.trim(), 'reopened');
  record('a new Bun process reopens the same password and preferences through the real system credential provider');
  const reopened = createPageAuthorization({ root, provider }); handles.push(reopened);
  assert.equal((await reopened.authenticate(first.renewal, 'browser')).id, first.id);
  record('remembered browser authorization survives the independent authorization process restart');
} catch (error) { primary = error; }
finally {
  for (const auth of handles) await auth.close();
  const refPath = join(root, 'authorization/key.ref');
  if (existsSync(refPath)) owned.add(readFileSync(refPath, 'utf8'));
  for (const name of owned) {
    assert.match(name, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await Bun.secrets.delete({ service: 'magpie-proxy-subscription.authorization.v1', name });
    assert.equal(await base.read(name), null);
  }
  if (owned.size) record('only run-owned authorization credentials were deleted and their absence verified');
  const proofPath = process.env.MPS_AUTH_KEY_PROOF ?? fileURLToPath(new URL('../runtime/page-authorization-native-proof.json', import.meta.url));
  mkdirSync(dirname(proofPath), { recursive: true, mode: 0o700 });
  writeFileSync(proofPath,
    JSON.stringify({ platform: process.platform, arch: process.arch, bun: Bun.version, passed: !primary, checks }, null, 2), { mode: 0o600 });
  rmSync(root, { recursive: true, force: true });
}
if (primary) throw primary;
