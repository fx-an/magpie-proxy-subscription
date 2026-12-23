import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pageBackend, createPageBackend } from '../plugin/src/page-backend.mjs';
import { openProfile } from '../plugin/index.mjs';
import { Database } from 'bun:sqlite';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { runNodeWorkers } from '../plugin/src/node-test.mjs';

const catalog = JSON.stringify({ proxies: [{ name: 'N', type: 'socks5', server: 'proxy.invalid', port: 1080 }] });
async function fixture(t, overrides = {}) {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-page-backend-');
  const store = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(6));
  const source = store.addSource('Source', 'https://127.0.0.1/?token=source-canary');
  store.publishSubscription(store.beginRefresh(source), catalog);
  const node = store.view().nodes[0];
  const exit = store.createExit('Exit', { source, revision: node.revision, node: node.id }, 31871);
  const states = [], calls = [];
  const runtime = {
    async start(id, generation) { calls.push('start');
      const index = states.findIndex(row => row.exit === id);
      if (index >= 0) states.splice(index, 1);
      states.push({ exit: id, generation, state: 'running', ingress: 'forwarding' }); },
    async stop(id, generation) { calls.push('stop'); states.splice(0, states.length,
      { exit: id, generation, state: 'stopped', ingress: 'rejecting' }); },
    async switchSnapshot(id, generation, selected) {
      const next = store.switchSnapshot(id, generation, selected);
      states[0] = { exit: id, generation: next, state: 'running', ingress: 'forwarding' };
    },
    status: () => states,
    async close() { calls.push('close-runtime'); states.length = 0; },
  };
  const registry = {
    active: () => ({ generation: 0, artifact: null }), list: () => [],
    importArchive(path) { assert.equal(readFileSync(path).toString(), 'test'); return { id: 'artifact' }; },
    activate(id, generation) { calls.push(['activate', id, generation]); return generation + 1; },
    close() { calls.push('close-registry'); },
  };
  const backend = pageBackend({ runtimeFor: () => runtime, registryFor: () => registry, attach: value => value,
    releaseFor: () => ({ version: '1.19.35', platform: process.platform, arch: process.arch,
      archive: { name: 'pinned.gz', size: 4, url: 'https://example.invalid/pinned', sha256: '1'.repeat(64) } }),
    ...overrides,
    ...(overrides.nodeTest && !overrides.nodeBatch ? {nodeBatch:options=>runNodeWorkers(options.selected,async selected=>({
      selected,latencyMs:await overrides.nodeTest({...options,selected}),error:null,
    }),options)} : {}),
  })({ root, store, defaultConnector: overrides.defaultConnector });
  t.after(async () => { await backend.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  return { root, store, source, exit, node, backend, calls, runtime };
}

test('optional backend opens no core or scheduler and reveals only pinned metadata', async t => {
  const f = await fixture(t);
  assert.deepEqual(f.calls, []);
  assert.equal(f.backend.view().core.archive.name, 'pinned.gz');
  assert.equal(f.backend.view().scheduler.running, false);
  assert.deepEqual(f.backend.status(), []);
  assert.equal(JSON.stringify(f.backend.view()).includes('source-canary'), false);
});

test('page core import uses a private generated path, checks exact bytes and leaves selection unchanged', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.backend.execute('core.import', { archive: 'dGVzdA==', confirm: true }), { id: 'artifact' });
  assert.deepEqual(readdirSync(join(f.root, 'cores')), []);
  assert.deepEqual(f.calls, []);
  await assert.rejects(f.backend.execute('core.import', { archive: 'dGVzdA=', confirm: true }), /INVALID_CORE_ARCHIVE/);
  await assert.rejects(f.backend.execute('core.import', { archive: 'dG9vLWxvbmc=', confirm: true }), /INVALID_CORE_ARCHIVE/);
  assert.deepEqual(await f.backend.execute('core.activate', { artifact: 'artifact', generation: 0, confirm: true }),
    { id: 'artifact', generation: 1 });
});

