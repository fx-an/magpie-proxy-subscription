import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { createLocalAccountConnection, parseGatewayKeyListing } from '../plugin/src/page-account-connection.mjs';
import { createPageAuthorization } from '../plugin/src/page-authorization.mjs';
import { openAuthorizationStore } from '../plugin/src/page-auth-store.mjs';
const timeout = { timeout: 120000 }, password = 'synthetic-account-owner-password';
async function fixture(t) {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-account-connection-'), keys = new Map(), rows = new Map();
  const calls = [], provider = { async read(id) { return keys.has(id) ? Buffer.from(keys.get(id)) : null; }, async create(id, value) { keys.set(id, Buffer.from(value)); } };
  rows.set('existing-user-key', { id: 'existing-user-key', name: 'existing', secret: 'private-existing-user-secret', admin: '' });
  let counter = 0, loseAdd = false, denyProbe = false, blocked = false, creates = 0, onCall;
  const connector = createLocalAccountConnection({ configDirectory: root, address: '127.0.0.1:3425',
    async run(args, input) {
      calls.push({ args, input });
      await onCall?.(args);
      if (args[0] === 'data') return `files: ${root}\ncache: ${root}\n`;
      assert.equal(args[0], 'gateway-key');
      if (args[1] === 'list') return 'ID NAME STATE GATEWAY KEY LIMIT MODELS ACCOUNTS ACCESS\n' + [...rows.values()].map(row => `${row.id} ${row.name} enabled …${row.secret.slice(-4)} none none all full`).join('\n');
      if (args[1] === 'add') {
        creates++; const row = { id: `owned-${++counter}`, name: args[2], secret: input.trim(), admin: '' };
        rows.set(row.id, row);
        if (loseAdd) { loseAdd = false; throw new Error('lost acknowledgement'); }
        return input;
      }
      const row = rows.get(args[2]); assert(row);
      if (args[1] === 'remove') rows.delete(row.id); else row[args[1]] = args[3];
      return 'ok';
    },
    async probe(intent) {
      const row = rows.get(intent.id);
      if (denyProbe || !row || row.secret !== intent.adminKey || row.name !== intent.name || row.admin !== 'local' || row.models !== 'none' || row.mcp !== 'none') throw new Error('ADMIN_UNAUTHORIZED');
      return true;
    },
  });
  const auths = [];
  const open = () => {
    const auth = createPageAuthorization({ root, provider, accountConnector: connector, canDisconnectAccounts: async () => !blocked });
    auths.push(auth); return auth;
  };
  const auth = open(); await auth.initialize(auth.issueSetup().code, password);
  const session = await auth.login(password, 'embedded');
  t.after(async () => { for (const auth of auths) await auth.close(); rmSync(root, { recursive: true, force: true }); });
  return { root, provider, auth, session, rows, calls, open, connector, creates: () => creates,
    onCall(fn) { onCall = fn; },
    loseNextAdd() { loseAdd = true; }, denyProbe(value = true) { denyProbe = value; }, block(value = true) { blocked = value; } };
}

test('gateway key listing parser rejects unknown output and does not infer IDs from names', () => {
  assert.throws(() => parseGatewayKeyListing('unexpected output'), /ACCOUNT_CLI_UNAVAILABLE/);
  assert.throws(() => parseGatewayKeyListing('ID NAME STATE GATEWAY KEY LIMIT\n-flag'), /ACCOUNT_CLI_UNAVAILABLE/);
  assert.equal(parseGatewayKeyListing('ID NAME STATE GATEWAY KEY LIMIT\nkey1 name enabled …1234 none')[0].id, 'key1');
});

test('account lock is shared across authorization handles and blocks disconnect during a binding operation', timeout, async t => {
  const f = await fixture(t); await f.auth.connectAccounts(f.session.id, password);
  const other = f.open(), next = await other.login(password, 'browser');
  let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  const held = f.auth.withAccountOperation(f.session.id, async () => {
    entered(); await new Promise(resolve => { release = resolve; });
  });
  await waiting;
  try {
    await assert.rejects(other.disconnectAccounts(next.id, password), /account_connection_busy/);
    assert.equal(f.rows.size, 2);
  } finally { release(); await held; }
  assert.equal((await other.disconnectAccounts(next.id, password)).connected, false);
});

test('logout before the first CLI write leaves a recoverable intent and creates no gateway key', timeout, async t => {
  const f = await fixture(t);
  let lists = 0, resume, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  f.onCall(async args => {
    if (args[1] === 'list' && ++lists === 2) {
      entered(); await new Promise(resolve => { resume = resolve; });
    }
  });
  const connecting = f.auth.connectAccounts(f.session.id, password);
  await waiting; await f.auth.logout(f.session.id); resume();
  await assert.rejects(connecting, /account_connection_pending/);
  assert.equal(f.creates(), 0);
  const next = await f.auth.login(password, 'embedded');
  assert.equal((await f.auth.accountStatus(next.id)).pending, true);
  await f.auth.clearPendingAccounts(next.id, password);
  assert.equal(f.rows.size, 1);
});

test('an unexpected CLI configuration directory is rejected before preparing a key', timeout, async t => {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-context-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const connector = createLocalAccountConnection({ configDirectory: root, address: '127.0.0.1:3425',
    async run(args) { calls.push(args); return `files: ${tmpdir()}\n`; } });
  await assert.rejects(connector.prepare(), /ACCOUNT_CONFIGURATION_MISMATCH/);
  assert.deepEqual(calls, [['data', 'where']]);
});

