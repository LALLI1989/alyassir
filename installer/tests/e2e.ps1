# End-to-end test of the real installer on a clean GitHub Windows machine.
# Each scenario prints PASS/FAIL in plain words; any FAIL stops the run.
param(
  [Parameter(Mandatory = $true)][string]$Setup,
  # The last published installer, to test updates from the program the agency has today.
  [string]$PreviousSetup = "",
  # The scenarios run on three machines at the same time (28/12/2026): "install" = 1, 2 and 4 to 13,
  # "failures" = 3 (an update that fails at every step), "cut" = 3b and 14 (power cut, wrong clock).
  [ValidateSet("all", "install", "failures", "cut")][string]$Group = "all"
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$App = "$env:ProgramFiles\Alyassir"
$Data = "$env:ProgramData\Alyassir"
$Port = 4100
$Rule = "Alyassir Server (TCP $Port)"
$Logs = Join-Path $env:RUNNER_TEMP "alyassir-logs"
$BackupDir = "C:\AlyassirDrive"
$ManagerPass = "Gerant-2026"
New-Item -ItemType Directory -Force -Path $Logs, $BackupDir | Out-Null
# A folder that only administrators can open, like one inside somebody's profile: the server, which has few
# rights since 01/01/2027, must be let in by setup.
& icacls.exe $BackupDir /inheritance:r /grant "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" /Q | Out-Null
# The version under test: the one of the program itself.
$Version = (Get-Content "$PSScriptRoot\..\..\apps\server\package.json" -Raw | ConvertFrom-Json).version
$Bootstrap = @("/TESTAGENCY=1", "/MANAGER=gerant", "/MANAGERPASS=$ManagerPass", "/BACKUPDIR=$BackupDir")
$script:Run = 0
$script:Passed = @()

# GitHub annotations are the only output readable without the raw log: put the essentials there.
function Annotate($level, $title, $text) {
  $enc = $text -replace "%", "%25" -replace "`r", "" -replace "`n", "%0A"
  Write-Host "::$level title=$title::$enc"
}
function Tail($path, $n = 25) { if (Test-Path $path) { (Get-Content $path -Tail $n) -join "`n" } else { "(no $path)" } }

function Check($ok, $what) {
  if ($ok) { Write-Host "  PASS  $what"; $script:Passed += $what }
  else { Write-Host "  FAIL  $what"; throw "FAILED: $what" }
}

function Want([string]$name) { return ($Group -eq "all" -or $Group -eq $name) }

# Starts setup without waiting for its end.
function Start-Setup([string[]]$extra, [string]$exe = $Setup) {
  $script:Run++
  $log = Join-Path $Logs "setup-$($script:Run).log"
  $argList = @("/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/LANG=ar", "/LOG=$log") + @($extra)
  Write-Host "> setup $(($argList | Where-Object { $_ -notlike '*PASS*' }) -join ' ')"
  # Direct Unicode process start (Start-Process went through a path that turned Arabic into "?").
  $psi = [System.Diagnostics.ProcessStartInfo]::new($exe)
  $psi.UseShellExecute = $false
  foreach ($a in $argList) { $psi.ArgumentList.Add($a) }
  return [System.Diagnostics.Process]::Start($psi)
}

function Install([string[]]$extra, [string]$exe = $Setup) {
  $p = Start-Setup $extra $exe
  $p.WaitForExit()
  Write-Host "  exit code $($p.ExitCode)"
  return $p.ExitCode
}

function Uninstall {
  Start-Process "$App\unins000.exe" -ArgumentList "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART" -Wait | Out-Null
  Wait-FilesRemoved
}

function Wait-Until([scriptblock]$cond, [int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    if (& $cond) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}

function Wait-FilesRemoved { Wait-Until { -not (Test-Path "$App\unins000.exe") } 180 | Out-Null }

function ResultIni { Get-Content "$Data\setup-result.json.ini" -ErrorAction SilentlyContinue }
function IniValue($key) { ((ResultIni) | Where-Object { $_ -like "$key=*" } | Select-Object -First 1) -replace "^$key=", "" }

# The server's health answer when reached by this name or number (the same server and certificate on every address).
function HealthAt([string]$server) {
  try {
    $json = & curl.exe -sk --max-time 10 "https://$($server):$Port/api/health"
    return ($json | ConvertFrom-Json)
  } catch { return $null }
}

function Health {
  try {
    $json = & curl.exe -sk --max-time 5 "https://127.0.0.1:$Port/api/health"
    return ($json | ConvertFrom-Json)
  } catch { return $null }
}

# Calls the API like the desktop app (version and device headers). Returns { status, body }.
function Api([string]$method, [string]$path, $body = $null, [string]$token = "", [int]$seconds = 20) {
  $out = Join-Path $env:RUNNER_TEMP "api-out.json"
  $curlArgs = @("-sk", "--max-time", "$seconds", "-o", $out, "-w", "%{http_code}", "-X", $method,
    "-H", "content-type: application/json", "-H", "x-alyassir-client-version: $Version", "-H", "x-alyassir-device: CI-WINDOWS", "-H", "x-alyassir-user-active: 1")
  if ($token) { $curlArgs += @("-H", "authorization: Bearer $token") }
  if ($null -ne $body) {
    $in = Join-Path $env:RUNNER_TEMP "api-in.json"
    [System.IO.File]::WriteAllText($in, ($body | ConvertTo-Json -Compress -Depth 5), [System.Text.UTF8Encoding]::new($false))
    $curlArgs += @("--data-binary", "@$in")
  }
  $status = & curl.exe @curlArgs "https://127.0.0.1:$Port$path"
  $text = if (Test-Path $out) { [System.IO.File]::ReadAllText($out) } else { "" }
  Remove-Item $out -ErrorAction SilentlyContinue
  $parsed = $null
  if ($text) { try { $parsed = $text | ConvertFrom-Json } catch { $parsed = $text } }
  return [pscustomobject]@{ status = [int]$status; body = $parsed }
}

function Login([string]$user, [string]$pass) {
  return Api "POST" "/api/auth/login" @{ username = $user; password = $pass }
}

function Assert-NothingLeft($label) {
  Check ($null -eq (Get-Service AlyassirServer -ErrorAction SilentlyContinue)) "$label - API service removed"
  Check ($null -eq (Get-Service AlyassirPostgres -ErrorAction SilentlyContinue)) "$label - database service removed"
  Check ($null -eq (Get-NetFirewallRule -DisplayName $Rule -ErrorAction SilentlyContinue)) "$label - firewall rule removed"
  Check (-not (Test-Path "$Data\pgdata")) "$label - no half-created database left"
  Check (-not (Test-Path "$App\server")) "$label - installed program files removed"
}

function Assert-Private($path) {
  $bad = @("S-1-5-32-545", "S-1-1-0", "S-1-5-11")  # Users, Everyone, Authenticated Users
  $sids = (Get-Acl $path).Access | ForEach-Object { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value }
  Check (-not ($sids | Where-Object { $bad -contains $_ })) "ordinary Windows users cannot open $path"
}

function Psql([string]$user, [string]$password, [string]$sql) {
  $env:PGPASSWORD = $password
  try { return (& "$App\pgsql\bin\psql.exe" -h 127.0.0.1 -p 5433 -U $user -d alyassir -tAc $sql 2>&1) }
  finally { Remove-Item Env:\PGPASSWORD }
}

function Wipe-Everything {
  if (Test-Path "$App\unins000.exe") { Uninstall }
  if (Test-Path $Data) { Remove-Item -Recurse -Force $Data }
}

function ServerAccount { return (Get-CimInstance Win32_Service -Filter "Name='AlyassirServer'").StartName }

# The server works with its own Windows account (owner decision 01/01/2027), not as the whole computer.
function Check-Rights([string]$label, [string]$token) {
  Check ((ServerAccount) -eq "NT SERVICE\AlyassirServer") "$label - the service has its own account ($(ServerAccount))"
  $node = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -like "$App\server\*" })
  $owner = if ($node.Count) { ($node[0] | Invoke-CimMethod -MethodName GetOwner).User } else { "no program" }
  Check ($node.Count -eq 1 -and $owner -eq "AlyassirServer") "$label - the server program really runs with it ($owner)"
  # The server itself tries to write there when the manager chooses a folder.
  foreach ($closed in @("$App\server", "$env:SystemRoot\System32", "$Data\pgdata")) {
    $try = Api "PUT" "/api/backups/folder" @{ path = $closed } $token
    Check ($try.status -ge 400 -and $try.body.code -eq "BACKUP_DIR_UNUSABLE") "$label - it cannot write in $closed"
  }
  $dir = Api "PUT" "/api/backups/folder" @{ path = $BackupDir } $token
  Check ($dir.status -eq 200 -and -not $dir.body.dirProblem) "$label - it can write in the folder of the backups"
}

