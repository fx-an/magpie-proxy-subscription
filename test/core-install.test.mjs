import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {crc32,deflateRawSync,gzipSync} from 'node:zlib';
import {chmodSync,existsSync,mkdirSync,readFileSync,readdirSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Database} from 'bun:sqlite';
import {coreRegistry} from '../plugin/src/core-install.mjs';
import {coreRelease} from '../plugin/src/core-releases.mjs';
import {decodeCoreArchive} from '../plugin/src/core-archive.mjs';
import {temporaryPrivateDirectory} from '../plugin/src/filesystem.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function zip(bytes,name='mihomo.exe') {
 const filename=Buffer.from(name),compressed=deflateRawSync(bytes),local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);
 local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);
 local.writeUInt32LE(crc32(bytes),14);local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(bytes.length,22);local.writeUInt16LE(filename.length,26);
 central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,6);central.writeUInt16LE(8,10);
 central.writeUInt32LE(crc32(bytes),16);central.writeUInt32LE(compressed.length,20);central.writeUInt32LE(bytes.length,24);central.writeUInt16LE(filename.length,28);
 const cd=30+filename.length+compressed.length,cdSize=46+filename.length;
 end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(cdSize,12);end.writeUInt32LE(cd,16);
 return Buffer.concat([local,filename,compressed,central,filename,end]);
}
function artifact(bytes,format='gz',version='0.0.1') {
 const archive=format==='zip'?zip(bytes):gzipSync(bytes);
 return {bytes,archive,release:{version,platform:process.platform,arch:process.arch,size:bytes.length,sha256:hash(bytes),
  archive:{name:`fixture.${format}`,entry:'mihomo.exe',size:archive.length,sha256:hash(archive)}}};
}
function repin(input,bytes){return {...input,archive:{...input.archive,size:bytes.length,sha256:hash(bytes)}};}
function fixture(t) {
 const root=temporaryPrivateDirectory(tmpdir(),'core-install-test-'),registry=join(root,'registry');mkdirSync(registry,{mode:0o700});
 const items=[artifact(Buffer.from('first synthetic binary')),artifact(Buffer.from('second synthetic binary'),'gz','0.0.2')];
 const foreign=artifact(Buffer.from('foreign synthetic binary'),'zip');foreign.release={...foreign.release,platform:process.platform==='win32'?'linux':'win32'};items.push(foreign);
 const handles=[];
 t.after(()=>{for(const h of handles)h.close();rmSync(root,{recursive:true});});
 const releaseFor=(platform=process.platform,arch=process.arch,version='0.0.1')=>{
  const found=items.find(x=>x.release.platform===platform&&x.release.arch===arch&&x.release.version===version);
  if(!found)throw new Error('UNSUPPORTED_CORE');return found.release;
 };
 const inspect=(file,release)=>{const bytes=readFileSync(file);if(bytes.length!==release.size||hash(bytes)!==release.sha256)throw new Error('CORE_UNAVAILABLE');return release;};
 const open=()=>{const h=coreRegistry({releaseFor,inspect})(registry);handles.push(h);return h;};
 const file=(item=items[0])=>{const path=join(root,`archive-${item.release.platform}-${item.release.version}.${item.release.archive.name.split('.').pop()}`);writeFileSync(path,item.archive,{mode:0o600});return path;};
 const raw=()=>{const h=new Database(join(registry,'core-registry.sqlite'));handles.push(h);return h;};
 return {root,registry,items,open,file,raw};
}

test('gzip and one-entry Windows zip decoding checks archive and expanded hashes',()=>{
 for(const format of ['gz','zip']){
  const item=artifact(Buffer.from('synthetic payload'),format);
  assert.deepEqual(decodeCoreArchive(item.archive,item.release),item.bytes);
  assert.throws(()=>decodeCoreArchive(item.archive,{...item.release,sha256:'0'.repeat(64)}),/INVALID_CORE_ARCHIVE/);
  const bad=Buffer.from(item.archive);bad[0]^=1;
  assert.throws(()=>decodeCoreArchive(bad,item.release),/^Error: INVALID_CORE_ARCHIVE$/);
 }
});

test('gzip rejects trailing members, truncation, CRC corruption and excessive expansion',()=>{
 const item=artifact(Buffer.alloc(1000,7));
 for(const data of [Buffer.concat([item.archive,item.archive]),item.archive.subarray(0,-1),Buffer.concat([item.archive,Buffer.from('extra')])])
  assert.throws(()=>decodeCoreArchive(data,repin(item.release,data)),/INVALID_CORE_ARCHIVE/);
 const crc=Buffer.from(item.archive);crc[crc.length-8]^=1;
 assert.throws(()=>decodeCoreArchive(crc,repin(item.release,crc)),/INVALID_CORE_ARCHIVE/);
 assert.throws(()=>decodeCoreArchive(item.archive,{...item.release,size:1}),/INVALID_CORE_ARCHIVE/);
});

