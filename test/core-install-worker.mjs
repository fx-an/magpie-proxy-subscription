import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {coreRegistry} from '../plugin/src/core-install.mjs';
const [root,archivePath]=process.argv.slice(2);
const hash=b=>createHash('sha256').update(b).digest('hex');
const bytes=Buffer.from('first synthetic binary'),archive=gzipSync(bytes);
const release={version:'0.0.1',platform:process.platform,arch:process.arch,size:bytes.length,sha256:hash(bytes),
 archive:{name:'fixture.gz',size:archive.length,sha256:hash(archive)}};
const store=coreRegistry({releaseFor:()=>release,inspect:(path,r)=>{if(hash(readFileSync(path))!==r.sha256)throw new Error('CORE_UNAVAILABLE');}})(root);
try{
 process.stdout.write('ready\n');await once(process.stdin,'data');
 const result=store.importArchive(archivePath);let activated=false;
 try{store.activate(result.id,0);activated=true;}catch(error){if(error.message!=='STALE_CORE_SELECTION')throw error;}
 process.stdout.write(JSON.stringify({...result,activated})+'\n');
}finally{store.close();process.stdin.destroy();}
