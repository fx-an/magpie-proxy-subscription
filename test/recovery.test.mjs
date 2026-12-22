import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Database } from 'bun:sqlite';
import { openProfile, profileBackend } from '../plugin/index.mjs';
import { vault } from '../plugin/src/vault.mjs';
const { createManagedProfile, openManagedProfile, backupProfile, restoreProfile, systemKeys } = await profileBackend();
const url = 'https://example.invalid/secret-fixture';
const key = new Uint8Array(32).fill(7);
function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'magpie-recovery-')));
  const handles = [];
  const track = store => { handles.push(store); return store; };
  t.after(() => { for (const h of handles) h.close(); rmSync(base, { recursive: true }); });
  const keys = new Map();
  const provider = systemKeys({
    async get({name}) { return keys.get(name) ?? null; },
    async set({name,value}) { assert.ok(!keys.has(name)); keys.set(name,value); },
  });
  const create = async () => track(await createManagedProfile(base, 'main', provider));
  const open = async (id='main') => track(await openManagedProfile(base, id, provider));
  const raw = () => track(new Database(join(base, 'main', 'profile.sqlite')));
  return { base, keys, provider, create, open, track, raw };
}
function catalog(store) {
  const source = store.addSource('Private Label', url);
  function publish(connection) {
    store.publish(store.beginRefresh(source), [{name:'Blue',protocol:'http',connection}]);
    const {revision,id} = store.view().nodes[0];
    return {source,revision,node:id};
  }
  const initial = publish('fixture-connection');
  const id = store.createExit('Frozen', initial, 22000);
  return { source, id, publish, material:store.material(id,1) };
}

test('concurrent first creation elects one writer, IDs cannot escape the private root', async t => {
  const {create,keys,base,provider,open} = fixture(t);
  const results = await Promise.allSettled([create(), create()]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.message,'PROFILE_EXISTS');
  assert.equal(keys.size,1);
  await assert.rejects(createManagedProfile(base,'../escape',provider),/INVALID_PROFILE_ID/);
  await assert.rejects(open('absent'),/ENOENT/);
  assert.ok(!existsSync(join(base,'absent')));
  assert.equal(statSync(join(base,'main','key.ref')).mode & 0o777,0o600);
});

test('missing, refused and wrong keys never reinitialize storage', async t => {
  const {create,keys,base,open} = fixture(t);
  const store = await create(); const {source} = catalog(store); store.close();
  const [[name, saved]] = keys;
  const file = join(base,'main','profile.sqlite'); const before = readFileSync(file);
  keys.clear(); await assert.rejects(open(),/KEY_MISSING/);
  await assert.rejects(openManagedProfile(base,'main',{read(){throw new Error(url);}}),/^Error: KEY_UNAVAILABLE$/);
  keys.set(name,Buffer.alloc(32).toString('base64url'));
  await assert.rejects(open(),/PROTECTED_DATA_UNAVAILABLE/);
  assert.deepEqual(readFileSync(file),before);
  keys.set(name,saved); assert.equal((await open()).sourceURL(source),url);
});

test('unconfirmed key creation keeps the reference and never retries writes on open', async t => {
  const {base,open,keys,create} = fixture(t);
  await assert.rejects(createManagedProfile(base,'main',{
    create(ref,key) { keys.set(ref,key.toString('base64url')); throw new Error(url); },
  }),/KEY_CREATE_UNCONFIRMED/);
  await assert.rejects(create(),/PROFILE_EXISTS/);
  assert.deepEqual((await open()).view(),{sources:[],nodes:[],groups:[],exits:[]});
  assert.equal(keys.size,1);
});

test('failed creation with no saved key remains unavailable without another write', async t => {
  const {base,open,keys,create} = fixture(t);
  await assert.rejects(createManagedProfile(base,'main',{
    create() { throw new Error('denied'); },
  }),/KEY_CREATE_UNCONFIRMED/);
  await assert.rejects(open(),/KEY_MISSING/);
  await assert.rejects(create(),/PROFILE_EXISTS/);
  assert.equal(keys.size,0);
});

test('a missing database is never recreated by normal managed open', async t => {
  const {base,open,create} = fixture(t);
  (await create()).close();
  const path = join(base,'main','profile.sqlite');
  rmSync(path);
  await assert.rejects(open(),/ENOENT/);
  assert.ok(!existsSync(path));
});