test('zip refuses path names, symlinks, descriptors, multiple entries and malformed offsets',()=>{
 const item=artifact(Buffer.from('synthetic'),'zip');
 const path=zip(item.bytes,'../mihomo.exe');
 assert.throws(()=>decodeCoreArchive(path,repin(item.release,path)),/INVALID_CORE_ARCHIVE/);
 const original=item.archive,cd=original.readUInt32LE(original.length-6);
 for(const mutate of [
  b=>b.writeUInt16LE(2,b.length-12), b=>b.writeUInt32LE(0xffffffff,b.length-6),
  b=>b.writeUInt16LE(8,6),b=>b.writeUInt16LE(8,cd+8),b=>b.writeUInt32LE(0xa0000000,cd+38),
  b=>b.writeUInt32LE(0xffffffff,cd+20),b=>b.writeUInt32LE(1,cd+42),
 ]){const data=Buffer.from(original);mutate(data);assert.throws(()=>decodeCoreArchive(data,repin(item.release,data)),/INVALID_CORE_ARCHIVE/);}
});

test('import is explicit, is idempotent and never activates a core',t=>{
 const f=fixture(t),store=f.open();assert.deepEqual(store.list(),[]);assert.deepEqual(store.active(),{generation:0,artifact:null});
 const first=store.importArchive(f.file());assert.equal(first.reused,false);assert.equal(store.list().length,1);assert.equal(store.list()[0].active,false);
 assert.deepEqual(store.importArchive(f.file()),{id:first.id,reused:true});
 assert.throws(()=>store.resolveActive(),/NO_ACTIVE_CORE/);
 assert.equal(store.activate(first.id,0),1);assert.equal(store.activate(first.id,1),1);
 const resolved=store.resolveActive();assert.equal(resolved.id,first.id);assert.deepEqual(readFileSync(resolved.executable),f.items[0].bytes);
 store.close();const reopened=f.open();assert.deepEqual(reopened.active(),{generation:1,artifact:first.id});assert.equal(reopened.resolveActive().id,first.id);
});

test('bad archive and a failed replacement leave the active executable unchanged',t=>{
 const f=fixture(t),store=f.open(),first=store.importArchive(f.file());store.activate(first.id,0);
 const before=store.resolveActive(),file=f.file(f.items[1]);writeFileSync(file,Buffer.alloc(f.items[1].archive.length));
 assert.throws(()=>store.importArchive(file,{version:'0.0.2'}),/INVALID_CORE_ARCHIVE/);
 assert.equal(store.resolveActive().id,before.id);assert.deepEqual(readFileSync(before.executable),f.items[0].bytes);
 const next=store.importArchive(f.file(f.items[1]),{version:'0.0.2'});
 const raw=f.raw();raw.exec("CREATE TRIGGER stop BEFORE UPDATE ON active BEGIN SELECT RAISE(ABORT,'fixture'); END");
 assert.throws(()=>store.activate(next.id,1),/fixture/);
 assert.deepEqual(store.active(),{generation:1,artifact:first.id});assert.equal(store.resolveActive().id,first.id);
});

test('activation requires a fresh preview, a native artifact and intact immutable files',t=>{
 const f=fixture(t),store=f.open(),first=store.importArchive(f.file());store.activate(first.id,0);
 assert.throws(()=>store.activate(first.id,0),/STALE_CORE_SELECTION/);
 assert.throws(()=>store.activate('unknown',1),/UNKNOWN_CORE_ARTIFACT/);
 const foreign=store.importArchive(f.file(f.items[2]),{platform:f.items[2].release.platform});
 assert.throws(()=>store.activate(foreign.id,0),/FOREIGN_CORE_ARTIFACT/);
 const active=store.resolveActive();writeFileSync(active.executable,'modified');
 assert.throws(()=>store.resolveActive(),/CORE_INSTALLATION_DAMAGED/);
 assert.throws(()=>store.importArchive(f.file()),/CORE_INSTALLATION_DAMAGED/);
 assert.equal(readFileSync(active.executable,'utf8'),'modified');
});

test('an interrupted publish is reconciled by a later import without replacing its directory',t=>{
 const f=fixture(t),store=f.open(),raw=f.raw();
 raw.exec("CREATE TRIGGER stop BEFORE INSERT ON artifacts BEGIN SELECT RAISE(ABORT,'fixture'); END");
 assert.throws(()=>store.importArchive(f.file()),/CORE_IMPORT_FAILED/);
 assert.deepEqual(store.list(),[]);assert.deepEqual(store.active(),{generation:0,artifact:null});
 const [directory]=readdirSync(f.registry).filter(x=>x.startsWith('0.0.1-'));
 assert.ok(directory);const path=join(f.registry,directory);assert.ok(existsSync(path));
 assert.equal(readdirSync(f.registry).filter(x=>x.startsWith('core-import-')).length,0);
 raw.exec('DROP TRIGGER stop');const result=store.importArchive(f.file());assert.equal(result.id,directory);assert.equal(store.list().length,1);
});

