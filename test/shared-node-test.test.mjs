import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openProfile } from '../plugin/index.mjs';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { requireGeneratedConfig } from '../plugin/src/core-config.mjs';
import { nodeBatchTester, runNodeWorkers } from '../plugin/src/node-test.mjs';
const auth = Buffer.alloc(32, 1).toString('base64url'), controllerSecret = Buffer.alloc(32, 2).toString('base64url');
const options = { port: 31001, auth, controllerPort: 31002, controllerSecret };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fixture(t, count = 15) {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-shared-test-');
  const store = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(7));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const source = store.addSource('S', 'https://example.invalid/');
  const catalog = JSON.stringify({
    proxies: Array.from({ length: count }, (_, index) => ({ name: `N${index}`, type: 'socks5', server: 'proxy.invalid', port: 1080 + index })),
    'proxy-groups': [{ name: 'G', type: 'select', proxies: ['N0'], url: 'https://example.invalid/check?private-canary' }],
  });
  store.publishSubscription(store.beginRefresh(source), catalog);
  const selected = store.view().nodes.map(row => ({ source, revision: row.revision, node: row.id }));
  let starts = 0, closes = 0, running = false, config;
  const runtimeFor = ({ store: isolated }) => ({
    async start() {
      const prepared = isolated.prepareCoreConfig('probe', 1, options);
      requireGeneratedConfig(prepared.plan);
      config = JSON.parse(prepared.plan.text); starts++; running = true;
    },
    status: () => [{ exit: 'probe', state: running ? 'running' : 'error', ingress: running ? 'forwarding' : 'rejecting' }],
    async close() { closes++; running = false; },
  });
  return { root, store, source, selected, runtimeFor, get config() { return config; },
    get starts() { return starts; }, get closes() { return closes; }, crash() { running = false; } };
}

test('one generated multi-node plan has unique internal tags, no policies and separate controller credentials', async t => {
  const f = await fixture(t);
  const before = f.store.view(), prepared = f.store.prepareNodeTestBatchConfig(f.selected, options);
  requireGeneratedConfig(prepared.plan);
  const config = JSON.parse(prepared.plan.text);
  assert.equal(config.proxies.length, 15);
  assert.deepEqual(config.proxies.map(row => row.name), Array.from({ length: 15 }, (_, i) => `probe-${i}`));
  assert.deepEqual(prepared.targets.map(row => row.tag), config.proxies.map(row => row.name));
  assert.deepEqual(config.rules, ['MATCH,probe-0']); assert.deepEqual(config['proxy-groups'], []);
  assert.equal(config['unified-delay'], true); assert.equal(config['allow-lan'], false); assert.equal(config.tun.enable, false);
  assert.equal(config.secret, controllerSecret); assert.notEqual(config.secret, auth);
  assert.equal(config['external-controller'], '127.0.0.1:31002');
  assert.equal(prepared.plan.text.includes('private-canary'), false);
  assert.deepEqual(f.store.view(), before);
});

test('batch snapshot validates source revision, uniqueness and group membership before returning material', async t => {
  const f = await fixture(t);
  for (const selected of [[], [f.selected[0], f.selected[0]],
    [f.selected[0], { ...f.selected[1], revision: 999 }], [{ ...f.selected[0], node: 'unknown' }]]) {
    assert.throws(() => f.store.prepareNodeTestBatchConfig(selected, options));
  }
  assert.throws(() => f.store.prepareNodeTestBatchConfig(f.selected, { ...options, group: 0 }), /UNKNOWN_NODE/);
  assert.throws(() => f.store.prepareNodeTestBatchConfig([f.selected[0]], { ...options, group: 20 }), /UNKNOWN_GROUP/);
  const prepared = f.store.prepareNodeTestBatchConfig([f.selected[0]], { ...options, group: 0 });
  assert.equal(prepared.targets[0].url, 'https://example.invalid/check?private-canary');
  assert.equal(prepared.plan.text.includes('private-canary'), false);
  const saved = prepared.plan.text;
  f.store.publishSubscription(f.store.beginRefresh(f.source), 'socks5://other.invalid:1080#replacement');
  assert.equal(prepared.plan.text, saved);
  assert.equal(prepared.targets[0].selected.revision, 1);
  assert.throws(() => f.store.prepareNodeTestBatchConfig(f.selected, options), /STALE_CATALOG/);
});