test('explicit password approval provisions one owned key, grants both sessions account capability and protects disk', timeout, async t => {
  const f = await fixture(t), second = await f.auth.login(password, 'browser', true);
  assert.equal((await f.auth.accountStatus(f.session.id)).connected, false);
  await assert.rejects(f.auth.connectAccounts(f.session.id, 'incorrect-password-12'), /invalid_login/);
  assert.equal(f.creates(), 0);
  assert.equal((await f.auth.connectAccounts(f.session.id, password)).connected, true);
  assert.equal(f.creates(), 1); assert.equal(f.rows.size, 2);
  const credential = await f.auth.accountCredentials(f.session.id);
  assert.equal(credential.baseUrl, 'http://127.0.0.1:3425');
  assert.equal((await f.auth.authenticate(second.renewal, 'browser')).capabilities.includes('accounts.bind'), true);
  for (const { args } of f.calls) assert.equal(args.includes(credential.adminKey), false);
  const disk = readFileSync(join(f.root, 'authorization', 'authorization.sqlite')).toString('latin1');
  assert.equal(disk.includes(credential.adminKey), false);
  assert.equal(f.rows.get('existing-user-key').secret, 'private-existing-user-secret');
});

test('saved account credentials reopen and never create a new key on external revocation', timeout, async t => {
  const f = await fixture(t);
  await f.auth.connectAccounts(f.session.id, password);
  const credential = await f.auth.accountCredentials(f.session.id);
  await f.auth.close(); const reopened = f.open(), next = await reopened.login(password, 'embedded');
  assert.equal((await reopened.accountCredentials(next.id)).adminKey, credential.adminKey);
  f.denyProbe();
  assert.equal((await reopened.accountStatus(next.id)).state, 'revoked');
  await assert.rejects(reopened.accountCredentials(next.id), /ADMIN_UNAUTHORIZED/);
  await assert.rejects(reopened.connectAccounts(next.id, password), /accounts_already_connected/);
  assert.equal(f.creates(), 1);
});

test('lost add acknowledgement leaves a protected intent, blocks duplicate create and supports exact cleanup', timeout, async t => {
  const f = await fixture(t); f.loseNextAdd();
  await assert.rejects(f.auth.connectAccounts(f.session.id, password), /account_connection_pending/);
  assert.equal((await f.auth.accountStatus(f.session.id)).pending, true);
  await assert.rejects(f.auth.connectAccounts(f.session.id, password), /account_connection_pending/);
  assert.equal(f.creates(), 1);
  await assert.rejects(f.auth.reconcileAccounts(f.session.id, password), /account_connection_pending/);
  await f.auth.clearPendingAccounts(f.session.id, password);
  assert.equal(f.rows.size, 1); assert(f.rows.has('existing-user-key'));
  assert.equal((await f.auth.accountStatus(f.session.id)).pending, false);
});

test('successful external steps with a lost final probe are reconciled read-only without another key', timeout, async t => {
  const f = await fixture(t); f.denyProbe();
  await assert.rejects(f.auth.connectAccounts(f.session.id, password), /account_connection_pending/);
  const writes = f.calls.filter(call => call.args[0] === 'gateway-key' && call.args[1] !== 'list').length;
  f.denyProbe(false);
  assert.equal((await f.auth.reconcileAccounts(f.session.id, password)).connected, true);
  assert.equal(f.creates(), 1);
  assert.equal(f.calls.filter(call => call.args[0] === 'gateway-key' && call.args[1] !== 'list').length, writes);
});

test('disconnect refuses remaining business references and removes only the plugin-owned key after release', timeout, async t => {
  const f = await fixture(t); await f.auth.connectAccounts(f.session.id, password);
  f.block(); await assert.rejects(f.auth.disconnectAccounts(f.session.id, password), /account_bindings_remain/);
  assert.equal(f.rows.size, 2);
  f.block(false); await f.auth.disconnectAccounts(f.session.id, password);
  assert.equal(f.rows.size, 1); assert(f.rows.has('existing-user-key'));
  assert.equal((await f.auth.authenticate(f.session.token, 'embedded')).capabilities.includes('accounts.bind'), false);
  await assert.rejects(f.auth.accountCredentials(f.session.id), /ACCOUNTS_UNAVAILABLE/);
});

test('renamed keys with the recorded ID are not silently treated as deleted or removed', timeout, async t => {
  const f = await fixture(t); await f.auth.connectAccounts(f.session.id, password);
  const row = [...f.rows.values()].find(row => row.id !== 'existing-user-key'); row.name = 'user-renamed';
  await assert.rejects(f.auth.disconnectAccounts(f.session.id, password), /ACCOUNT_KEY_OWNERSHIP_UNKNOWN/);
  assert.equal(f.rows.size, 2); assert.equal((await f.auth.accountStatus(f.session.id)).connected, true);
});

test('pending connection identity survives a new process-equivalent manager', timeout, async t => {
  const f = await fixture(t); f.loseNextAdd();
  await assert.rejects(f.auth.connectAccounts(f.session.id, password), /account_connection_pending/);
  await f.auth.close(); const reopened = f.open(), next = await reopened.login(password, 'embedded');
  assert.equal((await reopened.accountStatus(next.id)).pending, true);
  await reopened.clearPendingAccounts(next.id, password);
  assert.equal(f.rows.size, 1);
  const db = await openAuthorizationStore({ root: f.root, provider: f.provider });
  assert.equal(db.read().provisioning, null); db.close();
});
