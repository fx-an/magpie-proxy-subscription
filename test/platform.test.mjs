import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, fstatSync, openSync, closeSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Database } from 'bun:sqlite';
import { profileBackend } from '../plugin/index.mjs';
import { temporaryPrivateDirectory, assertPrivateDirectory, assertPrivateFile } from '../plugin/src/filesystem.mjs';
import { coreReleases, coreRelease } from '../plugin/src/core-releases.mjs';
const backend=await profileBackend();
const body=Buffer.from('http://proxy.invalid:80#Synthetic');
async function fixture(t) {
 const root=temporaryPrivateDirectory(tmpdir(),'platform-test-'),handles=[],jobs=[];
 t.after(async()=>{for(const job of jobs)await job.stop();for(const h of handles)h.close();rmSync(root,{recursive:true,force:true});});
 const keys=new Map(),provider=backend.systemKeys({
  async get({name}){return keys.get(name)??null;},async set({name,value}){keys.set(name,value);},
 });
 const track=h=>{handles.push(h);return h;};
 const store=track(await backend.createManagedProfile(root,'main',provider));
 const source=store.addSource('Synthetic','https://example.invalid/list');
 const raw=track(new Database(join(root,'main','profile.sqlite')));
 const open=async(id='main')=>track(await backend.openManagedProfile(root,id,provider));
 const start=(h=store)=>{const job=h.startScheduler({pollMs:60000},async()=>body);jobs.push(job);return job;};
 return {root,store,source,provider,keys,raw,open,start};
}

test('six platform and architecture combinations have distinct pinned official artifacts',()=>{
 assert.equal(coreReleases.length,6);
 assert.equal(new Set(coreReleases.map(r=>r.platform+'/'+r.arch)).size,6);
 for(const platform of ['darwin','linux','win32'])for(const arch of ['x64','arm64']){
  const r=coreRelease(platform,arch);
  assert.equal(r.version,'1.19.35');assert.match(r.sha256,/^[a-f0-9]{64}$/);
  assert.match(r.archive.sha256,/^[a-f0-9]{64}$/);assert.ok(r.archive.url.startsWith('https://github.com/MetaCubeX/mihomo/releases/download/'));
  assert.equal(r.format,{darwin:'macho',linux:'elf',win32:'pe'}[platform]);
 }
 assert.equal(coreRelease().platform,process.platform);assert.equal(coreRelease().arch,process.arch);
 assert.throws(()=>coreRelease('freebsd','x64'),/UNSUPPORTED_CORE/);
 assert.throws(()=>coreRelease('linux','ia32'),/UNSUPPORTED_CORE/);
});

test('native private directory and file checks reject widened access',async t=>{
 const f=await fixture(t);assertPrivateDirectory(f.root);
 const file=join(f.root,'access-test');writeFileSync(file,'synthetic',{mode:0o600});
 const validate=()=>{const fd=openSync(file,'r');try{assertPrivateFile(file,fstatSync(fd));}finally{closeSync(fd);}};
 validate();
 if(process.platform==='win32')execFileSync(join(process.env.SystemRoot,'System32','icacls.exe'),[file,'/grant','*S-1-1-0:(R)'],{stdio:'ignore'});
 else chmodSync(file,0o644);
 assert.throws(validate,/UNSAFE/);
});

test('managed profiles, snapshots, schedules and encrypted restore work with an injected native key adapter',async t=>{
 const f=await fixture(t);
 f.store.publishSubscription(f.store.beginRefresh(f.source),body);
 const node=f.store.view().nodes[0];
 const id=f.store.createExit('Frozen',{source:f.source,revision:node.revision,node:node.id},22011);
 const material=f.store.material(id,1);
 f.store.configureRefresh(f.source,1,60000);
 const file=await backend.backupProfile(f.root,'main',f.provider,f.root);
 await backend.restoreProfile(f.root,'copy',f.provider,file);
 const copy=await f.open('copy');assert.deepEqual(copy.view(),f.store.view());assert.deepEqual(copy.material(id,1),material);
 const reopened=await f.open();assert.deepEqual(reopened.material(id,1),material);
 for(const name of ['con','aux','nul','prn','com1','lpt9'])
  await assert.rejects(backend.createManagedProfile(f.root,name,f.provider),/INVALID_PROFILE_ID/);
});