test('explicit core download uses only backend release metadata, imports privately and leaves runtime and selection unchanged', async t => {
  let seen;
  const f=await fixture(t,{download:async(release,options)=>{seen={release,options};return Buffer.from('test');}});
  assert.deepEqual(await f.backend.execute('core.download',{confirm:true}),{id:'artifact'});
  assert.equal(seen.release.archive.name,'pinned.gz');
  assert.equal(seen.options.signal.aborted,false);
  assert.deepEqual(f.calls,[]);assert.deepEqual(f.backend.view().core.active,{generation:0,artifact:null});
  assert.deepEqual(readdirSync(join(f.root,'cores')),[]);
});

test('failed download does not install or activate a partial artifact',async t=>{
  const f=await fixture(t,{download:async()=>{throw Error('INVALID_CORE_ARCHIVE');}});
  await assert.rejects(f.backend.execute('core.download',{confirm:true}),/INVALID_CORE_ARCHIVE/);
  assert.deepEqual(f.calls,[]);assert.deepEqual(f.backend.view().core.artifacts,[]);
  assert.deepEqual(readdirSync(join(f.root,'cores')),[]);
});

test('caller cancellation and backend shutdown stop downloads before installing and closing the registry',async t=>{
  for(const closeBackend of [false,true]){
    let entered,aborted=false;
    const start=new Promise(resolve=>{entered=resolve;});
    const f=await fixture(t,{download:async(_,{signal})=>{entered();await new Promise(resolve=>{
      signal.addEventListener('abort',()=>{aborted=true;resolve();},{once:true});
    });return Buffer.from('test');}});
    const controller=new AbortController(),job=f.backend.execute('core.download',{confirm:true},controller.signal);
    const rejected=assert.rejects(job,/CORE_DOWNLOAD_CANCELLED/);await start;
    if(closeBackend)await f.backend.close();else controller.abort();
    await rejected;assert.equal(aborted,true);
    assert.deepEqual(f.calls,closeBackend?['close-runtime','close-registry']:[]);
    assert.deepEqual(readdirSync(join(f.root,'cores')),[]);
  }
});

test('runtime commands preserve partial outcomes and separate desired state from observation', async t => {
  const f = await fixture(t);
  const enabled = await f.backend.execute('exit.enable', { exit: f.exit, generation: 1, confirm: true });
  assert.equal(enabled.outcome, 'completed');
  assert.equal(enabled.generation, 2);
  assert.equal(f.store.view().exits[0].enabled, true);
  const disabled = await f.backend.execute('exit.disable', { exit: f.exit, generation: 2, confirm: true });
  assert.equal(disabled.outcome, 'completed');
  assert.equal(disabled.generation, 3);
  assert.deepEqual(f.calls, ['start', 'stop']);
});

function bind(f, exit = f.exit, identityKey = 'account-1', phase = 'configObserved') {
  const identity = { provider: 'synthetic', identityKind: 'account', identityKey };
  const created = f.store.createBinding({ ...identity, exitId: exit, reviewedScope: 'before',
    originalValue: { kind: 'inherit' } });
  const observed = { ...identity, identity: { state: 'unique', selectable: true },
    currentScope: 'before', currentValue: { kind: 'inherit' } };
  if (phase === 'draft') return created.id;
  const staged = f.store.stageBindingChange(created.id, created.generation, observed, exit, 'after');
  if (phase === 'applying') return created.id;
  const managed = f.store.getBinding(created.id).managedValue;
  f.store.resolveBindingOperation(created.id, staged.generation, {
    ...observed, currentScope: 'after', currentValue: managed,
  });
  return created.id;
}

function anotherExit(f, port = 31872) {
  return f.store.createExit('Other exit', { source: f.source, revision: f.node.revision, node: f.node.id }, port);
}

