import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openProfile } from '../plugin/index.mjs';
import { startPageService } from '../plugin/src/page-service.mjs';
import { requestPagePairing, readPairingAdminKey } from '../plugin/src/page-pairing.mjs';
import { createBindingOperations } from '../plugin/src/binding-operations.mjs';
import { createMagpieAdmin } from '../plugin/src/magpie-admin.mjs';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';

const target = 'page-binding@example.invalid', adminKey = 'private-admin-key-page-test';
function request(base, path, { method = 'GET', token, body } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const req = http.request(url, { method, headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
    } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode,
        data: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
async function fixture(t) {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-account-page-');
  const store = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(81));
  const source = store.addSource('Synthetic', 'https://synthetic.example.invalid');
  store.publish(store.beginRefresh(source), [{ name: 'Synthetic', protocol: 'socks5', connection: 'private-node' }]);
  const node = store.view().nodes[0];
  const exit = store.createExit('Synthetic', { source, revision: node.revision, node: node.id }, 29111);
  let opens = 0, closes = 0, writes = 0, unavailable = false, time = 1000000, sequence = 0;
  let state = { id: 'codex', name: 'ChatGPT', chosen: [], accountProxies: {},
    account: { agent: 'codex', logins: [{ user: target, agent: 'codex', on: true, active: true }] } };
  const service = await startPageService({ now: () => time,
    profileManager: { open: () => store },
    bindingFactory({ store: actual, baseUrl, adminKey: key }) {
      assert.equal(actual, store); assert.equal(key, adminKey); opens++;
      const admin = createMagpieAdmin({ baseUrl, adminKey: key, request: async (url, options) => {
        if (url.endsWith('/providers')) {
          if (unavailable) throw new Error('private-read-failure');
          return { providers: [structuredClone(state)] };
        }
        writes++;
        state = { ...state, ...options.body };
        if (Object.keys(state.accountProxies).length === 0) delete state.accountProxies;
        return { ok: true };
      } });
      const operations = createBindingOperations({ store, admin });
      return { ...operations, async close() { await operations.close(); closes++; } };
    } });
  const handoff = join(root, 'handoff.json');
  writeFileSync(handoff, JSON.stringify({ version: 1, url: service.url,
    issuer: service.issuer, instance: service.instance }), { mode: 0o600 });
  const keyFile = join(root, 'management-key');
  writeFileSync(keyFile, `${adminKey}\n`, { mode: 0o600 });
  t.after(async () => { await service.close(); store.close(); rmSync(root, { recursive: true }); });
  const pair = async (scope = 'accounts') => {
    const issued = await requestPagePairing(handoff, { scope,
      ...(scope === 'accounts' ? { admin: { baseUrl: 'http://127.0.0.1:3425',
        adminKey: readPairingAdminKey(keyFile) } } : {}) });
    const response = await request(service.url, '/api/pair', { method: 'POST',
      body: JSON.stringify({ code: issued.code }) });
    assert.equal(response.status, 200);
    assert.equal(JSON.stringify(response).includes(adminKey), false);
    return response.data.token;
  };
  const operation = (token, action, data, id = (++sequence).toString(16).padStart(32, '0')) =>
    request(service.url, '/api/operations', { method: 'POST', token,
      body: JSON.stringify({ operation: id, action, data }) });
  return { root, keyFile, service, store, pair, operation, exit,
    opens: () => opens, closes: () => closes, writes: () => writes,
    advance: ms => { time += ms; } };
}

test('account pairing keeps the management key backend-only and completes the guarded page command lifecycle', async t => {
  const f = await fixture(t);
  assert.equal(f.opens(), 0);
  const token = await f.pair();
  assert.equal(f.opens(), 0);
  const observed = await f.operation(token, 'account.observe', { target });
  assert.equal(observed.data.outcome, 'completed');
  const created = await f.operation(token, 'binding.create', {
    target, exit: f.exit, exitGeneration: 1, reviewedScope: observed.data.result.scope,
  });
  const draft = created.data.result;
  assert.equal(f.writes(), 0);
  const preview = await f.operation(token, 'binding.previewChange', {
    binding: draft.binding, generation: draft.generation, exit: f.exit, exitGeneration: 1,
  });
  const applied = await f.operation(token, 'binding.apply', {
    preview: preview.data.result.preview, confirm: true,
  });
  assert.equal(applied.data.result.outcome, 'confirmed');
  const restore = await f.operation(token, 'binding.previewRestore', {
    binding: draft.binding, generation: applied.data.result.generation,
  });
  const restored = await f.operation(token, 'binding.apply', {
    preview: restore.data.result.preview, confirm: true,
  });
  assert.equal(restored.data.result.phase, 'restored');
  const released = await f.operation(token, 'binding.release', {
    binding: draft.binding, generation: restored.data.result.generation, confirm: true,
  });
  assert.equal(released.data.result.status, 'released');
  assert.equal(f.opens(), 1);
  assert.equal(f.writes(), 2);
  for (const response of [observed, created, preview, applied, restore, restored, released])
    assert.doesNotMatch(JSON.stringify(response), /private-admin-key|private-node|http:\/\/magpie:/);
  await request(f.service.url, '/api/session', { method: 'DELETE', token });
  await f.service.close();
  assert.equal(f.closes(), 1);
});

test('read, manage and operate sessions cannot call account commands, while account sessions cannot change configuration', async t => {
  const f = await fixture(t);
  for (const scope of ['read', 'manage', 'operate']) {
    const token = await f.pair(scope);
    const response = await f.operation(token, 'account.observe', { target });
    assert.equal(response.status, 403);
  }
  assert.equal(f.opens(), 0);
  const token = await f.pair();
  for (const [action, data] of [
    ['source.add', { name: 'Forbidden', url: 'https://example.invalid' }],
    ['exit.enable', { exit: f.exit, generation: 1, confirm: true }],
  ]) assert.equal((await f.operation(token, action, data)).status, 403);
  assert.equal(f.opens(), 0);
});

test('account receipts remain restricted to account sessions and expiration closes the session backend', async t => {
  const f = await fixture(t);
  const token = await f.pair(), receipt = 'a'.repeat(32);
  await f.operation(token, 'account.observe', { target }, receipt);
  const manage = await f.pair('manage');
  const lookup = token => request(f.service.url, '/api/operations/status', {
    method: 'POST', token, body: JSON.stringify({ operation: receipt }),
  });
  assert.equal((await lookup(manage)).status, 403);
  assert.equal((await lookup(token)).data.outcome, 'completed');
  f.advance(15 * 60000 + 1);
  assert.equal((await lookup(token)).status, 401);
  await f.service.close();
  assert.equal(f.closes(), 1);
});

test('the page cannot attach a management credential to its pairing request', async t => {
  const f = await fixture(t);
  const response = await request(f.service.url, '/api/pair', { method: 'POST',
    body: JSON.stringify({ code: 'a'.repeat(43), scope: 'accounts', adminKey }) });
  assert.equal(response.status, 400);
  assert.doesNotMatch(JSON.stringify(response), /private-admin-key/);
  assert.equal(f.opens(), 0);
});

test('account pairing requires a private bounded credential file and rejects remote API addresses', async t => {
  const f = await fixture(t);
  assert.equal(readPairingAdminKey(f.keyFile), adminKey);
  writeFileSync(f.keyFile, 'x'.repeat(300));
  assert.throws(() => readPairingAdminKey(f.keyFile), /INVALID_ADMIN_KEY_FILE/);
  writeFileSync(f.keyFile, adminKey);
  if (process.platform !== 'win32') {
    chmodSync(f.keyFile, 0o644);
    assert.throws(() => readPairingAdminKey(f.keyFile));
  }
  await assert.rejects(requestPagePairing(join(f.root, 'handoff.json'), {
    scope: 'accounts', admin: { baseUrl: 'https://outside.example.invalid', adminKey },
  }), /INVALID_ADMIN_CONFIGURATION/);
  assert.equal(f.opens(), 0);
});
