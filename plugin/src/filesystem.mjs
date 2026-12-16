import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const platforms = new Set(['darwin','linux','win32']);
// The script is fixed. Paths are data in a child environment, never PowerShell
// expressions. chmod bits on Windows do not establish a private DACL.
const aclScript = `
$ErrorActionPreference='Stop'
try {
  $attributes=[IO.File]::GetAttributes($env:MPS_PRIVATE_PATH)
  $directory=[IO.Directory]::Exists($env:MPS_PRIVATE_PATH)
  if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'reparse' }
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
  if ($env:MPS_PROTECT_DIRECTORY -eq '1') {
    if (-not $directory) { throw 'directory' }
    $security=[Security.AccessControl.DirectorySecurity]::new()
    $security.SetOwner($sid)
    $security.SetAccessRuleProtection($true,$false)
    $rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.InheritanceFlags]3,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
    $security.AddAccessRule($rule)
    [IO.Directory]::SetAccessControl($env:MPS_PRIVATE_PATH,$security)
  }
  $acl=if ($directory) { [IO.Directory]::GetAccessControl($env:MPS_PRIVATE_PATH) } else { [IO.File]::GetAccessControl($env:MPS_PRIVATE_PATH) }
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @($sid.Value,'S-1-5-18','S-1-5-32-544')) { throw 'owner' }
  $ownerRule=$false
  foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq 'Allow') {
      if ($rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18','S-1-5-32-544')) { throw 'public' }
      if ($rule.IdentityReference.Value -eq $sid.Value -and
          ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl) {
        if (-not $directory -or ($rule.InheritanceFlags -band 3) -eq 3) { $ownerRule=$true }
      }
    }
  }
  if (-not $ownerRule) { throw 'access' }
  exit 0
} catch { exit 1 }
`;
function windowsACL(path, protect = false) {
  try {
    execFileSync(join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(aclScript,'utf16le').toString('base64')],
      { env:{...process.env,MPS_PRIVATE_PATH:path,MPS_PROTECT_DIRECTORY:protect?'1':'0'},
        windowsHide:true,stdio:'ignore',timeout:10000 });
  } catch { throw new Error('UNSAFE_WINDOWS_ACL'); }
}

// Explicit creation only. Existing user directories are never repermissioned.
export function createPrivateDirectory(path, recursive = false) {
  const existed=existsSync(path);
  mkdirSync(path,{mode:0o700,recursive});
  if (process.platform==='win32' && !existed) windowsACL(path,true);
}
export function temporaryPrivateDirectory(base, prefix = 'magpie-') {
  if (typeof prefix !== 'string' || !/^[a-z0-9-]{1,40}$/.test(prefix)) throw new Error('INVALID_DIRECTORY_PREFIX');
  const root=mkdtempSync(join(base,prefix));
  if (process.platform==='win32') windowsACL(root,true);
  return realpathSync(root);
}
export function assertPrivateDirectory(root, create = false) {
  if (!platforms.has(process.platform) || typeof root!=='string' || !isAbsolute(root)) throw new Error('UNSUPPORTED_PROFILE');
  if (create) createPrivateDirectory(root,true);
  const st=lstatSync(root);
  if (!st.isDirectory() || st.isSymbolicLink() || realpathSync(root)!==root) throw new Error('UNSAFE_DIRECTORY');
  if (process.platform==='win32') windowsACL(root);
  else if (st.uid!==process.getuid() || (st.mode & 0o777)!==0o700) throw new Error('UNSAFE_DIRECTORY');
}
export function assertPrivateFile(path, st, executable = false) {
  if (!st.isFile() || st.nlink!==1 || lstatSync(path).isSymbolicLink()) throw new Error('UNSAFE_PROFILE_FILE');
  if (process.platform==='win32') windowsACL(path);
  else if (st.uid!==process.getuid() || (executable ? (st.mode & 0o022) || !(st.mode & 0o100) : (st.mode & 0o777)!==0o600))
    throw new Error('UNSAFE_PROFILE_FILE');
}
