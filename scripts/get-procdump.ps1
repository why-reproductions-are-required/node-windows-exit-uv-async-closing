# Download Sysinternals ProcDump and export its path as PROCDUMP.
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:RUNNER_TEMP 'procdump'
$zip = Join-Path $env:RUNNER_TEMP 'procdump.zip'
Invoke-WebRequest -Uri 'https://download.sysinternals.com/files/Procdump.zip' -OutFile $zip
Expand-Archive -Path $zip -DestinationPath $dir -Force
$exe = Join-Path $dir 'procdump64.exe'
& $exe -accepteula -? 2>&1 | Select-Object -First 3
"PROCDUMP=$exe" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8