test('startup and runtime reset resume confirmed bindings without changing account records or exits', async t => {
  const f = await fixture(t);
  f.store.setEnabled(f.exit, 1, true);
  const id = bind(f), before = f.store.getBinding(id), config = f.store.view();
  assert.deepEqual(f.runtime.status(), []);
  await f.backend.initialize();
  assert.deepEqual(f.runtime.status(), [{ exit: f.exit, generation: 2, state: 'running', ingress: 'forwarding' }]);
  await f.backend.initialize();
  assert.deepEqual(f.calls, ['start']);
  await f.backend.execute('runtime.reset', { confirm: true });
  assert.deepEqual(f.calls, ['start', 'close-runtime', 'start']);
  assert.equal(f.runtime.status()[0].ingress, 'forwarding');
  assert.deepEqual(f.store.getBinding(id), before);
  assert.deepEqual(f.store.view(), config);
});

test('several accounts and the default sharing an exit start it once per recovery', async t => {
  let native = 'direct';
  const f = await fixture(t, { defaultConnector: {
    async readDefaultProxy() { return native; }, async writeDefaultProxy(value) { native = value; },
  } });
  await f.backend.execute('default.set', { generation: 0, exit: f.exit, exitGeneration: 1 });
  bind(f); bind(f, f.exit, 'account-2');
  f.calls.length = 0;
  await f.backend.execute('runtime.reset', { confirm: true });
  assert.deepEqual(f.calls, ['close-runtime', 'start']);
  assert.equal(f.backend.view().defaultProxy.running, true);
});

test('unbound enabled exits, disabled bindings and unfinished bindings stay stopped', async t => {
  for (const phase of ['unbound', 'draft', 'applying', 'disabled', 'restored', 'conflict', 'review']) {
    const f = await fixture(t);
    if (phase !== 'disabled') f.store.setEnabled(f.exit, 1, true);
    if (phase !== 'unbound') {
      const id = bind(f, f.exit, 'account-1', phase);
      if (['restored', 'conflict', 'review'].includes(phase)) {
        const db = new Database(join(f.root, 'profile', 'profile.sqlite'));
        // Only metadata is changed. Encrypted payload integrity still applies.
        db.query('UPDATE account_bindings SET phase=?,needs_review=? WHERE id=?').run(
          phase === 'review' ? 'configObserved' : phase, Number(phase !== 'restored'), id);
        db.close();
      }
    }
    await f.backend.initialize();
    assert.deepEqual(f.calls, [], phase);
  }
});

test('accepting an external account proxy does not resume the formerly managed exit', async t => {
  const f = await fixture(t);
  f.store.setEnabled(f.exit, 1, true);
  const id = bind(f), row = f.store.getBinding(id);
  const observed = { provider: row.provider, identityKind: row.identityKind, identityKey: row.identityKey,
    identity: { state: 'unique', selectable: true }, currentScope: 'external',
    currentValue: { kind: 'proxy', value: 'http://external.invalid:1080' } };
  const conflict = f.store.stageBindingChange(id, row.generation, observed, f.exit, 'new');
  assert.equal(conflict.status, 'conflict');
  f.store.adoptBindingObservation(id, conflict.generation, observed);
  await f.backend.initialize();
  assert.deepEqual(f.calls, []);
});

test('a failed default shared by accounts is attempted once and other bound exits still recover', async t => {
  let native = 'direct';
  const f = await fixture(t, { defaultConnector: {
    async readDefaultProxy() { return native; }, async writeDefaultProxy(value) { native = value; },
  } });
  await f.backend.execute('default.set', { generation: 0, exit: f.exit, exitGeneration: 1 });
  bind(f);
  const second = anotherExit(f);
  f.store.setEnabled(second, 1, true); bind(f, second, 'account-2');
  await f.runtime.close(); f.calls.length = 0;
  const start = f.runtime.start, attempted = [];
  f.runtime.start = async (id, generation) => {
    attempted.push(id);
    if (id === f.exit) throw Error('NO_ACTIVE_CORE');
    return start(id, generation);
  };
  await f.backend.initialize();
  assert.deepEqual(attempted, [f.exit, second]);
  assert.equal(f.backend.view().defaultProxy.running, false);
  assert.equal(f.backend.view().defaultProxy.error, 'DEFAULT_PROXY_RUNTIME_FAILED');
  assert.deepEqual(f.runtime.status().map(row => row.exit), [second]);
  assert.equal(f.store.view().exits.every(row => row.enabled), true);
});