test('unrecognized files and symlinked input are not overwritten or followed',t=>{
 const f=fixture(t),store=f.open(),archive=f.file(),link=join(f.root,'linked.gz');
 symlinkSync(archive,link);assert.throws(()=>store.importArchive(link),/INVALID_CORE_ARCHIVE/);
 const item=f.items[0].release,id=`${item.version}-${item.platform}-${item.arch}-${item.sha256}`;
 mkdirSync(join(f.registry,id),{mode:0o700});writeFileSync(join(f.registry,id,'unowned'),'leave me');
 assert.throws(()=>store.importArchive(archive),/CORE_INSTALLATION_DAMAGED/);
 assert.equal(readFileSync(join(f.registry,id,'unowned'),'utf8'),'leave me');assert.deepEqual(store.list(),[]);
});

test('two independent processes publish one artifact and only one stale-preview activation succeeds',{timeout:120000},async t=>{
 const {spawn}=await import('node:child_process');const {once}=await import('node:events');const {fileURLToPath}=await import('node:url');
 const f=fixture(t),store=f.open(),archive=f.file();
 const workers=Array.from({length:2},()=>{
  const child=spawn(process.execPath,[fileURLToPath(new URL('./core-install-worker.mjs',import.meta.url)),f.registry,archive],
   {env:{...process.env,BUN_INSTALL_AUTO:'disable'},stdio:['pipe','pipe','pipe'],timeout:90000});
  let output='',errors='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>errors+=b);
  const done=once(child,'close');
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await done;});
  const ready=(async()=>{while(!output.includes('ready\n'))await Promise.race([once(child.stdout,'data'),done.then(()=>{throw new Error(errors||'EARLY_EXIT');})]);})();
  return {child,done,ready,result:()=>JSON.parse(output.trim().split('\n')[1])};
 });
 await Promise.all(workers.map(w=>w.ready));for(const w of workers)w.child.stdin.end('go\n');
 for(const w of workers)assert.equal((await w.done)[0],0);
 assert.equal(workers.filter(w=>w.result().reused).length,1);
 assert.equal(workers.filter(w=>w.result().activated).length,1);
 assert.equal(store.list().length,1);assert.equal(store.active().generation,1);
});

test('an unregistered version cannot silently select a different artifact',t=>{
 const f=fixture(t),store=f.open();
 assert.throws(()=>store.importArchive(f.file(),{version:'unregistered'}),/UNSUPPORTED_CORE/);
 assert.throws(()=>coreRelease(process.platform,process.arch,'unregistered'),/UNSUPPORTED_CORE/);
 assert.deepEqual(store.list(),[]);
});


test('unknown and future registry files are refused without rewriting their data',t=>{
 const f=fixture(t),store=f.open(),raw=f.raw();store.close();
 raw.exec('PRAGMA application_id=123');
 const file=join(f.registry,'core-registry.sqlite'),before=readFileSync(file);
 assert.throws(()=>f.open(),/INVALID_CORE_REGISTRY/);assert.deepEqual(readFileSync(file),before);
 raw.exec('PRAGMA user_version=99');
 const future=readFileSync(file);assert.throws(()=>f.open(),/UNSUPPORTED_CORE_REGISTRY/);assert.deepEqual(readFileSync(file),future);
});

test('an empty SQLite database owned by another application is preserved',t=>{
 const f=fixture(t),file=join(f.registry,'core-registry.sqlite');
 writeFileSync(file,'',{mode:0o600});
 const raw=f.raw();
 raw.exec('PRAGMA application_id=123');
 const before=readFileSync(file);
 assert.throws(()=>f.open(),/INVALID_CORE_REGISTRY/);
 assert.deepEqual(readFileSync(file),before);
 assert.equal(raw.query('PRAGMA application_id').get().application_id,123);
 assert.equal(raw.query('PRAGMA user_version').get().user_version,0);
});

test('a corrupted active record cannot resolve a foreign-platform executable',t=>{
 const f=fixture(t),store=f.open(),first=store.importArchive(f.file());
 store.activate(first.id,0);
 const foreign=store.importArchive(f.file(f.items[2]),{platform:f.items[2].release.platform});
 f.raw().query('UPDATE active SET artifact=?').run(foreign.id);
 assert.throws(()=>store.resolveActive(),/INVALID_CORE_REGISTRY/);
});
