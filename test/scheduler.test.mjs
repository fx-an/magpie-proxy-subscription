import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Database } from 'bun:sqlite';
import { profileBackend } from '../plugin/index.mjs';
const backend = await profileBackend();
const body = Buffer.from('http://proxy.invalid:80#A');
const deferred = () => { let resolve; const promise=new Promise(r=>{resolve=r;}); return {promise,resolve}; };
async function fixture(t) {
  const base=realpathSync(mkdtempSync(join(tmpdir(),'magpie-schedule-'))), handles=[], jobs=[];
  const keys=new Map();
  const provider={create(ref,key){keys.set(ref,Buffer.from(key));},read(ref){return Buffer.from(keys.get(ref));}};
  const track=handle=>{handles.push(handle);return handle;};
  t.after(async()=>{for(const job of jobs) await job.stop();for(const handle of handles) handle.close();rmSync(base,{recursive:true});});
  const store=track(await backend.createManagedProfile(base,'main',provider));
  const source=store.addSource('Synthetic','https://example.invalid/subscription?secret=fixture');
  const raw=track(new Database(join(base,'main','profile.sqlite')));
  const due=(id=source)=>raw.query('UPDATE sources SET next_refresh_at=? WHERE id=?').run(Date.now()-1,id);
  const configure=(interval=60000,id=source)=>store.configureRefresh(id,store.view().sources.find(s=>s.id===id).generation,interval);
  const start=(fn=async()=>body,handle=store,options={pollMs:60000})=>{const job=handle.startScheduler(options,fn);jobs.push(job);return job;};
  const open=async(id='main')=>track(await backend.openManagedProfile(base,id,provider));
  function worker(mode='normal') {
    const processKey=[...keys.values()][0].toString('base64');
    const child=spawn(process.execPath,[fileURLToPath(new URL('./schedule-worker.mjs',import.meta.url)),join(base,'main'),mode],{
      env:{...process.env,BUN_INSTALL_AUTO:'disable',SCHEDULE_FIXTURE_KEY:processKey},stdio:['pipe','pipe','pipe'],timeout:8000,
    });
    let output='',errors='';
    child.stdout.on('data',chunk=>{output+=chunk;});
    child.stderr.on('data',chunk=>{errors+=chunk;});
    const done=once(child,'close');
    t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await done;});
    const until=async marker=>{
      while(!output.includes(marker)) await Promise.race([once(child.stdout,'data'),done.then(()=>{throw new Error('WORKER_EXIT '+errors);})]);
    };
    return {child,done,until,output:()=>output};
  }
  return {base,provider,keys,store,source,raw,due,configure,start,open,worker};
}

test('plans default off, survive reopen, and run only when explicitly started and due',async t=>{
  const f=await fixture(t);
  assert.equal(f.store.view().sources[0].refresh_interval_ms,0);
  assert.equal(f.store.view().sources[0].next_refresh_at,null);
  const job=f.start();
  assert.equal(await job.runOnce(),0);
  f.configure();
  assert.equal(await job.runOnce(),0);
  const before=f.store.view().sources[0];
  const second=await f.open();
  assert.deepEqual(second.view().sources[0],before);
  assert.equal(before.attempt,0);
  f.due();
  assert.equal(await job.runOnce(),1);
  const after=f.store.view().sources[0];
  assert.equal(after.status,'ready');
  assert.ok(after.next_refresh_at>=after.attempted+60000);
  assert.equal(await job.runOnce(),0);
});

test('configuration uses generation checks, rejects invalid intervals and does not bypass a manual request',async t=>{
  const f=await fixture(t);
  for(const interval of [-1,1,59999,60000.1,604800001,'60000',null])
    assert.throws(()=>f.store.configureRefresh(f.source,1,interval),/INVALID_REFRESH_INTERVAL/);
  f.configure();
  assert.throws(()=>f.store.configureRefresh(f.source,1,0),/STALE_SOURCE/);
  const ticket=f.store.beginRefresh(f.source);
  f.due();
  const job=f.start();
  assert.equal(await job.runOnce(),0);
  f.configure(0);
  f.store.publishSubscription(ticket,body);
  assert.equal(f.store.view().sources[0].status,'ready');
  assert.equal(f.store.view().sources[0].refresh_interval_ms,0);
});

test('one scheduler batch is shared by concurrent polls and separate connections cannot duplicate a claim',async t=>{
  const f=await fixture(t), entered=deferred(),release=deferred();
  f.configure();f.due();
  const job=f.start(async()=>{entered.resolve();await release.promise;return body;});
  const first=job.runOnce();
  assert.strictEqual(job.runOnce(),first);
  await entered.promise;
  const peer=f.start(async()=>body,await f.open());
  assert.equal(await peer.runOnce(),0);
  release.resolve();
  assert.equal(await first,1);
  assert.equal(f.store.view().sources[0].attempt,1);
});