test('queued revoked runtime commands never begin and cleanup waits before closing registry', async t => {
  const f = await fixture(t);
  let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  f.runtime.start = async () => { entered(); await waiting; };
  const first = f.backend.execute('exit.enable', { exit: f.exit, generation: 1, confirm: true });
  await started;
  const controller = new AbortController();
  const second = f.backend.execute('exit.disable', { exit: f.exit, generation: 2, confirm: true }, controller.signal);
  controller.abort();
  const rejected = assert.rejects(second, /OPERATION_CANCELLED/);
  release();
  await first;
  await rejected;
  assert.equal(f.calls.includes('stop'), false);
  const closing = f.backend.close();
  assert.equal(f.backend.close(), closing);
  await closing;
  assert.deepEqual(f.calls, ['close-runtime', 'close-registry']);
  await assert.rejects(f.backend.execute('schedule.start', { confirm: true }), /RUNTIME_CLOSED/);
});

test('saving a refresh plan does not run it and scheduler requires an explicit start', async t => {
  const f = await fixture(t);
  await f.backend.execute('source.schedule', { source: f.source, generation: 1, intervalMs: 60000 });
  assert.equal(f.backend.view().scheduler.running, false);
  assert.equal(f.store.view().sources[0].refresh_interval_ms, 60000);
  await f.backend.execute('schedule.start', { confirm: true });
  assert.equal(f.backend.view().scheduler.running, true);
  await f.backend.execute('schedule.stop', { confirm: true });
  assert.equal(f.backend.view().scheduler.running, false);
});

test('production backend registry is real and rejects non-pinned archive bytes before any execution', async t => {
  const root = temporaryPrivateDirectory(tmpdir(), 'mps-page-real-backend-');
  const store = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(6));
  const backend = createPageBackend({ root, store });
  t.after(async () => { await backend.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  assert.equal(backend.view().core.active.artifact, null);
  assert.deepEqual(backend.status(), []);
  await assert.rejects(backend.execute('core.import', { archive: 'bm90LWEtY29yZQ==', confirm: true }), /INVALID_CORE_ARCHIVE/);
  assert.deepEqual(backend.view().core.artifacts, []);
});

test('explicit runtime drain releases current resources and creates an unstarted observer', async t => {
  const f = await fixture(t);
  const result = await f.backend.execute('runtime.reset', { confirm: true });
  assert.deepEqual(result, { id: 'runtime' });
  assert.deepEqual(f.calls, ['close-runtime']);
  assert.equal(f.store.view().exits[0].enabled, false);
});

test('closing during an explicit drain cannot attach a replacement runtime afterward', async t => {
  let closeRelease, entered, attaches = 0;
  const started = new Promise(resolve => { entered = resolve; });
  const waiting = new Promise(resolve => { closeRelease = resolve; });
  const f = await fixture(t, { attach(runtime) { attaches++;
    runtime.close = async () => { entered(); await waiting; };
    return runtime;
  } });
  const reset = f.backend.execute('runtime.reset', { confirm: true });
  const rejected = assert.rejects(reset, /RUNTIME_CLOSED/);
  await started;
  const closing = f.backend.close();
  closeRelease();
  await closing;
  await rejected;
  assert.equal(attaches, 1);
});

test('node measurements use an isolated dependency, stay session-only and never change saved configuration', async t => {
  let received;
  const f = await fixture(t,{nodeTest:async options=>{received=options;return 93;}});
  const before=f.store.view(),selected={source:f.source,revision:f.node.revision,node:f.node.id};
  const result=await f.backend.execute('node.test',{selected});
  assert.equal(result.status,'passed');assert.equal(result.latencyMs,93);
  assert.equal(received.store,f.store);assert.deepEqual(received.selected,selected);
  assert.deepEqual(f.store.view(),before);assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.backend.view().tests,[result]);
  assert.equal(JSON.stringify(result).includes('source-canary'),false);
});

