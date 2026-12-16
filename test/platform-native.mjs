// CI-only explicit artifact acquisition and offline -t checks. Product imports
// never call this script. No proxy traffic, installation or host discovery.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coreRelease, inspectCoreExecutable } from '../plugin/src/core-check.mjs';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
const release=coreRelease();
if ((process.env.EXPECTED_PLATFORM && process.env.EXPECTED_PLATFORM!==process.platform) ||
    (process.env.EXPECTED_ARCH && process.env.EXPECTED_ARCH!==process.arch)) throw new Error('RUNNER_ARCH_MISMATCH');
const root=temporaryPrivateDirectory(tmpdir(),'platform-native-');
try {
 let url=new URL(release.archive.url),bytes;
 const signal=AbortSignal.timeout(90000);
 for(let hop=0;hop<6;hop++) {
  if(url.protocol!=='https:' || !['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(url.hostname))throw new Error('ARTIFACT_DESTINATION_BLOCKED');
  const response=await fetch(url,{redirect:'manual',signal});
  if([301,302,303,307,308].includes(response.status)){
   const location=response.headers.get('location');await response.body?.cancel();
   if(!location)throw new Error('MISSING_LOCATION');url=new URL(location,url);continue;
  }
  if(response.status!==200)throw new Error('ARTIFACT_DOWNLOAD_FAILED');
  const chunks=[];let size=0;
  for await(const chunk of response.body){size+=chunk.length;if(size>release.archive.size)throw new Error('ARTIFACT_TOO_LARGE');chunks.push(chunk);}
  bytes=Buffer.concat(chunks,size);break;
 }
 if(!bytes || bytes.length!==release.archive.size || createHash('sha256').update(bytes).digest('hex')!==release.archive.sha256)throw new Error('ARTIFACT_HASH_MISMATCH');
 const archive=join(root,release.archive.name),binary=join(root,release.platform==='win32'?'mihomo.exe':'mihomo');
 writeFileSync(archive,bytes,{flag:'wx',mode:0o600});
 execFileSync('python',[fileURLToPath(new URL('./extract-core.py',import.meta.url)),archive,binary],{stdio:'inherit',timeout:15000});
 inspectCoreExecutable(binary,release);
 process.stdout.write(`native ${release.platform}/${release.arch} archive and executable verified\n`);
 execFileSync(process.execPath,[fileURLToPath(new URL('./core-offline.mjs',import.meta.url)),binary],{stdio:'inherit',timeout:90000});
} finally {rmSync(root,{recursive:true,force:true});}
