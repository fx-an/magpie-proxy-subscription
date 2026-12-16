// Explicit local integration using already cached official archives only.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {temporaryPrivateDirectory} from '../plugin/src/filesystem.mjs';
import {coreReleases,coreRelease} from '../plugin/src/core-releases.mjs';
import {openCoreRegistry} from '../plugin/src/core-install.mjs';
import {buildCoreConfig} from '../plugin/src/core-config.mjs';
import {checkCoreConfig} from '../plugin/src/core-check.mjs';
const [cache]=process.argv.slice(2);
if(!cache)throw new Error('EXPECTED_OFFLINE_CACHE');
const root=temporaryPrivateDirectory(tmpdir(),'core-import-real-');
let store;
try {
 store=openCoreRegistry(root);
 for(const release of coreReleases){
  const directory=`${release.platform==='win32'?'windows':release.platform}-${release.arch}`;
  const result=store.importArchive(join(resolve(cache),directory,release.archive.name),release);
  assert.equal(result.reused,false);
  assert.deepEqual(store.active(),{generation:0,artifact:null});
  process.stdout.write(`${release.platform}/${release.arch} archive imported and executable verified\n`);
 }
 assert.equal(store.list().length,6);
 const target=coreRelease(),record=store.list().find(item=>item.platform===target.platform&&item.arch===target.arch);
 assert.equal(store.activate(record.id,0),1);store.close();store=openCoreRegistry(root);
 const active=store.resolveActive();assert.equal(active.id,record.id);
 const plan=buildCoreConfig('http',JSON.stringify({server:'proxy.invalid',port:80}),{port:31118,auth:randomBytes(32).toString('base64url')});
 assert.equal((await checkCoreConfig(plan,{executable:active.executable,directory:root})).valid,true);
 process.stdout.write('6/6 official imports passed; active native core passed offline configuration check\n');
 execFileSync(process.execPath,[fileURLToPath(new URL('./core-runtime-native.mjs',import.meta.url)),root],{stdio:'inherit',timeout:90000});
}finally{store?.close();rmSync(root,{recursive:true,force:true});}
