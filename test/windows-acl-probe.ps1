# Exercise the product ACL script only on a newly created, empty test directory.
$ErrorActionPreference = 'Stop'
$source = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../plugin/src/filesystem.mjs') -Raw
$script = [regex]::Match($source, '(?s)const aclScript = `(.*?)`;').Groups[1].Value
if (-not $script) { throw 'ACL script not found' }
$tokens = $null
$parseErrors = $null
[void][Management.Automation.Language.Parser]::ParseInput($script, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | ForEach-Object { $_.Message } | Out-String) }
$root = Join-Path $env:RUNNER_TEMP ('acl-probe-' + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $root | Out-Null
try {
  $env:MPS_PRIVATE_PATH = $root
  $env:MPS_PROTECT_DIRECTORY = '1'
  $diagnostic = $script.Replace('exit 0', 'return').Replace('} catch { exit 1 }', '} catch { throw }')
  & ([scriptblock]::Create($diagnostic))
  Write-Output 'Product ACL script passed on empty fixture'
} finally {
  Remove-Item -LiteralPath $root -Recurse -Force
}