test('authenticated backup restores into a new profile with frozen material and no live refresh', async t => {
  const {create,base,provider,open} = fixture(t);
  const store = await create(); const {source,id,publish,material} = catalog(store);
  const sourceControlToken = store.controlToken();
  publish('next'); const pending = store.beginRefresh(source);
  const backup = await backupProfile(base,'main',provider,base);
  assert.equal(statSync(backup).mode & 0o777,0o600);
  for (const value of [url,material.auth,material.connection,'Private Label','SQLite format'])
    assert.ok(!readFileSync(backup).includes(value));
  await assert.rejects(restoreProfile(base,'main',provider,backup),/PROFILE_EXISTS/);
  assert.equal(store.view().sources[0].status,'fetching');
  store.failRefresh(pending); publish('later');
  await restoreProfile(base,'copy',provider,backup);
  const copy = await open('copy');
  assert.notEqual(copy.controlToken(), sourceControlToken);
  assert.equal(copy.sourceURL(source),url);
  assert.deepEqual(copy.material(id,1),material);
  assert.equal(copy.view().sources[0].revision,2);
  assert.equal(copy.view().sources[0].last_error,'INTERRUPTED');
  assert.throws(()=>copy.failRefresh(pending),/STALE_REFRESH/);
  assert.equal(store.view().sources[0].revision,4);
});

test('wrong key, altered backup and authenticated future schema leave no target', async t => {
  const {create,base,provider,keys} = fixture(t); catalog(await create());
  const file = await backupProfile(base,'main',provider,base);
  const restore = () => restoreProfile(base,'copy',provider,file);
  const [[name,saved]] = keys;
  keys.set(name, Buffer.alloc(32).toString('base64url')); await assert.rejects(restore(),/PROTECTED_DATA_UNAVAILABLE/);
  keys.set(name,saved);
  const bytes = readFileSync(file); bytes[80] ^= 1; writeFileSync(file,bytes);
  await assert.rejects(restore(),/PROTECTED_DATA_UNAVAILABLE/);
  bytes[80] ^= 1;
  const v = vault(Buffer.from(saved,'base64url')); const header = bytes.subarray(0,40).toString();
  const db = v.decrypt(header,bytes.subarray(40)); db.writeUInt32BE(55,60);
  writeFileSync(file,Buffer.concat([Buffer.from(header),v.encrypt(header,db)])); v.destroy();
  await assert.rejects(restore(),/UNSUPPORTED_SCHEMA/);
  assert.deepEqual(readdirSync(base).sort(),['main',file.split('/').pop()].sort());
});

test('damaged historical payload is rejected before exporting a backup', async t => {
  const {create,base,raw,provider} = fixture(t); const {publish} = catalog(await create()); publish('next');
  raw().exec("UPDATE nodes SET payload='bad' WHERE revision=1");
  await assert.rejects(backupProfile(base,'main',provider,base),/PROTECTED_DATA_UNAVAILABLE/);
  assert.deepEqual(readdirSync(base),['main']);
});

test('v1 upgrade rolls back DDL on failure then retains old exits and cancels legacy refresh', async t => {
  const {create,raw,open} = fixture(t); const store = await create();
  const {source,id,material,publish} = catalog(store); publish('next'); store.beginRefresh(source); store.close();
  const db = raw();
  db.exec('ALTER TABLE sources DROP COLUMN owner; DROP INDEX sources_refresh_due; DROP TABLE account_bindings; ALTER TABLE sources DROP COLUMN refresh_interval_ms; ALTER TABLE sources DROP COLUMN next_refresh_at; ALTER TABLE sources DROP COLUMN scheduled_attempt; ALTER TABLE revisions DROP COLUMN metadata; ALTER TABLE sources DROP COLUMN auto_name; PRAGMA user_version=1'); // index collision forces rollback
  await assert.rejects(open(),/already exists/);
  assert.equal(db.query('PRAGMA user_version').get().user_version,1);
  assert.ok(!db.query('PRAGMA table_info(sources)').all().some(r=>r.name==='owner'));
  assert.equal(db.query('SELECT status FROM sources').get().status,'fetching');
  db.exec('DROP INDEX exits_snapshot');
  const copy = await open();
  assert.equal(db.query('PRAGMA user_version').get().user_version,10);
  assert.equal(db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='account_bindings'").get().name,
    'account_bindings');
  assert.deepEqual(copy.material(id,1),material);
  assert.equal(copy.view().sources[0].last_error,'INTERRUPTED');
  assert.equal(copy.view().sources[0].revision,2);
});

test('pruning rolls back on error, retains disabled snapshots and never recycles retired ports', async t => {
  const {create,raw,open} = fixture(t); const store = await create();
  const {id,material,publish} = catalog(store); const old = publish('second');
  const retired = store.createExit('Retired',old,22001); store.retireUnbound(retired,1);
  const current = publish('current'); const db = raw();
  db.exec("CREATE TRIGGER stop BEFORE DELETE ON revisions BEGIN SELECT RAISE(ABORT,'stop'); END");
  assert.throws(()=>store.pruneHistory(),/stop/);
  assert.equal(db.query('SELECT count(*) AS n FROM nodes').get().n,3);
  assert.equal(db.query('SELECT count(*) AS n FROM exits').get().n,2);
  db.exec('DROP TRIGGER stop'); const second = await open();
  assert.equal(second.pruneHistory(),1); assert.equal(store.pruneHistory(),0);
  assert.deepEqual(store.material(id,1),material);
  store.replaceSnapshot(id,1,current); assert.equal(second.pruneHistory(),1);
  assert.equal(second.material(id,2).connection,'current');
  assert.throws(() => second.createExit('new',current,22001),/PORT_RESERVED/);
});

