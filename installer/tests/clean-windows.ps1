# The database and the server program on a Windows that has nothing installed (28/12/2026): the
# agency's new computer may not have Microsoft's Visual C++ library. The build machine has it, so this
# test runs inside a bare Windows container (Server Core, already on GitHub's machines).
param([Parameter(Mandatory = $true)][string]$Stage)
$ErrorActionPreference = "Stop"
$image = "mcr.microsoft.com/windows/servercore:ltsc2022"
$stagePath = (Resolve-Path $Stage).Path
$out = & docker run --rm --isolation process -v "${stagePath}:C:\stage:ro" -v "$($PSScriptRoot):C:\tests:ro" $image `
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\tests\clean-windows-inside.ps1 2>&1 | ForEach-Object { "$_" }
$code = $LASTEXITCODE
$out | Write-Host
if ($code -ne 0) {
  $text = (($out | Select-Object -Last 40) -join "`n") -replace "%", "%25" -replace "`r", "" -replace "`n", "%0A"
  Write-Host "::error title=clean Windows::$text"
  exit 1
}
