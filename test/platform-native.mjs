// CI-only explicit artifact acquisition and offline -t checks. Product imports
// never call this script. Imports use a temporary registry with no proxy traffic
// or host discovery.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coreRelease } from '../plugin/src/core-check.mjs';
import { downloadCoreArchive } from '../plugin/src/core-download.mjs';
import { openCoreRegistry } from '../plugin/src/core-install.mjs';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
const release=coreRelease();
if ((process.env.EXPECTED_PLATFORM && process.env.EXPECTED_PLATFORM!==process.platform) ||
    (process.env.EXPECTED_ARCH && process.env.EXPECTED_ARCH!==process.arch)) throw new Error('RUNNER_ARCH_MISMATCH');
const root=temporaryPrivateDirectory(tmpdir(),'platform-native-');
let registry;
try {
 const bytes=await downloadCoreArchive(release);
 if(!bytes || bytes.length!==release.archive.size || createHash('sha256').update(bytes).digest('hex')!==release.archive.sha256)throw new Error('ARTIFACT_HASH_MISMATCH');
 process.stdout.write(`native product downloader ${release.platform}/${release.arch} official archive verified\n`);
 const archive=join(root,release.archive.name);
 writeFileSync(archive,bytes,{flag:'wx',mode:0o600});
 registry=openCoreRegistry(root);
 const imported=registry.importArchive(archive,release);
 if(registry.active().generation!==0)throw new Error('IMPORT_ACTIVATED_CORE');
 registry.activate(imported.id,0);
 const {executable:binary}=registry.resolveActive();
 process.stdout.write(`native ${release.platform}/${release.arch} archive and executable verified\n`);
 execFileSync(process.execPath,[fileURLToPath(new URL('./core-offline.mjs',import.meta.url)),binary],{stdio:'inherit',timeout:90000});
 execFileSync(process.execPath,[fileURLToPath(new URL('./core-runtime-native.mjs',import.meta.url)),root],{stdio:'inherit',timeout:90000});
 execFileSync(process.execPath,[fileURLToPath(new URL('./core-forwarding-native.mjs',import.meta.url)),root],{stdio:'inherit',timeout:180000});
} finally {registry?.close();rmSync(root,{recursive:true,force:true});}
