import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { openProfile } from '../plugin/index.mjs';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { createPageOperations, pageOperationError, validatePageOperation } from '../plugin/src/page-operations.mjs';

const catalog = JSON.stringify({ proxies: [{ name: 'Node', type: 'socks5',
  server: 'proxy.invalid', port: 1080, username: 'user', password: 'node-canary' }] });
const url = 'https://catalog.invalid/?token=url-canary';
let operation = 0;
const command = (action, data) => ({ operation: (++operation).toString(16).padStart(32, '0'), action, data });
async function fixture(t) {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-page-operations-');
  const store = await openProfile(root, new Uint8Array(32).fill(19));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const operations = createPageOperations({ store });
  return { root, store, operations, execute: (action, data) => operations.execute(command(action, data)) };
}

test('page commands add, rename, replace URL and delete an unreferenced source', async t => {
  const f = await fixture(t);
  const { id: source } = await f.execute('source.add', { name: 'Initial', url });
  await f.execute('source.rename', { source, generation: 1, name: 'Renamed' });
  assert.equal(f.store.sourceURL(source), url);
  await f.execute('source.update', { source, generation: 2, name: 'Updated',
    url: 'https://new.invalid/?token=new-canary' });
  assert.equal(f.store.view().sources[0].generation, 3);
  await f.execute('source.delete', { source, generation: 3, confirm: true });
  assert.equal(f.store.view().sources.length, 0);
});

test('source import requires an atomic current generation and never returns connection secrets', async t => {
  const f = await fixture(t);
  const source = f.store.addSource('A', url);
  await f.execute('source.rename', { source, generation: 1, name: 'B' });
  const before = f.store.view();
  await assert.rejects(f.execute('source.import', { source, generation: 1, input: catalog }), /STALE_SOURCE/);
  assert.deepEqual(f.store.view(), before);
  const result = await f.execute('source.import', { source, generation: 2, input: catalog });
  assert.equal(result.id, source);
  assert.equal(result.revision, 1);
  for (const value of ['url-canary', 'node-canary', url]) assert.equal(JSON.stringify(result).includes(value), false);
  await assert.rejects(f.execute('source.import', { source, generation: 2, input: 'sensitive-invalid-catalog' }));
  assert.equal(f.store.view().nodes.length, 1);
  assert.equal(f.store.view().sources[0].revision, 1);
});

test('fixed exits stay stopped, use immutable snapshots and reject stale changes or bound-source deletion', async t => {
  const f = await fixture(t);
  const source = f.store.addSource('Source', url);
  await f.execute('source.import', { source, generation: 1, input: catalog });
  const row = f.store.view().nodes[0];
  const selected = { source, revision: row.revision, node: row.id };
  const { id: exit } = await f.execute('exit.create', { name: 'Exit', selected, port: 31401 });
  const original = f.store.material(exit, 1);
  assert.equal(f.store.view().exits[0].enabled, false);
  await assert.rejects(f.execute('source.delete', { source, generation: 1, confirm: true }), /SOURCE_IN_USE/);
  await f.execute('source.import', { source, generation: 1,
    input: catalog.replace('proxy.invalid', 'replacement.invalid') });
  assert.deepEqual(f.store.material(exit, 1), original);
  const fresh = f.store.view().nodes[0];
  await f.execute('exit.replace', { exit, generation: 1, confirm: true,
    selected: { source, revision: fresh.revision, node: fresh.id } });
  await assert.rejects(f.execute('exit.delete', { exit, generation: 1, confirm: true }), /STALE_EXIT/);
  assert.equal(f.store.material(exit, 2).auth, original.auth);
  assert.equal(f.store.view().exits[0].port, 31401);
  await f.execute('exit.delete', { exit, generation: 2, confirm: true });
  assert.equal(f.store.view().exits.length, 0);
  await assert.rejects(f.execute('exit.create', { name: 'Other',
    selected: { source, revision: fresh.revision, node: fresh.id }, port: 31401 }), /PORT_RESERVED/);
});