test('disabling a plan from another connection invalidates an in-flight scheduled result',async t=>{
  const f=await fixture(t), entered=deferred(),release=deferred();
  f.configure();f.due();
  const job=f.start(async()=>{entered.resolve();await release.promise;return body;});
  const pending=job.runOnce();await entered.promise;
  const peer=await f.open();
  peer.configureRefresh(f.source,2,0);
  release.resolve();await pending;
  const view=f.store.view();
  assert.equal(view.sources[0].status,'idle');
  assert.equal(view.sources[0].revision,0);
  assert.equal(view.sources[0].next_refresh_at,null);
  assert.deepEqual(view.nodes,[]);
});

test('disabling a local plan aborts its active fetch while keeping its last successful directory',async t=>{
  const f=await fixture(t), entered=deferred();
  f.store.publishSubscription(f.store.beginRefresh(f.source),body);
  const nodes=f.store.view().nodes;
  f.configure();f.due();
  const job=f.start(async(_, {signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(new Error('FETCH_CANCELLED')),{once:true});entered.resolve();
  }));
  const pending=job.runOnce();await entered.promise;
  f.configure(0);await pending;
  assert.deepEqual(f.store.view().nodes,nodes);
  assert.equal(f.store.view().sources[0].status,'ready');
  assert.equal(await job.runOnce(),0);
});

test('a manual refresh supersedes an active scheduled refresh and moves the next due time forward',async t=>{
  const f=await fixture(t),entered=deferred(),release=deferred();
  f.configure();f.due();
  const job=f.start(async()=>{entered.resolve();await release.promise;return body;});
  const pending=job.runOnce();await entered.promise;
  const ticket=f.store.beginRefresh(f.source);
  f.store.publishSubscription(ticket,Buffer.from('socks5://new.invalid:1080#Manual'));
  const before=f.store.view();release.resolve();await pending;
  assert.deepEqual(f.store.view(),before);
  assert.equal(before.nodes[0].name,'Manual');
  assert.ok(before.sources[0].next_refresh_at> Date.now());
});

test('network and parse failures keep previous snapshots and wait until the next interval',async t=>{
  const f=await fixture(t);
  f.store.publishSubscription(f.store.beginRefresh(f.source),body);
  const selected=f.store.view().nodes[0];
  const id=f.store.createExit('Frozen',{source:f.source,revision:1,node:selected.id},20777);
  const material=f.store.material(id,1),nodes=f.store.view().nodes;
  f.configure();f.due();
  let calls=0;
  const job=f.start(async()=>{if(++calls===1)throw new Error('synthetic-network-secret');return Buffer.from('invalid: secret');});
  assert.equal(await job.runOnce(),1);
  assert.equal(f.store.view().sources[0].last_error,'FETCH_FAILED');
  assert.equal(await job.runOnce(),0);
  assert.equal(calls,1);
  f.due();assert.equal(await job.runOnce(),1);
  assert.equal(f.store.view().sources[0].last_error,'INVALID_NODE_COUNT');
  assert.deepEqual(f.store.view().nodes,nodes);
  assert.deepEqual(f.store.material(id,1),material);
});

test('stopping cancels active work and restart does not replay a missed interval',async t=>{
  const f=await fixture(t),entered=deferred();
  f.configure();f.due();
  const job=f.start(async(_, {signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(new Error('FETCH_CANCELLED')),{once:true});entered.resolve();
  }));
  const pending=job.runOnce();await entered.promise;
  assert.throws(()=>f.start(),/SCHEDULER_RUNNING/);
  await job.stop();await pending;
  assert.deepEqual(job.status,{running:false,busy:false,last_error:null});
  assert.equal(f.store.view().sources[0].last_error,'FETCH_CANCELLED');
  assert.equal(await f.start().runOnce(),0);
});

test('automatic polling fires when due, and closing the profile stops its scheduler',async t=>{
  const f=await fixture(t),entered=deferred();
  f.configure();f.due();
  const job=f.start(async(_, {signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(new Error('FETCH_CANCELLED')),{once:true});entered.resolve();
  }),f.store,{pollMs:10});
  // Keep this test alive while the product timer is intentionally unref'ed.
  const guard=setTimeout(()=>entered.resolve(),2000);
  try {await entered.promise;assert.equal(job.status.busy,true);f.store.close();await job.stop();}
  finally {clearTimeout(guard);}
  assert.equal(job.status.running,false);
  assert.equal(job.status.busy,false);
});