# Windows calls a new network "public": the other computers of the same network must still come in.
function Check-Firewall([string]$label) {
  $rules = @(Get-NetFirewallRule -DisplayName $Rule)
  Check ($rules.Count -eq 2) "$label - two firewall rules, once each ($($rules.Count))"
  foreach ($r in $rules) {
    $ports = $r | Get-NetFirewallPortFilter
    Check ("$($r.Enabled)" -eq "True" -and "$($r.Direction)" -eq "Inbound" -and "$($r.Action)" -eq "Allow") "$label - firewall ($($r.Profile)): incoming connections are allowed"
    Check ($ports.LocalPort -eq "$Port" -and $ports.Protocol -eq "TCP") "$label - firewall ($($r.Profile)): TCP port $Port only"
  }
  Check (@($rules | Where-Object { "$($_.Profile)" -eq "Private" }).Count -eq 1) "$label - firewall: open on a private network"
  $other = @($rules | Where-Object { "$($_.Profile)" -match "Public" -and "$($_.Profile)" -match "Domain" })
  Check ($other.Count -eq 1 -and "$(($other[0] | Get-NetFirewallAddressFilter).RemoteAddress)" -eq "LocalSubnet") "$label - firewall: on any other network, only for the computers of the same local network"
}

# ---- Updates from the last published installer (owner decision 28/12/2026) ----

# Installs the program the agency has today, with an employee, a message, a policy and a claim.
function Install-Previous {
  if (-not $PreviousSetup) { throw "The previous installer is missing" }
  $code = Install (@("/MODE=server", "/PORT=$Port") + $Bootstrap) $PreviousSetup
  Check ($code -eq 0) "the published version is installed"
  $token = (Login "gerant" $ManagerPass).body.accessToken
  $answer = Api "POST" "/api/historical/answer" @{ hasOldPolicies = $false } $token
  Check ($answer.status -eq 200 -and $answer.body.mode -eq "locked") "live work starts on the published version"
  $emp = Api "POST" "/api/users" @{ username = "nadia"; displayName = "Nadia"; password = "nadia-pass" } $token
  Check ($emp.status -eq 201) "an employee is created before the update"
  $msg = Api "POST" "/api/messages/threads" @{ subject = "قبل التحديث"; body = "رسالة محفوظة"; to = @($emp.body.id) } $token
  Check ($msg.status -eq 201) "a message is sent before the update"
  $recv = Api "POST" "/api/drawer/receive" @{ shownCents = 0; countedCents = 0; reason = "" } $token
  Check ($recv.status -eq 200) "the manager receives the drawer"
  $cat = Api "GET" "/api/insurance/catalog" $null $token
  $rma = @($cat.body.insurers | Where-Object { $_.name -eq "RMA" })[0].id
  $cat = Api "POST" "/api/insurance/types" @{ insurerId = $rma; name = "Assurance automobile"; requiresVehicle = $true; supportsFleet = $false } $token
  $typeId = @($cat.body.types | Where-Object { $_.name -eq "Assurance automobile" })[0].id
  $months12 = @($cat.body.durations | Where-Object { $_.months -eq 12 })[0].id
  $client = Api "POST" "/api/clients" @{ kind = "individual"; fullName = "Said EL IDRISSI"; idType = "cin"; idNumber = "AB123456"; phone = "0661234567" } $token
  $vehicle = Api "POST" "/api/vehicles" @{ clientId = $client.body.id; plateType = "ww"; plate = "WW123456"; fiscalPower = 6; fuel = "diesel"; brand = "Dacia Logan" } $token
  $policy = Api "POST" "/api/policies" @{ idempotencyKey = [guid]::NewGuid().ToString(); clientId = $client.body.id; insuranceTypeId = $typeId; policyNumber = "POL-UPD-001"; coverageDurationId = $months12; totalAmountCents = 250000; vehicles = @(@{ vehicleId = $vehicle.body.id; certificateNumber = "ATT-UPD-001" }); finance = @{ payments = @(@{ method = "cash"; amountCents = 100000 }) } } $token
  Check ($policy.status -eq 201 -or $policy.status -eq 200) "a policy of 2 500 MAD (1 000 paid in cash) is saved before the update"
  $claim = Api "POST" "/api/claims" @{ policyId = $policy.body.id; accidentDate = (Get-Date).ToString("yyyy-MM-dd"); place = "Casablanca"; description = "Choc"; requestedCents = 500000 } $token
  Check ($claim.status -eq 201) "a claim is declared before the update"
  $script:Secrets = Get-Content "$Data\secrets\secrets.json" | ConvertFrom-Json
  $script:PolicyId = $policy.body.id
  $script:OldSteps = Migrations
  $script:OldMain = (Get-FileHash "$App\server\dist\main.js").Hash
  $script:OldAccount = ServerAccount
  $script:NewSteps = "$((Get-ChildItem "$PSScriptRoot\..\..\packages\db\migrations\*.sql").Count)"
  Write-Host "  database steps: $($script:OldSteps) published, $($script:NewSteps) in this version"
}

function Migrations { return "$(Psql "alyassir" $script:Secrets.dbPassword "SELECT count(*) FROM schema_migrations")".Trim() }

