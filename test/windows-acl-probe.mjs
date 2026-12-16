// Run the exact encoded-command path on an empty Bun-created fixture. Underlying
// diagnostics are shown only here, before any profile or key material exists.
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const source=readFileSync(new URL('../plugin/src/filesystem.mjs',import.meta.url),'utf8');
const script=source.match(/const aclScript = `([\s\S]*?)`;/)[1].replace('} catch { exit 1 }',
  '} catch { [Console]::Error.WriteLine($_.Exception.ToString()); exit 1 }');
const root=mkdtempSync(join(tmpdir(),'acl-bun-probe-'));
try {
 for(const protect of ['1','0'])execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
  {env:{...process.env,MPS_PRIVATE_PATH:root,MPS_PROTECT_DIRECTORY:protect},stdio:'inherit',windowsHide:true,timeout:15000});
 process.stdout.write('Bun encoded ACL protect and check passed\n');
}finally{rmSync(root,{recursive:true,force:true});}