test('one batch starts one core, continuously fills ten workers and publishes fast nodes before a slow first node', async t => {
  const f = await fixture(t), slow = deferred(), tail = deferred(), received = [], progress = [];
  let active = 0, maximum = 0;
  const before = f.store.view();
  const run = nodeBatchTester({ attach: value => value, runtimeFor: f.runtimeFor, probe: async input => {
    active++; maximum = Math.max(maximum, active); received.push(input);
    try {
      if (input.tag === 'probe-0') await slow.promise;
      else await pause(2);
      if (input.tag === 'probe-14') tail.resolve();
      return 47;
    } finally { active--; }
  } });
  t.after(() => slow.resolve());
  const job = run({ directory: f.root, store: f.store, registry: {}, selected: f.selected,
    onResult: row => progress.push(row) });
  await Promise.race([tail.promise, pause(2000).then(() => assert.fail('slow first node blocked later nodes'))]);
  assert.equal(f.starts, 1); assert.equal(f.closes, 0); assert.equal(maximum, 10);
  assert.equal(received.length, 15); assert(progress.length >= 13);
  assert(progress.every(row => row.selected.node !== f.selected[0].node));
  assert.equal(new Set(received.map(row => row.controllerPort)).size, 1);
  assert.equal(new Set(received.map(row => row.controllerSecret)).size, 1);
  assert.equal(new Set(received.map(row => row.tag)).size, 15);
  slow.resolve(); const result = await job;
  assert.equal(result.results.length, 15); assert.equal(result.cancelled, false);
  assert.equal(f.closes, 1); assert.equal(active, 0);
  assert.deepEqual(f.store.view(), before);
  assert.equal(readdirSync(f.root).some(name => name.startsWith('node-test-')), false);
});

test('individual timeout does not restart the batch core and other nodes continue without retry', async t => {
  const f = await fixture(t, 3), seen = [];
  const run = nodeBatchTester({ attach: value => value, runtimeFor: f.runtimeFor, nodeMs: 20, probe: async ({ tag, signal }) => {
    seen.push(tag);
    if (tag !== 'probe-0') return 51;
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    throw new Error('TEST_CANCELLED');
  } });
  const result = await run({ directory: f.root, store: f.store, selected: f.selected });
  assert.equal(result.results.filter(row => row.error === 'TEST_TIMEOUT').length, 1);
  assert.equal(result.results.filter(row => row.latencyMs === 51).length, 2);
  assert.equal(new Set(seen).size, 3); assert.equal(seen.length, 3);
  assert.equal(f.starts, 1); assert.equal(f.closes, 1);
});

test('cancel aborts active probes, dispatches no queued nodes and closes the shared core once', async t => {
  const f = await fixture(t, 30), controller = new AbortController(), entered = deferred();
  let started = 0, cleaned = 0;
  const run = nodeBatchTester({ attach: value => value, runtimeFor: f.runtimeFor, probe: async ({ signal }) => {
    if (++started === 10) entered.resolve();
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    cleaned++; throw Error('TEST_CANCELLED');
  } });
  const job = run({ directory: f.root, store: f.store, selected: f.selected, signal: controller.signal });
  await entered.promise; controller.abort();
  const result = await job;
  assert.equal(result.cancelled, true); assert.equal(result.results.length, 0);
  assert.equal(started, 10); assert.equal(cleaned, 10); assert.equal(f.closes, 1);
  assert.equal(readdirSync(f.root).some(name => name.startsWith('node-test-')), false);
});

test('a core crash stops dispatch and rejects the batch without restarting or using an account runtime', async t => {
  const f = await fixture(t, 30); let calls = 0;
  const run = nodeBatchTester({ attach: value => value, runtimeFor: f.runtimeFor, probe: async () => {
    calls++; f.crash(); return 30;
  } });
  await assert.rejects(run({ directory: f.root, store: f.store, selected: f.selected }), /RUNTIME_NOT_RUNNING/);
  assert(calls <= 10); assert.equal(f.starts, 1); assert.equal(f.closes, 1);
});

test('failed cleanup preserves the owned stage and a cancelled queued run creates no resources', async t => {
  const f = await fixture(t, 1), controller = new AbortController();
  controller.abort();
  const plain = nodeBatchTester({ attach: value => value, runtimeFor: f.runtimeFor });
  assert.deepEqual(await plain({ directory: f.root, store: f.store, selected: f.selected, signal: controller.signal }),
    { results: [], cancelled: true });
  assert.equal(f.starts, 0); assert.equal(f.closes, 0);
  const run = nodeBatchTester({ attach: value => value, runtimeFor: args => ({
    ...f.runtimeFor(args), close: async () => { throw Error('RUNTIME_CLEANUP_FAILED'); },
  }), probe: async () => 33 });
  await assert.rejects(run({ directory: f.root, store: f.store, selected: f.selected }), /RUNTIME_CLEANUP_FAILED/);
  assert.equal(readdirSync(f.root).some(name => name.startsWith('node-test-')), true);
});

test('shared startup deadline drains its runtime and reports timeout before any node can start',async t=>{
  const f=await fixture(t,1);let finish,closed=0;
  const run=nodeBatchTester({attach:value=>value,startupMs:20,runtimeFor:()=>({
    start:()=>new Promise(resolve=>{finish=resolve;}),
    close:async()=>{closed++;finish();},status:()=>[],
  }),probe:async()=>assert.fail('timed out startup must not measure a node')});
  await assert.rejects(run({directory:f.root,store:f.store,selected:f.selected}),/TEST_TIMEOUT/);
  assert.equal(closed,1);assert.equal(readdirSync(f.root).some(name=>name.startsWith('node-test-')),false);
});

test('worker failures drain all already dispatched work and never start later items', async () => {
  let completed = 0;
  await assert.rejects(runNodeWorkers([0, 1, 2, 3], async value => {
    if (value === 0) throw Error('TEST_FAILURE');
    await pause(5); completed++; return value;
  }, { concurrency: 2 }), /TEST_FAILURE/);
  assert.equal(completed, 1);
});