test('connection test uses the running exit entry and does not confuse running with a successful measurement', async t => {
  let received;
  const f=await fixture(t,{exitProbe:async options=>{received=options;throw Error('TEST_TIMEOUT');}});
  await assert.rejects(f.backend.execute('exit.test',{exit:f.exit,generation:1}),/RUNTIME_NOT_RUNNING/);
  await f.backend.execute('exit.enable',{exit:f.exit,generation:1,confirm:true});
  const before=f.store.view();
  const result=await f.backend.execute('exit.test',{exit:f.exit,generation:2});
  assert.equal(result.status,'failed');assert.equal(result.error,'TEST_TIMEOUT');assert.equal(result.latencyMs,null);
  assert.equal(received.port,31871);assert.equal(received.auth,f.store.material(f.exit,2).auth);
  assert.equal(JSON.stringify(result).includes(received.auth),false);
  assert.deepEqual(f.store.view(),before);assert.deepEqual(f.calls,['start']);
});

test('backend shutdown cancels node tests and waits for their cleanup before closing registry', async t => {
  let entered,cleaned=false;
  const started=new Promise(resolve=>{entered=resolve;});
  const f=await fixture(t,{nodeTest:async({signal})=>{
    entered();await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    await new Promise(resolve=>setImmediate(resolve));cleaned=true;throw Error('TEST_CANCELLED');
  }});
  const job=f.backend.execute('node.test',{selected:{source:f.source,revision:f.node.revision,node:f.node.id}});
  await started;await f.backend.close();const result=await job;
  assert.equal(result.error,'TEST_CANCELLED');assert.equal(cleaned,true);
  assert.deepEqual(f.calls,['close-runtime','close-registry']);
});

test('simultaneous node callers serialize their cores and retain group result identities', async t => {
  let active=0,maximum=0;
  const calls=[];
  const f=await fixture(t,{nodeTest:async({selected,group})=>{
    active++;maximum=Math.max(maximum,active);calls.push({selected,group});
    await new Promise(resolve=>setTimeout(resolve,20));active--;return 77;
  }});
  const selected={source:f.source,revision:f.node.revision,node:f.node.id};
  const jobs=Array.from({length:8},(_,group)=>f.backend.execute('node.test',{selected,group}));
  await Promise.all(jobs);
  assert.equal(maximum,1);assert.equal(active,0);assert.equal(calls.length,8);
  assert.equal(f.backend.view().tests.length,8);
  assert(f.backend.view().tests.every(row=>row.id.includes('/group/')));
  const batch=await f.backend.execute('node.batch',{selected:[selected]});
  assert.equal(batch.results[0].latencyMs,77);assert.equal(calls.length,9);
  assert.equal(f.backend.view().tests.length,9);
  await assert.rejects(f.backend.execute('node.batch',{selected:Array(4).fill(selected)}),/INVALID_OPERATION/);
  assert.deepEqual(f.calls,[]);
});
test('a rejected batch waits for its other running tests to finish cleanup before returning', async t => {
  let completed=0;
  const f=await fixture(t,{nodeTest:async({selected})=>{
    if(selected.node==='stale')throw Error('STALE_CATALOG');
    await new Promise(resolve=>setTimeout(resolve,25));completed++;return 80;
  }});
  const selected={source:f.source,revision:f.node.revision,node:f.node.id};
  await assert.rejects(f.backend.execute('node.batch',{selected:[{...selected,node:'stale'},selected]}),/STALE_CATALOG/);
  assert.equal(completed,1);
});

test('multiple batches share one core slot while each batch fills ten measurement workers',async t=>{
  let cores=0,maxCores=0,workers=0,maxWorkers=0,starts=0;
  const f=await fixture(t,{nodeBatch:async options=>{
    cores++;starts++;maxCores=Math.max(maxCores,cores);
    try{return await runNodeWorkers(options.selected,async selected=>{
      workers++;maxWorkers=Math.max(maxWorkers,workers);
      await new Promise(resolve=>setTimeout(resolve,3));workers--;
      return {selected,latencyMs:44,error:null};
    },options);}finally{cores--;}
  }});
  const selected=Array.from({length:15},(_,i)=>({source:f.source,revision:f.node.revision,node:`n${i}`}));
  const progress=[];
  const [first,second]=await Promise.all([
    f.backend.execute('node.batch',{selected},undefined,row=>progress.push(row)),
    f.backend.execute('node.batch',{selected,group:1}),
  ]);
  assert.equal(starts,2);assert.equal(maxCores,1);assert.equal(maxWorkers,10);
  assert.equal(first.results.length,15);assert.equal(second.results.length,15);assert.equal(progress.length,15);
  assert.equal(f.backend.view().tests.length,30);assert.deepEqual(f.calls,[]);
});

