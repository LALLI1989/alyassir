# Collects everything the installer ships into installer/stage, then compiles setup.exe.
# The version is the program's own (packages/shared/src/version.ts, checked by a test).
param([string]$Version = "")
$ErrorActionPreference = "Stop"
trap { Write-Host "::error title=stage::$($_.Exception.Message) (line $($_.InvocationInfo.ScriptLineNumber))"; exit 1 }
$root = Split-Path -Parent $PSScriptRoot
$repo = Split-Path -Parent $root
$vendor = Join-Path $root "vendor"
$stage = Join-Path $root "stage"
if (-not $Version) { $Version = (Get-Content (Join-Path $repo "apps\server\package.json") -Raw | ConvertFrom-Json).version }
if ($Version -notmatch "^\d+\.\d+\.\d+$") { throw "Not a version: '$Version'" }
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force -Path "$stage\desktop", "$stage\service" | Out-Null

# Desktop app
Copy-Item "$repo\apps\desktop\src-tauri\target\release\alyassir-desktop.exe" "$stage\desktop\Alyassir.exe"

# Server: production dependencies only, plus the Node runtime
Push-Location $repo
# Flat node_modules (no links), so Inno Setup copies a plain folder tree.
# From pnpm-lock.yaml: exactly the versions the tests ran with. (The old "--legacy" way took the newest
# versions of the moment; on 29/12/2026 one published a minute before could not be downloaded.)
pnpm --filter "@alyassir/server" --config.node-linker=hoisted --config.inject-workspace-packages=true deploy --prod "$stage\server"
if ($LASTEXITCODE -ne 0) { throw "pnpm deploy failed" }
Pop-Location
Copy-Item "$vendor\node.exe" "$stage\server\node.exe"
# Phase 8A: the server-only tool behind the "reset the manager's password" shortcut.
New-Item -ItemType Directory -Force -Path "$stage\server\tools" | Out-Null
Copy-Item (Join-Path $root "tools\reset-manager.ps1") "$stage\server\tools\reset-manager.ps1"
if (-not (Test-Path "$stage\server\dist\main.js")) { throw "Server build missing from stage" }
# Smoke test: the setup helper and all its modules load with the bundled Node.js.
$smoke = & "$stage\server\node.exe" "$stage\server\dist\setup\cli.js" check-port --port 4999 2>&1
if ($LASTEXITCODE -ne 0) { throw "Setup helper does not start from the stage folder: $smoke" }

# PostgreSQL and WinSW
Copy-Item -Recurse "$vendor\pgsql" "$stage\pgsql"
Copy-Item "$vendor\WinSW-x64.exe" "$stage\service\WinSW-x64.exe"
# Nothing may be missing on a computer that has only Windows.
$deps = & node (Join-Path $PSScriptRoot "check-native-deps.mjs") $stage 2>&1
$deps | Write-Host
if ($LASTEXITCODE -ne 0) { throw "Missing libraries: $(($deps | Select-Object -First 20) -join ' | ')" }

$iscc = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) { throw "Inno Setup 6 (ISCC.exe) not found" }
$isccOut = & $iscc "/DAppVersion=$Version" "/DStageDir=$stage" (Join-Path $root "alyassir.iss") 2>&1
$isccOut | Write-Host
if ($LASTEXITCODE -ne 0) { throw "Inno Setup compile failed: $(($isccOut | Select-Object -Last 8) -join ' | ')" }
Get-ChildItem (Join-Path $root "output")
