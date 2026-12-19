# Print the native stacks of every node.exe crash dump with cdb and the
# Node.js release PDBs (node_pdb.zip from nodejs.org).
param([Parameter(Mandatory)] [string] $NodeVersion)
$ErrorActionPreference = 'Stop'

$dumps = @(Get-ChildItem -Path $env:DUMP_DIR -Filter *.dmp -ErrorAction SilentlyContinue)
if ($dumps.Count -eq 0) {
  Write-Output 'No crash dumps.'
  exit 0
}
$dumps | Format-Table Name, Length -AutoSize

function Find-Cdb {
  $candidates = @(
    "${env:ProgramFiles(x86)}\Windows Kits\10\Debuggers\x64\cdb.exe",
    "$env:ProgramFiles\Windows Kits\10\Debuggers\x64\cdb.exe"
  )
  foreach ($path in $candidates) {
    if (Test-Path $path) { return $path }
  }
  return $null
}

$cdb = Find-Cdb
if (-not $cdb) {
  Write-Output 'cdb.exe not found; installing the Windows SDK debugging tools.'
  $setup = Join-Path $env:RUNNER_TEMP 'winsdksetup.exe'
  Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/?linkid=2272610' -OutFile $setup
  Start-Process -FilePath $setup -ArgumentList '/features', 'OptionId.WindowsDesktopDebuggers', '/quiet', '/norestart' -Wait
  $cdb = Find-Cdb
  if (-not $cdb) { throw 'cdb.exe is still missing' }
}
Write-Output "cdb: $cdb"

$pdbDir = Join-Path $env:RUNNER_TEMP 'node-pdb'
if (-not (Test-Path $pdbDir)) {
  $zip = Join-Path $env:RUNNER_TEMP 'node_pdb.zip'
  Invoke-WebRequest -Uri "https://nodejs.org/dist/v$NodeVersion/win-x64/node_pdb.zip" -OutFile $zip
  Expand-Archive -Path $zip -DestinationPath $pdbDir
}
$symcache = Join-Path $env:RUNNER_TEMP 'symcache'
$sympath = "$pdbDir;srv*$symcache*https://msdl.microsoft.com/download/symbols"

$commands = @(
  '.lines -e',
  '.echo ===== exception =====',
  '.exr -1',
  '.ecxr',
  '.echo ===== faulting thread =====',
  'kn 60',
  '.echo ===== frame args (uv_async_send) =====',
  '.frame /r 0',
  '.echo ===== all threads =====',
  '~*kn 60',
  '.echo ===== analyze =====',
  '!analyze -v',
  'q'
) -join '; '

foreach ($dump in $dumps) {
  New-Item -ItemType Directory -Force -Path results | Out-Null
  $out = Join-Path results "$($dump.BaseName).txt"
  Write-Output "===== $($dump.Name) ====="
  & $cdb -z $dump.FullName -y $sympath -c $commands 2>&1 | Tee-Object -FilePath $out
}