test('SQLite owner locks protect active peers and release after a killed owner process', {timeout:120000}, async t=>{
 const f=await fixture(t);
 const worker=spawn(process.execPath,[fileURLToPath(new URL('./platform-worker.mjs',import.meta.url)),join(f.root,'main'),f.source],{env:{...process.env,BUN_INSTALL_AUTO:'disable',PLATFORM_FIXTURE_KEY:[...f.keys.values()][0]},stdio:['ignore','pipe','pipe'],timeout:90000});
 const done=once(worker,'close');
 t.after(async()=>{if(worker.exitCode===null&&worker.signalCode===null)worker.kill('SIGKILL');await done;});
 const [data]=await Promise.race([once(worker.stdout,'data'),done.then(()=>{throw new Error('WORKER_EXIT');})]);
 const ticket=JSON.parse(data.toString());
 const peer=await f.open();assert.equal(peer.recoverRefreshes(),0);
 assert.equal(peer.view().sources[0].status,'fetching');
 worker.kill('SIGKILL');await done;
 assert.equal(peer.recoverRefreshes(),1);assert.equal(peer.recoverRefreshes(),0);
 assert.throws(()=>peer.publishSubscription(ticket,body),/STALE_REFRESH/);
});

test('two stores claim a scheduled source once, and disabling keeps the published catalog',async t=>{
 const f=await fixture(t);f.store.configureRefresh(f.source,1,60000);
 f.raw.query('UPDATE sources SET next_refresh_at=?').run(Date.now()-1);
 const first=f.start(),second=f.start(await f.open());
 const counts=await Promise.all([first.runOnce(),second.runOnce()]);assert.equal(counts[0]+counts[1],1);
 const before=f.store.view().nodes;
 f.store.configureRefresh(f.source,2,0);assert.equal(await first.runOnce(),0);
 assert.deepEqual(f.store.view().nodes,before);
});


test('v4 upgrade retires legacy refresh tickets without deleting legacy lock files',async t=>{
 const f=await fixture(t);
 f.store.publishSubscription(f.store.beginRefresh(f.source),body);
 const before=f.store.view().nodes;
 f.store.close();
 const marker='refresh-00000000-0000-4000-8000-000000000000.lock';
 const path=join(f.root,'main',marker);writeFileSync(path,'legacy marker',{mode:0o600});
 f.raw.query("UPDATE sources SET status='fetching',owner=? WHERE id=?").run(marker,f.source);
 f.raw.exec('ALTER TABLE sources DROP COLUMN auto_name; PRAGMA user_version=4');
 const upgraded=await f.open();
 assert.equal(f.raw.query('PRAGMA user_version').get().user_version,10);
 assert.equal(upgraded.view().sources[0].last_error,'INTERRUPTED');
 assert.deepEqual(upgraded.view().nodes,before);
 assert.ok(existsSync(path));assert.equal(readFileSync(path,'utf8'),'legacy marker');
});

test('corrupt SQLite owner markers fail closed without being replaced',async t=>{
 const f=await fixture(t);f.store.close();
 const path=join(f.root,'main','refresh-00000000-0000-4000-8000-000000000000.owner.sqlite');
 writeFileSync(path,'corrupt synthetic marker',{mode:0o600});
 await assert.rejects(f.open());
 assert.equal(readFileSync(path,'utf8'),'corrupt synthetic marker');
});


test('checking an active owner in the same process preserves its lock against another process',{timeout:120000},async t=>{
 const f=await fixture(t);f.store.beginRefresh(f.source);
 assert.equal(f.store.recoverRefreshes(),0);
 const worker=spawn(process.execPath,[fileURLToPath(new URL('./platform-worker.mjs',import.meta.url)),join(f.root,'main'),f.source,'inspect'],
  {env:{...process.env,BUN_INSTALL_AUTO:'disable',PLATFORM_FIXTURE_KEY:[...f.keys.values()][0]},stdio:['ignore','pipe','pipe'],timeout:90000});
 const done=once(worker,'close');let output='';worker.stdout.on('data',chunk=>output+=chunk);
 t.after(async()=>{if(worker.exitCode===null&&worker.signalCode===null)worker.kill();await done;});
 assert.equal((await done)[0],0);
 assert.deepEqual(JSON.parse(output),{status:'fetching',recovered:0});
});