test('a live peer survives recovery, SIGKILL releases ownership and stale results stay rejected', {timeout:10000}, async t => {
  const {base,track} = fixture(t); const store = track(await openProfile(base,key));
  const {source,id,material} = catalog(store);
  const worker = spawn(process.execPath,[fileURLToPath(new URL('./refresh-worker.mjs',import.meta.url)),base,source],{
    cwd:base,env:{HOME:base,PATH:'',BUN_INSTALL_AUTO:'disable'},stdio:['pipe','pipe','inherit'],timeout:6000,
  });
  const done = once(worker,'close');
  try {
    const [chunk] = await Promise.race([once(worker.stdout,'data'),done.then(()=>{throw new Error('EARLY_EXIT');})]);
    const ticket = JSON.parse(chunk.toString());
    const other = track(await openProfile(base,key));
    assert.equal(other.recoverRefreshes(),0);
    assert.equal(other.view().sources[0].status,'fetching');
    assert.throws(()=>other.failRefresh(ticket),/STALE_REFRESH/);
    worker.kill('SIGKILL'); assert.equal((await done)[1],'SIGKILL');
    assert.equal(other.recoverRefreshes(),1); assert.equal(store.recoverRefreshes(),0);
    assert.equal(store.view().sources[0].last_error,'INTERRUPTED');
    assert.deepEqual(store.material(id,1),material);
    assert.throws(()=>store.publish(ticket,[]),/STALE_REFRESH/);
    const next = store.beginRefresh(source); assert.ok(next.attempt > ticket.attempt);
    store.close(); const reopened = track(await openProfile(base,key));
    assert.equal(reopened.view().sources[0].last_error,'INTERRUPTED');
  } finally { if (worker.exitCode===null && worker.signalCode===null) worker.kill(); await done; }
});

test('backup excludes another connection’s uncommitted data', async t => {
  const {create,base,provider,open,raw} = fixture(t);
  const store = await create(); catalog(store);
  const db = raw();
  // Hold a pending change after the key read. The backup must wait or refuse,
  // never export a partial update. Release before testing the next snapshot.
  db.exec("BEGIN IMMEDIATE; UPDATE sources SET name='Pending'");
  try {
    await assert.rejects(backupProfile(base,'main',provider,base),/locked|busy/i);
    assert.deepEqual(readdirSync(base),['main']);
  } finally { db.exec('ROLLBACK'); }
  const file = await backupProfile(base,'main',provider,base);
  await restoreProfile(base,'restored',provider,file);
  assert.equal((await open('restored')).view().sources[0].name,'Private Label');
});

test('pruning during a refresh keeps current rows and all enabled snapshots across sources', async t => {
  const {create,open} = fixture(t); const store = await create();
  const {source,id,material,publish} = catalog(store);
  store.setEnabled(id,1,true); publish('second'); publish('third');
  const other = store.addSource('Other',url);
  store.publish(store.beginRefresh(other),[{name:'Other',protocol:'socks5',connection:'other'}]);
  const ticket = store.beginRefresh(source); const peer = await open();
  assert.equal(peer.pruneHistory(),1);
  assert.deepEqual(peer.material(id,2),material);
  assert.deepEqual(peer.view().nodes.map(n=>n.revision),[3,1]);
  store.publish(ticket,[{name:'Fourth',protocol:'http',connection:'fourth'}]);
  assert.equal(peer.pruneHistory(),1);
  assert.deepEqual(peer.view().nodes.map(n=>n.revision),[1,4]);
  assert.deepEqual(peer.material(id,2),material);
});

test('authenticated image with broken foreign keys is discarded before publication', async t => {
  const {base,create,keys,provider,raw} = fixture(t); const store = await create();
  catalog(store); store.close();
  const db = raw(); db.exec("PRAGMA foreign_keys=OFF; UPDATE exits SET node='missing'");
  const [[ref,saved]] = keys; const v = vault(Buffer.from(saved,'base64url'));
  const header = 'MPS1'+ref; const file = join(base,'damaged.mps');
  writeFileSync(file,Buffer.concat([Buffer.from(header),v.encrypt(header,db.serialize())]),{mode:0o600});
  v.destroy();
  await assert.rejects(restoreProfile(base,'copy',provider,file),/INVALID_SNAPSHOT/);
  assert.deepEqual(readdirSync(base).sort(),['damaged.mps','main']);
});
