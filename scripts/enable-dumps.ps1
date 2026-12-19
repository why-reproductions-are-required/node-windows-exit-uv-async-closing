# Make Windows Error Reporting write a full dump of every node.exe crash to
# $env:RUNNER_TEMP\dumps (LocalDumps). __fastfail (0xC0000409) skips in-process
# handlers and goes to WER, so this catches the libuv assertion abort.
$ErrorActionPreference = 'Stop'
$dumpDir = Join-Path $env:RUNNER_TEMP 'dumps'
New-Item -ItemType Directory -Force -Path $dumpDir | Out-Null

$wer = 'HKLM:\SOFTWARE\Microsoft\Windows\Windows Error Reporting'
New-ItemProperty -Path $wer -Name Disabled -PropertyType DWord -Value 0 -Force | Out-Null
New-ItemProperty -Path $wer -Name DontShowUI -PropertyType DWord -Value 1 -Force | Out-Null
Get-ItemProperty $wer | Format-List

# A group policy value overrides the setting above.
$policy = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Windows Error Reporting'
if (Test-Path $policy) {
  Get-ItemProperty $policy | Format-List
  New-ItemProperty -Path $policy -Name Disabled -PropertyType DWord -Value 0 -Force | Out-Null
}

$key = Join-Path $wer 'LocalDumps\node.exe'
New-Item -Path $key -Force | Out-Null
New-ItemProperty -Path $key -Name DumpFolder -PropertyType ExpandString -Value $dumpDir -Force | Out-Null
New-ItemProperty -Path $key -Name DumpType -PropertyType DWord -Value 2 -Force | Out-Null
New-ItemProperty -Path $key -Name DumpCount -PropertyType DWord -Value 3 -Force | Out-Null

Set-Service -Name WerSvc -StartupType Manual
Start-Service -Name WerSvc -ErrorAction SilentlyContinue
Get-Service WerSvc | Format-Table -AutoSize
Get-ItemProperty $key

"DUMP_DIR=$dumpDir" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8