test('shutdown aborts a shared batch and waits for its cleanup before closing the registry',async t=>{
  let entered,cleaned=false;const started=new Promise(resolve=>{entered=resolve;});
  const f=await fixture(t,{nodeBatch:async({signal})=>{
    entered();await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    await new Promise(resolve=>setImmediate(resolve));cleaned=true;return {results:[],cancelled:true};
  }});
  const job=f.backend.execute('node.batch',{selected:[{source:f.source,revision:f.node.revision,node:f.node.id}]});
  await started;await f.backend.close();
  assert.equal((await job).cancelled,true);assert.equal(cleaned,true);assert.deepEqual(f.calls,['close-runtime','close-registry']);
});

test('default proxy operations use the runtime queue, protect stop and resume after graceful runtime reset', async t => {
  let native = 'direct'; const writes = [];
  const f = await fixture(t, { defaultConnector: {
    async readDefaultProxy() { return native; }, async writeDefaultProxy(value) { writes.push(value); native = value; },
  } });
  await f.backend.execute('default.set', { generation: 0, exit: f.exit, exitGeneration: 1, confirm: true });
  assert.equal(f.backend.view().defaultProxy.running, true);
  const exit = f.store.view().exits[0];
  await assert.rejects(f.backend.execute('exit.disable', { exit: exit.id, generation: exit.generation, confirm: true }), /DEFAULT_PROXY_IN_USE/);
  assert.equal(f.runtime.status()[0].ingress, 'forwarding');
  await f.backend.execute('runtime.reset', { confirm: true });
  assert.equal(f.backend.view().defaultProxy.running, true); assert.equal(writes.length, 1);
  await f.backend.execute('default.restore', { generation: f.backend.view().defaultProxy.generation, confirm: true });
  assert.equal(native, 'direct'); assert.equal(f.backend.view().defaultProxy.phase, 'unset');
});

test('reviewed subscription snapshot updates keep the active default proxy and never write native settings', async t => {
  let native = 'direct'; const writes = [];
  const f = await fixture(t, { defaultConnector: {
    async readDefaultProxy() { return native; }, async writeDefaultProxy(value) { writes.push(value); native = value; },
  } });
  await f.backend.execute('default.set', { generation: 0, exit: f.exit, exitGeneration: 1, confirm: true });
  const before = f.store.view().exits[0], auth = f.store.material(f.exit, before.generation).auth;
  const defaults = f.store.readDefaultProxy(), setting = native;
  f.store.publishSubscription(f.store.beginRefresh(f.source), JSON.stringify({
    proxies: [{ name: 'N', type: 'socks5', server: 'changed.invalid', port: 1081 }],
  }));
  const change = f.store.view().exits[0].subscriptionChange;
  assert.equal(change.kind, 'changed'); assert.equal(change.defaultProxy, true);
  assert.equal(f.runtime.status()[0].generation, before.generation);
  const { source, revision, node } = change.candidate;
  const updated = await f.backend.execute('exit.switch', { exit: f.exit, generation: before.generation,
    selected: { source, revision, node }, confirm: true });
  assert.equal(updated.outcome, 'completed');
  const after = f.store.view().exits[0];
  assert.equal(after.subscriptionChange, undefined);
  assert.equal(after.port, before.port); assert.equal(after.id, before.id);
  assert.equal(f.store.material(f.exit, after.generation).auth, auth);
  assert.deepEqual(f.store.readDefaultProxy(), defaults);
  assert.equal(native, setting); assert.equal(writes.length, 1);
  assert.equal(f.backend.view().defaultProxy.running, true);
});