test('untrusted commands cannot select methods, bypass confirmations or add extra fields', async () => {
  let writes = 0;
  const api = createPageOperations({ store: { view() {}, addSource() { writes++; } } });
  for (const value of [
    command('controlToken', {}), command('sourceURL', { source: 's' }),
    command('source.add', { name: 'A', url, directory: '/secret' }),
    command('source.delete', { source: 's', generation: 1, confirm: false }),
    command('core.download', {confirm:false}),
    command('core.download', {confirm:true,url:'https://evil.invalid/archive'}),
    command('core.download', {confirm:true,version:'latest'}),
    command('source.import', { source: 's', generation: 1, input: '' }),
    command('source.import', { source: 's', generation: 0, input: catalog }),
    command('exit.replace', { exit: 'e', generation: 1, confirm: true,
      selected: { source: 's', revision: 1, node: 'n', auth: 'forbidden' } }),
    { ...command('source.add', { name: 'A', url }), credentials: 'forbidden' },
    { ...command('source.add', { name: 'A', url }), operation: 'bad-id' },
  ]) {
    assert.throws(() => validatePageOperation(value), /INVALID_OPERATION/);
    await assert.rejects(api.execute(value), /INVALID_OPERATION/);
  }
  assert.equal(writes, 0);
  assert.equal(pageOperationError(new Error('url-canary-private-details')), 'OPERATION_FAILED');
  assert.equal(pageOperationError(new Error('STALE_SOURCE')), 'STALE_SOURCE');
});

test('explicit refresh uses the existing backend fetch boundary and supports cancellation', async t => {
  const f = await fixture(t);
  const source = f.store.addSource('S', url);
  let calls = 0;
  const operations = createPageOperations({ store: f.store, async fetcher(address, options) {
    calls++;
    assert.equal(address, url);
    assert.equal(options.timeoutMs, 15000);
    assert(options.signal instanceof AbortSignal);
    return Buffer.from(catalog);
  } });
  const result = await operations.execute(command('source.refresh', { source, generation: 1 }));
  assert.equal(result.revision, 1);
  assert.equal(calls, 1);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(operations.execute(command('source.refresh', { source, generation: 1 }),
    controller.signal), /OPERATION_CANCELLED/);
  assert.equal(calls, 1);
  const before = f.store.view().nodes;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const slow = createPageOperations({ store: f.store, fetcher(_address, options) {
    return new Promise((_done, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('FETCH_CANCELLED')), { once: true });
      entered();
    });
  } });
  const abort = new AbortController();
  const job = slow.execute(command('source.refresh', { source, generation: 1 }), abort.signal);
  await started;
  abort.abort();
  await assert.rejects(job, /FETCH_CANCELLED/);
  assert.deepEqual(f.store.view().nodes, before);
});

test('operating commands require exact confirmations and cannot choose paths, launchers or releases', async () => {
  for (const value of [
    command('core.import', { archive: 'dGVzdA==', path: '/private/core', confirm: true }),
    command('core.import', { archive: 'dGVzdA==', confirm: false }),
    command('core.import', { archive: 'not base64!', confirm: true }),
    command('core.activate', { artifact: 'id', generation: -1, confirm: true }),
    command('exit.enable', { exit: 'e', generation: 1, confirm: true, launch: 'custom' }),
    command('schedule.start', { confirm: true, interval: 1 }),
    command('source.schedule', { source: 's', generation: 1, intervalMs: 1 }),
  ]) assert.throws(() => validatePageOperation(value), /INVALID_OPERATION/);
  const api = createPageOperations({ store: { view() {} } });
  await assert.rejects(api.execute(command('schedule.start', { confirm: true })), /RUNTIME_UNAVAILABLE/);
  assert.equal(validatePageOperation(command('core.activate', { artifact: '1.19.35-darwin-arm64-' + 'a'.repeat(64), generation: 0, confirm: true })).action,
    'core.activate');
});

test('node allocation reuses the same stopped proxy and keeps ports and credentials out of its result', async t=>{
  const f=await fixture(t), source=f.store.addSource('S',url);f.store.publishSubscription(f.store.beginRefresh(source),catalog);
  const node=f.store.view().nodes[0], selected={source,revision:node.revision,node:node.id};
  const first=await f.execute('proxy.create',{selected}), second=await f.execute('proxy.create',{selected});
  assert.equal(first.id,second.id);assert.deepEqual(Object.keys(first),['id']);assert.equal(f.store.view().exits.length,1);
  const exit=f.store.view().exits[0];assert.equal(exit.enabled,false);assert.equal(exit.name,'Node');assert(exit.port>=20000&&exit.port<60000);
  assert(!JSON.stringify(first).includes('node-canary'));
});
test('account listing remains an account-scoped command with an exact empty payload',async t=>{
  const f=await fixture(t);assert.doesNotThrow(()=>validatePageOperation(command('account.list',{})));
  assert.throws(()=>validatePageOperation(command('account.list',{token:'x'})),/INVALID_OPERATION/);
  await assert.rejects(f.execute('account.list',{}),/ACCOUNTS_UNAVAILABLE/);
});