# Right after setup ends, with nothing installed or started by hand: is the agency at work with all its data?
function Check-Working([string]$label) {
  $h = Health
  Check ($h -and $h.status -eq "ok" -and $h.database -eq "ok") "$label - the server answers at once"
  $m = Login "gerant" $ManagerPass
  Check ($m.status -eq 200 -and $m.body.me.role -eq "manager") "$label - the manager signs in"
  Check ((Login "nadia" "nadia-pass").status -eq 200) "$label - the employee signs in"
  $finance = Api "GET" "/api/policies/$($script:PolicyId)/finance" $null $m.body.accessToken
  Check ($finance.status -eq 200 -and $finance.body.totals.remainingCents -eq 150000) "$label - the policy still shows 1 500 MAD left"
  $left = @(Get-ChildItem $App | Where-Object { $_.Name -like "*.prev" -or $_.Name -like "*.failed" -or $_.Name -like "update-*" } | ForEach-Object { $_.Name })
  Check ($left.Count -eq 0) "$label - nothing is left over in the program folder ($($left -join ', '))"
  return $m.body.accessToken
}
function Check-OldVersion([string]$label) {
  $null = Check-Working $label
  Check ((Get-FileHash "$App\server\dist\main.js").Hash -eq $script:OldMain) "$label - the program from before the update is back"
  Check ((ServerAccount) -eq $script:OldAccount) "$label - the service has its account from before ($($script:OldAccount))"
  Check ((Migrations) -eq $script:OldSteps) "$label - the database is as before the update ($($script:OldSteps) steps)"
}
function Check-NewVersion([string]$label) {
  $token = Check-Working $label
  Check ((Get-FileHash "$App\server\dist\main.js").Hash -ne $script:OldMain) "$label - the new program is in place"
  Check ((Migrations) -eq $script:NewSteps) "$label - every database step is applied ($($script:NewSteps))"
  Check ((Health).version -eq $Version) "$label - the server says version $Version"
  Check-Rights $label $token
  Check-Firewall $label
  return $token
}

# Like pulling the plug: setup, its helper, the server and the database end at once, nothing is undone.
function Cut-Power($process) {
  & taskkill.exe /F /T /PID $process.Id 2>&1 | Out-Null
  Get-Process | Where-Object { $_.Name -like "Alyassir*" -or $_.Name -eq "pg_ctl" -or $_.Name -eq "postgres" -or ($_.Name -eq "node" -and $_.Path -like "$App\*") } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 3
  Check ($null -eq (Health)) "everything is stopped, like after a power cut"
}