test('a poll processes at most ten sources and continues the rest in a later batch',async t=>{
  const f=await fixture(t);
  const sources=[f.source,...Array.from({length:11},(_,i)=>f.store.addSource(`S${i}`,'https://example.invalid/'))];
  for(const source of sources){f.configure(60000,source);f.due(source);}
  const job=f.start();
  assert.equal(await job.runOnce(),10);
  assert.equal(await job.runOnce(),2);
  assert.equal(f.store.view().sources.filter(s=>s.status==='ready').length,12);
});

test('two independent processes race for a due source and exactly one fetches', {timeout:10000},async t=>{
  const f=await fixture(t);f.configure();f.due();
  const workers=[f.worker(),f.worker()];
  await Promise.all(workers.map(w=>w.until('ready')));
  for(const w of workers)w.child.stdin.end('go\n');
  for(const w of workers)assert.equal((await w.done)[0],0);
  assert.equal(workers.filter(w=>w.output().includes('fetched')).length,1);
  assert.deepEqual(workers.map(w=>w.output().match(/processed (\d+)/)[1]).sort(),['0','1']);
  assert.equal(f.store.view().sources[0].attempt,1);
});

test('SIGKILL leaves one recoverable attempt without immediate network replay', {timeout:10000},async t=>{
  const f=await fixture(t);f.configure();f.due();
  const worker=f.worker('crash');await worker.until('ready');worker.child.stdin.end('go\n');await worker.until('fetched');
  worker.child.kill('SIGKILL');await worker.done;
  const job=f.start();
  assert.equal(await job.runOnce(),0);
  assert.equal(f.store.view().sources[0].last_error,'INTERRUPTED');
  assert.equal(f.store.view().sources[0].attempt,1);
  assert.equal(f.store.recoverRefreshes(),0);
  f.due();assert.equal(await job.runOnce(),1);
  assert.equal(f.store.view().sources[0].attempt,2);
});

test('backup and restore retain a plan without starting it',async t=>{
  const f=await fixture(t);f.configure();
  const file=await backend.backupProfile(f.base,'main',f.provider,f.base);
  await backend.restoreProfile(f.base,'copy',f.provider,file);
  const copy=await f.open('copy');
  assert.deepEqual(copy.view(),f.store.view());
  assert.equal(copy.view().sources[0].attempt,0);
  const job=f.start(async()=>body,copy);
  assert.equal(await job.runOnce(),0);
});

test('v3 migration defaults plans off and rolls back every new column on DDL failure',async t=>{
  const f=await fixture(t);f.store.publishSubscription(f.store.beginRefresh(f.source),body);
  const before=f.store.view();f.store.close();
  f.raw.exec(`DROP INDEX sources_refresh_due; ALTER TABLE sources DROP COLUMN refresh_interval_ms;
    ALTER TABLE sources DROP COLUMN next_refresh_at; ALTER TABLE sources DROP COLUMN scheduled_attempt;
    ALTER TABLE sources DROP COLUMN auto_name; PRAGMA user_version=3; CREATE INDEX sources_refresh_due ON sources(attempt);`);
  await assert.rejects(f.open(),/already exists/);
  assert.equal(f.raw.query('PRAGMA user_version').get().user_version,3);
  assert.ok(!f.raw.query('PRAGMA table_info(sources)').all().some(c=>c.name==='refresh_interval_ms'));
  f.raw.exec('DROP INDEX sources_refresh_due');
  const next=await f.open();
  assert.deepEqual(next.view(),before);
  assert.equal(f.raw.query('PRAGMA user_version').get().user_version,10);
});

test('scheduler storage failures surface a fixed status without starting network work',async t=>{
  const f=await fixture(t);f.configure();f.due();let calls=0;
  f.raw.exec(`CREATE TRIGGER stop_claim BEFORE UPDATE OF attempt ON sources BEGIN SELECT RAISE(ABORT,'private fixture'); END`);
  const job=f.start(async()=>{calls++;return body;});
  assert.equal(await job.runOnce(),0);
  assert.equal(job.status.last_error,'SCHEDULER_FAILED');
  assert.equal(calls,0);
  f.raw.exec('DROP TRIGGER stop_claim');
  assert.equal(await job.runOnce(),1);
  assert.equal(job.status.last_error,null);
});

test('a slow failure starts a fresh interval after completion instead of draining missed polls',async t=>{
  const f=await fixture(t),entered=deferred(),release=deferred();f.configure();f.due();
  const job=f.start(async()=>{entered.resolve();await release.promise;throw new Error('FETCH_TIMEOUT');});
  const pending=job.runOnce();await entered.promise;
  // Simulate the claim deadline passing while the network request is active.
  f.due();release.resolve();assert.equal(await pending,1);
  assert.equal(f.store.view().sources[0].last_error,'FETCH_TIMEOUT');
  assert.ok(f.store.view().sources[0].next_refresh_at>Date.now());
  assert.equal(await job.runOnce(),0);
});
