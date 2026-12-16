import { Database } from 'bun:sqlite';
import { closeSync, constants, existsSync, fstatSync, fsyncSync, openSync, readSync,
  readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { assertPrivateDirectory, assertPrivateFile, temporaryPrivateDirectory } from './filesystem.mjs';
import { coreRelease } from './core-releases.mjs';
import { inspectCoreExecutable } from './core-check.mjs';
import { decodeCoreArchive } from './core-archive.mjs';

function check(ok, code) {if(!ok)throw new Error(code);}
const idFor=r=>`${r.version}-${r.platform}-${r.arch}-${r.sha256}`;
const fileFor=r=>r.platform==='win32'?'mihomo.exe':'mihomo';
const application=0x4d505343;
function writeNew(path, bytes, mode) {
  const fd=openSync(path,'wx',mode);
  try {writeFileSync(fd,bytes);fsyncSync(fd);} finally {closeSync(fd);}
}
function archiveBytes(path, release) {
  let fd;
  try {
    check(typeof path==='string' && isAbsolute(path) && realpathSync(path)===path,'INVALID_CORE_ARCHIVE');
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const st=fstatSync(fd);
    check(st.isFile() && st.nlink===1 && st.size===release.archive.size,'INVALID_CORE_ARCHIVE');
    const bytes=Buffer.allocUnsafe(release.archive.size+1);let total=0,n;
    while(total<bytes.length && (n=readSync(fd,bytes,total,bytes.length-total,null))>0)total+=n;
    const after=fstatSync(fd);
    check(total===release.archive.size && st.size===after.size && st.mtimeMs===after.mtimeMs && st.ctimeMs===after.ctimeMs,'INVALID_CORE_ARCHIVE');
    return bytes.subarray(0,total);
  } catch {throw new Error('INVALID_CORE_ARCHIVE');}
  finally {if(fd!==undefined)closeSync(fd);}
}

// Dependencies are trusted test seams. Production uses only registered official
// records. Import never executes the executable or changes the active record.
export function coreRegistry({ releaseFor=coreRelease, inspect=inspectCoreExecutable, decode=decodeCoreArchive } = {}) {
  return function openCoreRegistry(root) {
    assertPrivateDirectory(root);
    const path=join(root,'core-registry.sqlite');
    const fd=openSync(path,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);
    try {assertPrivateFile(path,fstatSync(fd));} finally {closeSync(fd);}
    let db=new Database(path,{strict:true,readwrite:true,create:false});
    try {
      db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;');
      db.transaction(()=>{
        const version=db.query('PRAGMA user_version').get().user_version;
        if(version===0){
          check(db.query('PRAGMA application_id').get().application_id===0,'INVALID_CORE_REGISTRY');
          check(!db.query('SELECT 1 FROM sqlite_master LIMIT 1').get(),'UNKNOWN_CORE_REGISTRY');
          db.exec(`CREATE TABLE artifacts(id TEXT PRIMARY KEY,version TEXT NOT NULL,platform TEXT NOT NULL,arch TEXT NOT NULL,
            sha256 TEXT NOT NULL,size INTEGER NOT NULL,installed_at INTEGER NOT NULL);
            CREATE TABLE active(platform TEXT,arch TEXT,artifact TEXT REFERENCES artifacts(id),generation INTEGER NOT NULL,
            PRIMARY KEY(platform,arch)); PRAGMA user_version=1; PRAGMA application_id=${application};`);
        }else check(version===1,'UNSUPPORTED_CORE_REGISTRY');
        check(db.query('PRAGMA application_id').get().application_id===application,'INVALID_CORE_REGISTRY');
      }).immediate();
    }catch(error){db.close();throw error;}
    const write=fn=>db.transaction(fn).immediate();
    const one=(sql,...args)=>db.query(sql).get(...args);
    function releaseOf(row) {
      const release=releaseFor(row.platform,row.arch,row.version);
      check(row.id===idFor(release) && row.sha256===release.sha256 && row.size===release.size,'INVALID_CORE_REGISTRY');
      return release;
    }
    function verifyInstalled(release) {
      const directory=join(root,idFor(release));
      try {
        assertPrivateDirectory(directory);
        const entries=readdirSync(directory);
        check(entries.length===1 && entries[0]===fileFor(release),'CORE_INSTALLATION_DAMAGED');
        inspect(join(directory,fileFor(release)),release);
        return join(directory,fileFor(release));
      }catch{throw new Error('CORE_INSTALLATION_DAMAGED');}
    }
    function record(release) {
      db.query('INSERT INTO artifacts VALUES (?,?,?,?,?,?,?)').run(idFor(release),release.version,release.platform,
        release.arch,release.sha256,release.size,Date.now());
    }
    return {
      close(){db?.close();db=null;},
      importArchive(archive, {platform=process.platform,arch=process.arch,version} = {}) {
        const release=releaseFor(platform,arch,version),id=idFor(release),target=join(root,id);
        // All untrusted input work happens before acquiring the registry writer.
        const bytes=decode(archiveBytes(archive,release),release);
        let stage;
        try {
          stage=temporaryPrivateDirectory(root,'core-import-');
          writeNew(join(stage,fileFor(release)),bytes,0o700);
          inspect(join(stage,fileFor(release)),release);
          return write(()=>{
            const existing=one('SELECT * FROM artifacts WHERE id=?',id);
            if(existing){releaseOf(existing);verifyInstalled(release);return {id,reused:true};}
            if(existsSync(target)) {
              // An interrupted rename may have published a valid directory before
              // the SQLite commit. Recheck it and register, never overwrite it.
              verifyInstalled(release);
            }else renameSync(stage,target);
            record(release);
            return {id,reused:false};
          });
        }catch(error){
          const known=['INVALID_CORE_ARCHIVE','CORE_INSTALLATION_DAMAGED','INVALID_CORE_REGISTRY'];
          throw new Error(known.includes(error.message)?error.message:'CORE_IMPORT_FAILED');
        }finally {if(stage && existsSync(stage))rmSync(stage,{recursive:true});}
      },
      list() {
        return db.transaction(()=>db.query(`SELECT a.*,COALESCE(s.generation,0) AS activeGeneration,
          CASE WHEN s.artifact=a.id THEN 1 ELSE 0 END AS active FROM artifacts a
          LEFT JOIN active s ON s.platform=a.platform AND s.arch=a.arch ORDER BY a.installed_at,a.id`).all()
          .map(row=>{releaseOf(row);return {...row,active:!!row.active};}))();
      },
      active() {
        const row=one('SELECT * FROM active WHERE platform=? AND arch=?',process.platform,process.arch);
        if(!row)return {generation:0,artifact:null};
        return {generation:row.generation,artifact:row.artifact};
      },
      activate(id, expectedGeneration) {
        return write(()=>{
          const row=one('SELECT * FROM artifacts WHERE id=?',id);
          check(row,'UNKNOWN_CORE_ARTIFACT');
          const release=releaseOf(row);
          check(release.platform===process.platform && release.arch===process.arch,'FOREIGN_CORE_ARTIFACT');
          const current=one('SELECT * FROM active WHERE platform=? AND arch=?',release.platform,release.arch);
          check(Number.isSafeInteger(expectedGeneration) && expectedGeneration===(current?.generation??0),'STALE_CORE_SELECTION');
          verifyInstalled(release);
          if(current?.artifact===id)return current.generation;
          const generation=expectedGeneration+1;
          db.query('INSERT INTO active VALUES (?,?,?,?) ON CONFLICT(platform,arch) DO UPDATE SET artifact=excluded.artifact,generation=excluded.generation')
            .run(release.platform,release.arch,id,generation);
          return generation;
        });
      },
      resolveActive() {
        return db.transaction(()=>{
          const row=one('SELECT a.* FROM artifacts a JOIN active s ON s.artifact=a.id WHERE s.platform=? AND s.arch=?',process.platform,process.arch);
          check(row,'NO_ACTIVE_CORE');
          const release=releaseOf(row);
          check(release.platform===process.platform && release.arch===process.arch,'INVALID_CORE_REGISTRY');
          return {id:row.id,executable:verifyInstalled(release),release};
        })();
      },
    };
  };
}
export const openCoreRegistry=coreRegistry();