try {
  if (Want "install") {
  Write-Host "`n=== 1. Port already used by another program ==="
  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Any, $Port)
  $listener.Start()
  try { $code = Install (@("/MODE=server", "/PORT=$Port") + $Bootstrap) } finally { $listener.Stop() }
  Check ($code -eq 10) "setup reports failure"
  Check ((IniValue "code") -eq "E_API_PORT_IN_USE") "error code says the port is in use"
  Wait-FilesRemoved
  Assert-NothingLeft "port in use"

  Write-Host "`n=== 2. Failure at the very last step: everything must be rolled back ==="
  $code = Install (@("/MODE=server", "/PORT=$Port", "/SIMULATEFAIL=health") + $Bootstrap)
  Check ($code -eq 10) "setup reports failure"
  Check ((IniValue "code") -eq "E_SIMULATED") "failure happened at the final health step"
  Wait-FilesRemoved
  Assert-NothingLeft "rollback"
  Check (Wait-Until { -not (Get-NetTCPConnection -State Listen -LocalPort 5433 -ErrorAction SilentlyContinue) } 30) "database port 5433 is free again"
  Check (-not (Test-Path "$env:TEMP\is-*\bootstrap.txt")) "the manager's password file does not remain"
  Wipe-Everything

  }

  if (Want "failures") {
    Write-Host "`n=== 3. An update that fails, at every step, from the published version ==="
    Install-Previous
    foreach ($step in @("preflight", "pg-start", "recover", "backup", "roles", "migrations", "bootstrap", "service-config", "api-start", "firewall", "state")) {
      $started = Get-Date
      $code = Install @("/SIMULATEFAIL=$step")
      Check ($code -eq 10 -and (IniValue "code") -eq "E_SIMULATED") "failure at '$step' - setup reports it and says the old program works (exit code $code)"
      Check-OldVersion "failure at '$step'"
      Write-Host "  ($([int]((Get-Date) - $started).TotalSeconds) seconds)"
    }
    # A file of the program held by another one: setup stops while it copies.
    $hold = "`$f = [System.IO.File]::Open('$App\desktop\Alyassir.exe', 'Open', 'Read', 'Read'); Start-Sleep -Seconds 900"
    $holder = Start-Process pwsh -ArgumentList "-NoProfile", "-EncodedCommand", ([Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($hold))) -PassThru
    Start-Sleep -Seconds 5
    try { $code = Install @("/NOCLOSEAPPLICATIONS") } finally { $holder | Stop-Process -Force }
    Check ($code -ne 0) "a file that cannot be replaced stops setup (exit code $code)"
    Check-OldVersion "file held by another program"

    Write-Host "`n=== 3a. The update succeeds ==="
    $code = Install @()
    Check ($code -eq 0) "the update succeeds"
    Check ((Get-ChildItem "$Data\backups\pre-update-*.dump").Count -ge 1) "automatic backup taken before updating the database"
    $newToken = Check-NewVersion "after the update"
    $threads = Api "GET" "/api/messages/threads" $null $newToken
    Check (@($threads.body | Where-Object { $_.subject -eq "قبل التحديث" }).Count -eq 1) "the message sent before the update is still there"
    $claims = Api "GET" "/api/claims" $null $newToken
    Check ($claims.status -eq 200 -and $claims.body.total -eq 1) "the claim declared before the update is still there"
    $dash = Api "GET" "/api/dashboard?period=month" $null $newToken
    Check ($dash.status -eq 200 -and $dash.body.money.paymentsCents -eq 100000 -and $dash.body.money.remainingCents -eq 150000 -and $dash.body.balances.drawer -eq 100000) "the dashboard shows 1 000 MAD received, 1 500 MAD left, 1 000 MAD in the drawer"
    Check ($dash.body.openClaims -eq 1 -and $dash.body.clients -eq 1) "the dashboard counts 1 client and 1 open claim"
    $rep = Api "POST" "/api/reports/payments" @{ language = "fr" } $newToken
    Check ($rep.status -eq 200 -and $rep.body.totals.amount -eq 100000 -and $rep.body.title -eq "Paiements et encaissements") "the payments report (in French) adds up to 1 000 MAD"
    $xlsx = Api "POST" "/api/reports/claims/excel" @{ language = "ar" } $newToken
    $bytes = [Convert]::FromBase64String($xlsx.body.dataBase64)
    Check ($xlsx.status -eq 200 -and $bytes.Length -gt 1000 -and $bytes[0] -eq 0x50 -and $bytes[1] -eq 0x4B) "the claims report is saved as an Excel file by the installed server"
    $drawer = Api "GET" "/api/drawer" $null $newToken
    $close = Api "POST" "/api/drawer/close" @{ sessionVersion = $drawer.body.session.version; countedCents = 100000; reason = "" } $newToken
    Check ($close.status -eq 200 -and $close.body.differenceCents -eq 0) "the drawer is closed with 1 000 MAD, no gap"
    $bk = Api "GET" "/api/backups" $null $newToken
    Check ($bk.status -eq 200 -and $bk.body.enabled -eq $true -and $bk.body.dir -eq $BackupDir) "after the update the server takes backups into the same folder"
    $rc = Api "GET" "/api/me/recovery-code" $null $newToken
    Check ($rc.status -eq 200 -and $rc.body.exists -eq $true) "the recovery code printed at the first installation is still there"
    $made = Api "POST" "/api/me/recovery-code" @{ password = $ManagerPass } $newToken
    Check ($made.status -eq 200 -and $made.body.recoveryCode -match "^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$") "the manager makes his recovery code from My account"
    $hist = Api "GET" "/api/historical" $null $newToken
    Check ($hist.status -eq 200 -and $hist.body.mode -eq "locked") "a server that already worked live stays live after the update (no first-start question)"
    $empToken = (Login "nadia" "nadia-pass").body.accessToken
    $empClient = Api "POST" "/api/clients" @{ kind = "individual"; fullName = "Rachid APRES"; idType = "cin"; idNumber = "RA112233"; phone = "0663333333" } $empToken
    Check ($empClient.body.code -eq "FORBIDDEN") "the employee is limited only by his permissions, not by the historical entry"
    Wipe-Everything
  }

  if (Want "cut") {
    Write-Host "`n=== 3b. An update cut in the middle, from the published version ==="
    Install-Previous
    # While the new files are being copied.
    $p = Start-Setup @()
    Check (Wait-Until { (Test-Path "$App\server.prev") -and (Test-Path "$App\pgsql.prev") -and (Test-Path "$App\service.prev") -and (Test-Path "$App\server") } 120) "the old program is put aside before the new files are copied"
    Cut-Power $p
    Check (Test-Path "$App\update-pending.json") "the cut update is written down"
    $code = Install @("/SIMULATEFAIL=service-config")
    Check ($code -eq 10) "setup runs again after the cut, and fails (exit code $code)"
    Check-OldVersion "cut while copying, then a failure"

    # The setup helper ends without a word, at the worst moments.
    foreach ($step in @("service-config", "state")) {
      $code = Install @("/SIMULATEFAIL=crash:$step")
      Check ($code -eq 10) "the setup helper ends suddenly before '$step' (exit code $code)"
      Check-OldVersion "sudden end before '$step'"
    }

    # After the database was changed.
    $p = Start-Setup @("/SIMULATEFAIL=hang:bootstrap")
    Check (Wait-Until { (Tail "$Data\logs\setup.log" 1) -like "*STEP bootstrap: start*" } 300) "the database of the published version is changed"
    Cut-Power $p
    Check ((Get-Content "$App\update-pending.json" -Raw) -match '"changing"') "the cut update says that the database was being changed"
    $code = Install @()
    Check ($code -eq 0) "running setup again finishes the update"
    Check (Select-String -Path "$Data\logs\setup.log" -SimpleMatch "Restoring the database from" -Quiet) "it started again from the backup of the cut update"
    $token = Check-NewVersion "cut in the middle of the database, then again"

    Write-Host "`n=== 14. A wrong clock on the server computer ==="
    # Windows and the virtual machine must not put the clock right by themselves in the middle of the test
    # (seen on 29/12/2026: "yesterday" lasted less than 2 seconds).
    foreach ($s in @("vmictimesync", "w32time")) {
      Set-Service $s -StartupType Disabled -ErrorAction SilentlyContinue
      Stop-Service $s -Force -ErrorAction SilentlyContinue
    }
    # The real time, whatever the clock shows.
    $realStart = Get-Date; $watch = [System.Diagnostics.Stopwatch]::StartNew()
    $setClock = { param($minutes) Set-Date ($realStart + $watch.Elapsed).AddMinutes($minutes) | Out-Null }
    $clockIs = { param($minutes) [math]::Abs(((Get-Date) - ($realStart + $watch.Elapsed)).TotalMinutes - $minutes) -lt 2 }
    $client = { param($n, $t) Api "POST" "/api/clients" @{ kind = "individual"; fullName = "Client HORLOGE"; idType = "cin"; idNumber = "HO10000$n"; phone = "0661234567" } $t }
    Check ((Api "GET" "/api/system/clock" $null $token).body.doubtful -eq $false) "the clock is trusted after the update"
    try {
      & $setClock 20
      # Node.js itself goes on with the right time for up to a minute (see clock.service.ts); then signed out, like everybody.
      $noticed = Wait-Until { (Api "GET" "/api/system/clock" $null (Login "gerant" $ManagerPass).body.accessToken).body.doubtful -eq $true } 90
      Check $noticed "the clock jumps 20 minutes ahead - noticed within a minute"
      $token = (Login "gerant" $ManagerPass).body.accessToken
      $refused = & $client 1 $token
      Check ($refused.status -eq 423 -and $refused.body.code -eq "CLOCK_DOUBTFUL") "a new client is refused (answer $($refused.status) $($refused.body.code))"
      Check ((Api "GET" "/api/system/clock" $null $token).body.reason -eq "jump") "the screens say why"
      Check ((Api "GET" "/api/clients" $null $token).status -eq 200) "reading still works"
      & $setClock 0
      $token = (Login "gerant" $ManagerPass).body.accessToken
      Check ((& $client 1 $token).status -eq 201) "the clock is right again - work goes on by itself"

      Stop-Service AlyassirServer
      & $setClock (-1440)
      Start-Service AlyassirServer
      Check (Wait-Until { $x = Health; $x -and $x.status -eq "ok" } 120) "the server starts with yesterday's date"
      $token = (Login "gerant" $ManagerPass).body.accessToken
      $seen = (Api "GET" "/api/system/clock" $null $token).body
      Check (& $clockIs (-1440)) "the test computer itself still shows yesterday ($(Get-Date -Format s))"
      Check ($seen.reason -eq "back") "it notices that the date went back while it was off (yesterday; reason $($seen.reason), server $($seen.serverTime))"
      Check ((& $client 2 $token).body.code -eq "CLOCK_DOUBTFUL") "a new client is refused"
      $ok = Api "POST" "/api/system/clock/confirm" @{ password = $ManagerPass } $token
      Check ($ok.status -eq 200 -and $ok.body.doubtful -eq $false) "the manager confirms the clock with his password"
      Check ((& $client 2 $token).status -eq 201) "work goes on"
    } finally {
      & $setClock 0
    }
    Wipe-Everything
  }

  if (Want "install") {
  Write-Host "`n=== 4. Real server installation ==="
  $code = Install (@("/MODE=server", "/PORT=$Port") + $Bootstrap)
  Check ($code -eq 0) "setup succeeded"
  Check ((IniValue "ok") -eq "1") "server and database tested OK before finishing"
  $fingerprint = IniValue "fingerprint"
  $url = IniValue "url0"
  Write-Host "  address: $url"
  Write-Host "  fingerprint: $fingerprint"
  Check ($fingerprint -match "^([0-9A-F]{2}:){31}[0-9A-F]{2}$") "fingerprint shown in the expected format"
  # Review 02/11/2026: the computer's name first (it survives a new number from the router), then the number.
  $serverName = [System.Net.Dns]::GetHostName()
  Check ($url -eq "https://$($serverName):$Port") "the first address uses the computer's name ($serverName)"
  Check ((IniValue "url1") -match "^https://\d+\.\d+\.\d+\.\d+:$Port$") "the numeric network address is shown as well"
  Check ((IniValue "localUrl") -eq "https://127.0.0.1:$Port") "the address for the server computer itself is shown"

  foreach ($name in @("AlyassirPostgres", "AlyassirServer")) {
    $svc = Get-Service $name
    Check ($svc.Status -eq "Running") "$name is running"
    Check ($svc.StartType -eq "Automatic") "$name starts automatically with Windows"
  }
  $pgListen = @(Get-NetTCPConnection -State Listen -LocalPort 5433)
  Check ($pgListen.Count -gt 0 -and -not ($pgListen | Where-Object { $_.LocalAddress -ne "127.0.0.1" })) "database listens on 127.0.0.1:5433 only (never on the network)"
  $apiListen = @(Get-NetTCPConnection -State Listen -LocalPort $Port)
  Check ($apiListen | Where-Object { $_.LocalAddress -eq "0.0.0.0" }) "API listens on the network on port $Port"

  Check-Firewall "new server"

  $h = Health
  Check ($h -and $h.status -eq "ok" -and $h.database -eq "ok") "health check over HTTPS: server OK, database OK"
  Check ($h.version -eq $Version) "the server says version $Version"
  $byName = HealthAt $serverName
  Check ($byName -and $byName.status -eq "ok") "the server answers by the computer's name ($serverName), not only by its number"
  foreach ($dir in @("$Data\pgdata", "$Data\secrets", "$Data\certs", "$Data\service", "$Data\backups")) { Assert-Private $dir }

  $secrets = Get-Content "$Data\secrets\secrets.json" | ConvertFrom-Json
  foreach ($setting in @("fsync", "synchronous_commit", "full_page_writes")) {
    Check ((Psql "alyassir" $secrets.dbPassword "SHOW $setting").Trim() -eq "on") "database durability: $setting = on"
  }
  $v = (Psql "alyassir" $secrets.dbPassword "SHOW server_version").Trim()
  Check ($v -like "16.*") "database is PostgreSQL 16 ($v)"
  $xml = Get-Content "$Data\service\AlyassirServer.xml" -Raw
  Check ($xml -match "postgres://alyassir_app:") "the server runs with the limited database account"
  $denied = Psql "alyassir_app" $secrets.appPassword "UPDATE audit_log SET action = 'x'"
  Check ("$denied" -match "permission denied") "the server's account cannot change the audit log"
  $denied = Psql "alyassir" $secrets.dbPassword "DELETE FROM audit_log"
  Check ("$denied" -match "append-only") "even the database owner cannot delete the audit log"

  Write-Host "`n=== 5. First manager, sign-in and permissions over HTTPS ==="
  $s = Login "gerant" $ManagerPass
  Check ($s.status -eq 200 -and $s.body.me.role -eq "manager" -and $s.body.me.language -eq "ar") "the manager typed in the installer signs in"
  $token = $s.body.accessToken
  $hist = Api "GET" "/api/historical" $null $token
  Check ($hist.status -eq 200 -and $hist.body.mode -eq "pending") "a new installation asks first: do you have old policies?"
  $hist = Api "POST" "/api/historical/answer" @{ hasOldPolicies = $false } $token
  Check ($hist.status -eq 200 -and $hist.body.mode -eq "locked") "the manager answers no: live work starts at once"
  $agency = Api "GET" "/api/settings/agency" $null $token
  $expectedName = "وكالة اليسير للتأمين"
  $gotCodes = (([int[]][char[]]"$($agency.body.nameAr)") | ForEach-Object { $_.ToString("X4") }) -join " "
  $wantCodes = (([int[]][char[]]$expectedName) | ForEach-Object { $_.ToString("X4") }) -join " "
  Write-Host "  agency name received: $gotCodes"
  Write-Host "  agency name expected: $wantCodes"
  Check ($agency.body.nameAr -eq $expectedName) "agency name in Arabic saved correctly (received: $gotCodes)"
  Check ($agency.body.backupDir -eq $BackupDir) "Google Drive backup folder saved"
  Check-Rights "new server" $token
  $urls = @((Api "GET" "/api/system/addresses" $null $token).body.urls)
  Check ($urls -contains $url -and $urls -contains (IniValue "url1")) "the other computers learn every address of the server ($($urls -join ', '))"
  $emp = Api "POST" "/api/users" @{ username = "salma"; displayName = "Salma"; password = "salma-pass" } $token
  Check ($emp.status -eq 201) "the manager creates an employee"
  $bad = Login "gerant" "wrong-password"
  Check ($bad.status -eq 401 -and $bad.body.code -eq "INVALID_CREDENTIALS") "wrong password refused"
  $es = Login "salma" "salma-pass"
  Check ((Api "GET" "/api/users" $null $es.body.accessToken).body.code -eq "FORBIDDEN") "an employee cannot manage users"

  Write-Host "`n=== 5b. The manager forgot his password (Phase 8A) ==="
  $code = IniValue "recovery"
  Check ($code -match "^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$") "the installer showed a recovery code for the manager"
  Check (-not (Select-String -Path "$Logs\*.log" -SimpleMatch $code -Quiet)) "the recovery code is not written in the setup logs"
  $bad = Api "POST" "/api/auth/recover" @{ username = "gerant"; code = "AAAA-AAAA-AAAA-AAAA"; newPassword = "Nouveau-2026" }
  Check ($bad.body.code -eq "RECOVERY_INVALID") "a wrong recovery code is refused"
  $rec = Api "POST" "/api/auth/recover" @{ username = "gerant"; code = $code; newPassword = "Nouveau-2026" }
  Check ($rec.status -eq 200 -and $rec.body.recoveryCode -ne $code) "the printed code sets a new password and gives a new code"
  Check ((Login "gerant" "Nouveau-2026").status -eq 200) "the manager signs in with the new password"
  Check ((Api "POST" "/api/auth/recover" @{ username = "gerant"; code = $code; newPassword = "Autre-2026" }).body.code -eq "RECOVERY_INVALID") "the used code does not work twice"
  # The shortcut's name is in Arabic (installed with /LANG=ar), which WScript.Shell cannot open:
  # the arguments are read from the .lnk file itself (stored as UTF-16).
  $links = @(Get-ChildItem "$env:ProgramData\Microsoft\Windows\Start Menu\Programs" -Filter *.lnk -Recurse | Where-Object {
    $b = [System.IO.File]::ReadAllBytes($_.FullName)
    $u = [System.Text.Encoding]::Unicode
    $u.GetString($b).Contains("reset-manager.ps1") -or $u.GetString($b, 1, $b.Length - 1).Contains("reset-manager.ps1")
  })
  Check (Test-Path "$App\server\tools\reset-manager.ps1") "the tool to reset the manager's password is installed on the server"
  Check ($links.Count -eq 1) "the Start menu has the shortcut to that tool ($($links.Name -join ', '))"
  # The tool's window calls the setup helper as administrator; the same call here, without the window.
  $pwFile = Join-Path $env:RUNNER_TEMP "reset-pw.txt"
  $resetOut = Join-Path $env:RUNNER_TEMP "reset-result.json"
  [System.IO.File]::WriteAllText($pwFile, $ManagerPass, [System.Text.UTF8Encoding]::new($false))
  & "$App\server\node.exe" "$App\server\dist\setup\cli.js" reset-manager --app-dir $App --password-file $pwFile --result $resetOut
  $reset = Get-Content $resetOut -Raw | ConvertFrom-Json
  Check ($LASTEXITCODE -eq 0 -and $reset.ok -and $reset.username -eq "gerant" -and $reset.recoveryCode -match "^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$") "the server tool sets the manager's password again and makes a new code"
  Check (-not (Test-Path $pwFile)) "the tool deletes the password file"
  Check ((Login "gerant" $ManagerPass).status -eq 200 -and (Login "gerant" "Nouveau-2026").status -eq 401) "the manager signs in with the password set on the server"
  $token = (Login "gerant" $ManagerPass).body.accessToken
  $audit = (Psql "alyassir" $secrets.dbPassword "SELECT count(*) FROM audit_log WHERE action = 'auth.recovered'").Trim()
  Check ($audit -eq "2") "both recoveries are in the audit log"

  Write-Host "`n=== 6. Desktop app connection logic (fingerprint check, realtime link) ==="
  $env:ALYASSIR_TEST_URL = $url
  $env:ALYASSIR_TEST_FINGERPRINT = $fingerprint
  $env:ALYASSIR_TEST_TOKEN = (Login "gerant" $ManagerPass).body.accessToken
  Push-Location "$PSScriptRoot\..\..\apps\desktop\src-tauri"
  cargo test -p server-link --release -- --nocapture
  $cargoCode = $LASTEXITCODE
  Pop-Location
  Check ($cargoCode -eq 0) "app sees the same fingerprint, refuses another, and the realtime link works over the pinned certificate"

  Write-Host "`n=== 6b. Backups and a restore inside the application (SPEC 20) ==="
  $token = (Login "gerant" $ManagerPass).body.accessToken
  $before = Api "POST" "/api/clients" @{ kind = "individual"; fullName = "Karim AVANT"; idType = "cin"; idNumber = "K123456"; phone = "0661111111" } $token
  Check ($before.status -eq 201) "a client is saved before the backup"
  $taken = Api "POST" "/api/backups" @{} $token 120
  $manual = @($taken.body.files | Where-Object { $_.kind -eq "manual" })[0]
  Check ($taken.status -eq 200 -and $manual -and $manual.checked -eq $true) "a backup is taken now with the server's own PostgreSQL tools (checked)"
  $dump = Get-ChildItem "$BackupDir\manual\*.dump" | Select-Object -First 1
  Check ($dump -and (Test-Path "$($dump.FullName).sha256")) "the backup file and its SHA-256 are in the Google Drive folder ($($dump.Name))"
  $keep = Join-Path $env:RUNNER_TEMP "restore-as-server"
  New-Item -ItemType Directory -Force -Path $keep | Out-Null
  Copy-Item $dump.FullName, "$($dump.FullName).sha256" $keep
  $after = Api "POST" "/api/clients" @{ kind = "individual"; fullName = "Samir APRES"; idType = "cin"; idNumber = "S654321"; phone = "0662222222" } $token
  Check ($after.status -eq 201) "a client is saved after the backup"
  $usbState = Api "GET" "/api/backups/usb" $null $token
  Check ($usbState.status -eq 200 -and $usbState.body.atServer -eq $true) "the server knows this request comes from the server computer (USB copy allowed here)"
  $restore = Api "POST" "/api/backups/$($manual.id)/restore" @{ password = $ManagerPass } $token 300
  Check ($restore.status -eq 200 -and $restore.body.restored -eq $manual.name) "the restore succeeds (after a safety copy of the current state)"
  Check ((Get-ChildItem "$Data\backups\safety\*.dump").Count -ge 1) "the safety copy is in the server's own folder"
  $h = Health
  Check ($h -and $h.status -eq "ok" -and $h.database -eq "ok") "the server works after the restore"
  $token = (Login "gerant" $ManagerPass).body.accessToken
  $names = @((Api "GET" "/api/clients?pageSize=100" $null $token).body.items | ForEach-Object { $_.fullName })
  Check (($names -contains "Karim AVANT") -and -not ($names -contains "Samir APRES")) "the data is back as it was at the backup (Karim yes, Samir no)"

  Write-Host "`n=== 6c. One code locks every backup, and the server checks its own work (owner decision 29/12/2026) ==="
  $code = (Api "POST" "/api/backups/code" @{ password = $ManagerPass } $token).body.code
  Check ($code -match "^\d{5}(-\d{5}){5}$") "the manager gets a code of 30 digits"
  Assert-Private "$Data\secrets"
  Check (Test-Path "$Data\secrets\backup-key.json") "the server keeps it in its protected folder"
  $on = Api "POST" "/api/backups/code/confirm" @{ last = $code.Substring($code.Length - 5) } $token
  Check ($on.status -eq 200 -and $on.body.code.state -eq "active") "the backups are locked once the last 5 digits are typed"
  $taken = Api "POST" "/api/backups" @{} $token 120
  $locked = @($taken.body.files | Where-Object { $_.kind -eq "manual" -and $_.locked })[0]
  Check ($taken.status -eq 200 -and $locked -and $locked.name -like "*.dump.enc") "a new backup is locked ($($locked.name))"
  # The schedule runs every minute: the backups taken before the code are locked too, and none stays readable.
  Check (Wait-Until { -not (Get-ChildItem $BackupDir -Recurse -Filter *.dump) } 240) "no readable backup stays in the Google Drive folder"
  Check (Wait-Until { -not (Get-ChildItem $BackupDir -Recurse -Filter *.part) -and -not (Get-ChildItem "$Data\backups\work" -ErrorAction SilentlyContinue) } 120) "nothing half-done or readable is left behind"
  $list = (Api "GET" "/api/backups" $null $token).body
  $old = @($list.files | Where-Object { $_.kind -eq "manual" -and $_.name -like "$($manual.name)*" })[0]
  $restore = Api "POST" "/api/backups/$($old.id)/restore" @{ password = $ManagerPass } $token 300
  Check ($old.locked -and $restore.status -eq 200) "the old backup, now locked, is restored inside the application without typing anything"
  $token = (Login "gerant" $ManagerPass).body.accessToken
  Check ((Api "GET" "/api/backups" $null $token).body.code.state -eq "active") "the code still locks the backups after a restore of older data"
  Copy-Item "$BackupDir\manual\$($locked.name)" $keep   # alone, like a file downloaded from Google Drive
  # The weekly test restore starts by itself outside the working days: today becomes a day off.
  $iso = [int](Get-Date).DayOfWeek; if ($iso -eq 0) { $iso = 7 }
  $set = $list.settings
  $dayOff = Api "PUT" "/api/backups/settings" @{ workDays = @((($iso + 2) % 7) + 1); workStart = $set.workStart; workEnd = $set.workEnd; usbTime = $set.usbTime; driveQuotaGb = 15 } $token
  Check ($dayOff.status -eq 200) "the working days are changed"
  Check (Wait-Until { (Api "GET" "/api/backups" $null $token).body.restoreTest } 240) "the server tests a restore by itself"
  $test = (Api "GET" "/api/backups" $null $token).body.restoreTest
  Check ($test.ok -eq $true) "the test restore is good ($($test.file) $($test.error))"
  Check ((Psql "alyassir" $secrets.dbPassword "SELECT count(*) FROM pg_database WHERE datname LIKE '%rtest%'").Trim() -eq "0") "the test database is removed"
  Api "PUT" "/api/backups/settings" @{ workDays = $set.workDays; workStart = $set.workStart; workEnd = $set.workEnd; usbTime = $set.usbTime; driveQuotaGb = 15 } $token | Out-Null
  $allLogs = (Get-ChildItem "$Data\logs" -File | ForEach-Object { Get-Content $_.FullName -Raw }) -join "`n"
  $plainCode = $code -replace "-", ""
  Check (-not $allLogs.Contains($plainCode) -and -not $allLogs.Contains($code)) "the code is in no log"
  Check ((Psql "alyassir" $secrets.dbPassword "SELECT count(*) FROM audit_log WHERE coalesce(after::text, '') LIKE '%$plainCode%' OR coalesce(after::text, '') LIKE '%$code%'").Trim() -eq "0") "the code is not in the audit log"
  Set-Content -Path (Join-Path $keep "code.txt") -Value $code

  Write-Host "`n=== 7. A failed update never loses data ==="
  $code = Install @("/SIMULATEFAIL=api-start")
  Check ($code -eq 10) "the update reports failure"
  Check ((Psql "alyassir" $secrets.dbPassword "SELECT count(*) FROM users WHERE username = 'salma'").Trim() -eq "1") "the employee is still in the database after the failed update"
  Check (Test-Path "$App\unins000.exe") "the existing installation is kept (not uninstalled)"
  $h = Health
  Check ($h -and $h.status -eq "ok" -and $h.database -eq "ok") "the server works again at once, without installing anything"
  Check ((Login "gerant" $ManagerPass).status -eq 200 -and (Login "salma" "salma-pass").status -eq 200) "the manager and the employee sign in after the failed update"
  # As if many updates had been made before: only the last five backups of this kind stay.
  $pre = Get-ChildItem "$Data\backups\pre-update-*.dump" | Select-Object -First 1
  foreach ($n in 1..6) { Copy-Item $pre.FullName "$Data\backups\pre-update-2026010$n-100000.dump" }
  $code = Install @()
  Check ($code -eq 0) "the next update succeeds"
  Check ((Get-ChildItem "$Data\backups\pre-update-*.dump").Count -eq 5) "only the last five backups taken before an update stay"
  Check (Test-Path $pre.FullName) "the recent ones are among them"
  Check-Rights "after an update" (Login "gerant" $ManagerPass).body.accessToken
  Check-Firewall "after an update"
  Check ((Login "salma" "salma-pass").status -eq 200) "the employee signs in after the update"
  Check ((Get-ChildItem "$Data\backups\pre-update-*.dump").Count -ge 2) "a backup was taken before each update"

  Write-Host "`n=== 7b. An older installer is refused (owner decision 01/01/2027) ==="
  $stateFile = "$App\provision-state.json"
  $state = [System.IO.File]::ReadAllText($stateFile)
  Check ($state.Contains("`"version`": `"$Version`"")) "the installed version is written down ($Version)"
  $mainBefore = (Get-Item "$App\server\dist\main.js").LastWriteTimeUtc
  [System.IO.File]::WriteAllText($stateFile, $state.Replace("`"version`": `"$Version`"", "`"version`": `"99.0.0`""))
  try { $code = Install @() } finally { [System.IO.File]::WriteAllText($stateFile, $state) }
  Check ($code -eq 1) "setup refuses to put an older version over a newer one (exit code $code)"
  Check ((Get-Item "$App\server\dist\main.js").LastWriteTimeUtc -eq $mainBefore -and (Health).status -eq "ok") "nothing was touched, the server still works"

  Write-Host "`n=== 7c. What the server must still see with few rights ==="
  $token = (Login "gerant" $ManagerPass).body.accessToken
  $set = (Api "GET" "/api/backups" $null $token).body.settings
  $open = Api "PUT" "/api/backups/settings" @{ workDays = @(1, 2, 3, 4, 5, 6, 7); workStart = "00:00"; workEnd = "23:59"; usbTime = $set.usbTime; driveQuotaGb = $set.driveQuotaGb } $token
  Check ($open.status -eq 200) "the agency works all day, for this test"
  $drive = Join-Path $env:RUNNER_TEMP "GoogleDriveFS.exe"
  Copy-Item "$App\server\node.exe" $drive   # any program that lasts, under that name
  $fake = Start-Process $drive -ArgumentList "-e", "`"setTimeout(()=>{},900000)`"" -PassThru -WindowStyle Hidden
  Restart-Service AlyassirServer   # it looks at the start, then once an hour
  Check (Wait-Until { $x = Health; $x -and $x.status -eq "ok" } 120) "the server starts again"
  $token = (Login "gerant" $ManagerPass).body.accessToken
  Check (Wait-Until { (Api "GET" "/api/backups" $null $token).body.drive.running -eq $true } 150) "the server sees that the Google Drive program is running"
  $fake | Stop-Process -Force
  Check ((Api "GET" "/api/backups/usb" $null $token 40).status -eq 200) "the server looks for USB keys"
  $refused = @(Select-String -Path "$Data\logs\*.log" -SimpleMatch "USB drives:" | ForEach-Object { $_.Line })
  $refused | Select-Object -First 3 | ForEach-Object { Write-Host "  $_" }
  Check ($refused.Count -eq 0) "Windows lets it look, external disks included"
  Api "PUT" "/api/backups/settings" @{ workDays = $set.workDays; workStart = $set.workStart; workEnd = $set.workEnd; usbTime = $set.usbTime; driveQuotaGb = $set.driveQuotaGb } $token | Out-Null

  Write-Host "`n=== 8. Restart (like turning the server computer off and on) ==="
  Stop-Service AlyassirServer
  Stop-Service AlyassirPostgres -Force
  Check ($null -eq (Health)) "server is really stopped"
  Start-Service AlyassirServer   # starts the database first, by itself
  Check (Wait-Until { $x = Health; $x -and $x.status -eq "ok" } 120) "server and database come back by themselves"

  Write-Host "`n=== 9. Server program crashes ==="
  $node = Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$App\server\*" }
  Check ($node) "server program found"
  $node | Stop-Process -Force
  Check (Wait-Until { $x = Health; $x -and $x.status -eq "ok" } 120) "Windows restarts the server program automatically"

  Write-Host "`n=== 10. Uninstall keeps the data ==="
  Uninstall
  Check ($null -eq (Get-Service AlyassirServer -ErrorAction SilentlyContinue)) "API service removed"
  Check ($null -eq (Get-Service AlyassirPostgres -ErrorAction SilentlyContinue)) "database service removed"
  Check ($null -eq (Get-NetFirewallRule -DisplayName $Rule -ErrorAction SilentlyContinue)) "firewall rule removed"
  Check (Test-Path "$Data\pgdata\PG_VERSION") "database files are kept (never deleted)"

  Write-Host "`n=== 11. Installing again never overwrites existing data ==="
  $code = Install (@("/MODE=server", "/PORT=$Port") + $Bootstrap)
  Check ($code -eq 10) "setup refuses"
  Check ((IniValue "code") -eq "E_DATA_EXISTS") "error code says data already exists"
  Wait-FilesRemoved
  Check (Test-Path "$Data\pgdata\PG_VERSION") "existing database untouched"

  Write-Host "`n=== 12. User computer installation ==="
  $code = Install @("/MODE=user")
  Check ($code -eq 0) "setup succeeded"
  Check (Test-Path "$App\desktop\Alyassir.exe") "desktop app installed"
  Check (-not (Test-Path "$App\pgsql")) "no database installed"
  Check (-not (Test-Path "$App\server")) "no server installed"
  Check ($null -eq (Get-Service AlyassirServer -ErrorAction SilentlyContinue)) "no Windows service"
  # Updated without saying what this computer is: it stays the computer of an employee.
  $code = Install @()
  Check ($code -eq 0) "the next version is installed on it"
  Check (-not (Test-Path "$App\server") -and $null -eq (Get-Service AlyassirServer -ErrorAction SilentlyContinue)) "it does not become a server by mistake"
  $key = "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{6C7E2B0F-3B7A-4E5B-9C0D-8A1F4E2D9B31}_is1"
  Check ((Get-ItemProperty $key).DisplayVersion -eq $Version) "Windows shows version $Version"
  Set-ItemProperty $key DisplayVersion "99.0.0"
  $code = Install @()
  Check ($code -eq 1) "an older installer is refused there too (exit code $code)"
  Set-ItemProperty $key DisplayVersion $Version
  Uninstall
  Check (-not (Test-Path "$App\desktop\Alyassir.exe")) "user computer uninstall removes the app"

  Write-Host "`n=== 13. Restore as server: a new server from the backup file (SPEC 20.1) ==="
  Wipe-Everything
  $file = (Get-ChildItem (Join-Path $env:RUNNER_TEMP "restore-as-server\*.dump") | Select-Object -First 1).FullName
  $code = Install @("/MODE=restore", "/PORT=$Port", "/BACKUPFILE=$file", "/BACKUPDIR=$BackupDir")
  Check ($code -eq 0) "the installer restores the server from the backup"
  $h = Health
  Check ($h -and $h.status -eq "ok" -and $h.database -eq "ok") "the restored server answers"
  $r = Login "gerant" $ManagerPass
  Check ($r.status -eq 200 -and $r.body.me.role -eq "manager") "the manager signs in with his old password"
  $names = @((Api "GET" "/api/clients?pageSize=100" $null $r.body.accessToken).body.items | ForEach-Object { $_.fullName })
  Check ($names -contains "Karim AVANT") "the agency's data is there (Karim AVANT)"
  Check ((Login "salma" "salma-pass").status -eq 200) "the employees of the backup sign in too"
  Check-Rights "restored server" (Login "gerant" $ManagerPass).body.accessToken
  $fp = IniValue "fingerprint"
  Check ($fp -match "^([0-9A-F]{2}:){31}[0-9A-F]{2}$") "a new fingerprint is shown for the other computers"
  $secretsNew = Get-Content "$Data\secrets\secrets.json" | ConvertFrom-Json
  Check ((Psql "alyassir" $secretsNew.dbPassword "SELECT count(*) FROM audit_log WHERE action = 'system.restore_as_server'").Trim() -eq "1") "the restore as server is written in the audit log"
  Wipe-Everything

  Write-Host "`n=== 13b. Restore as server from a locked backup, with the code of the paper (29/12/2026) ==="
  $code = (Get-Content (Join-Path $env:RUNNER_TEMP "restore-as-server\code.txt")).Trim()
  $file = (Get-ChildItem (Join-Path $env:RUNNER_TEMP "restore-as-server\*.dump.enc") | Select-Object -First 1).FullName
  $before = (Get-FileHash $file).Hash
  # A well-written code of another agency: 28 zeros and their two check digits.
  $r = Install @("/MODE=restore", "/PORT=$Port", "/BACKUPFILE=$file", "/BACKUPCODE=$("0" * 28)98", "/BACKUPDIR=$BackupDir")
  Check ($r -eq 10 -and (IniValue "code") -eq "E_RESTORE_CODE") "another code is refused, with its own message"
  Wait-FilesRemoved
  Assert-NothingLeft "wrong code"
  Check (-not (Test-Path "$Data\restore-work") -and -not (Test-Path "$Data\secrets\backup-key.json")) "wrong code - no readable backup and no code are left"
  $broken = Join-Path $env:RUNNER_TEMP "broken.dump.enc"
  $bytes = [System.IO.File]::ReadAllBytes($file)
  $bytes[[int]($bytes.Length / 2)] = $bytes[[int]($bytes.Length / 2)] -bxor 1
  [System.IO.File]::WriteAllBytes($broken, $bytes)
  $r = Install @("/MODE=restore", "/PORT=$Port", "/BACKUPFILE=$broken", "/BACKUPCODE=$code", "/BACKUPDIR=$BackupDir")
  Check ($r -eq 10 -and (IniValue "code") -eq "E_RESTORE_CORRUPT") "a changed file is refused, with its own message"
  Wait-FilesRemoved
  Assert-NothingLeft "changed file"
  Check (-not (Test-Path "$Data\restore-work")) "changed file - no readable backup is left"
  $r = Install @("/MODE=restore", "/PORT=$Port", "/BACKUPFILE=$file", "/BACKUPCODE=$code", "/BACKUPDIR=$BackupDir")
  Check ($r -eq 0) "the installer restores the server from the locked backup with the code"
  Check ((Get-FileHash $file).Hash -eq $before) "the backup file is not changed"
  $login = Login "gerant" $ManagerPass
  Check ($login.status -eq 200) "the manager signs in with his old password"
  $token = $login.body.accessToken
  $names = @((Api "GET" "/api/clients?pageSize=100" $null $token).body.items | ForEach-Object { $_.fullName })
  Check ($names -contains "Karim AVANT") "the agency's data is there (Karim AVANT)"
  Check ((Api "POST" "/api/backups/code" @{ password = $ManagerPass } $token).body.code -eq $code) "the restored server keeps the same code"
  $taken = Api "POST" "/api/backups" @{} $token 120
  Check (@($taken.body.files | Where-Object { $_.kind -eq "manual" })[0].locked -eq $true) "its new backups are locked"
  Check (-not (Test-Path "$Data\restore-work")) "no readable backup is left"
  $setupLog = Get-Content "$Data\logs\setup.log" -Raw
  Check (-not $setupLog.Contains($code) -and -not $setupLog.Contains(($code -replace "-", ""))) "the code is not in the setup log"
  Wipe-Everything

  }

  Write-Host "`nALL INSTALLER TESTS PASSED"
  Annotate "notice" "Installer tests passed - $Group ($($script:Passed.Count) checks)" ($script:Passed -join "`n")
} catch {
  Annotate "error" "Installer test failed - $Group" ("$($_.Exception.Message)`n--- passed so far: $($script:Passed.Count)`n--- setup.log tail:`n" + (Tail "$Data\logs\setup.log" 40) + "`n--- helper errors:`n" + (Tail "$Data\logs\setup-helper-errors.log" 15) + "`n--- last Inno log tail:`n" + (Tail (Join-Path $Logs "setup-$($script:Run).log") 15))
  throw
} finally {
  # Keep every log for diagnosis (uploaded by the workflow). Secrets are never written to these logs.
  if (Test-Path "$Data\logs") { Copy-Item -Recurse -Force "$Data\logs" (Join-Path $Logs "data-logs") }
  if (Test-Path "$Data\setup-result.json") { Copy-Item -Force "$Data\setup-result.json" $Logs }
}
