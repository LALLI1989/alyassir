# Runs inside the bare Windows container (see clean-windows.ps1). Windows PowerShell 5.1.
$ErrorActionPreference = "Stop"
trap { Write-Host "FAILED: $($_.Exception.Message)"; exit 1 }
$libs = @("vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll")

function Check($ok, $what) {
  if ($ok) { Write-Host "  PASS  $what" } else { throw $what }
}
# Exit code of a program, 9999 when it does not end within a minute.
function Run([string]$exe, [string]$arguments, [int]$seconds = 60, [string]$dir = "C:\") {
  $p = Start-Process -FilePath $exe -ArgumentList $arguments -WorkingDirectory $dir -PassThru -NoNewWindow
  $null = $p.Handle  # keeps the exit code readable
  if (-not $p.WaitForExit($seconds * 1000)) { $p.Kill(); return 9999 }
  return $p.ExitCode
}

foreach ($lib in $libs) { Check (-not (Test-Path "C:\Windows\System32\$lib")) "this Windows does not have $lib" }

Copy-Item -Recurse C:\stage\pgsql C:\pgsql
$bin = "C:\pgsql\bin"
New-Item -ItemType Directory C:\aside | Out-Null
foreach ($lib in $libs) { Move-Item "$bin\$lib" "C:\aside\$lib" }
Check ((Run "$bin\postgres.exe" "--version") -ne 0) "without our copies the database program does not even start (the problem of 28/12/2026)"
foreach ($lib in $libs) { Move-Item "C:\aside\$lib" "$bin\$lib" }
foreach ($tool in @("postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore", "pg_isready", "psql")) {
  Check ((Run "$bin\$tool.exe" "--version") -eq 0) "$tool starts with the libraries of the installer"
}

# A real database, as setup creates it.
New-Item -ItemType Directory C:\data | Out-Null
& icacls.exe C:\data /grant "*S-1-1-0:(OI)(CI)F" /Q | Out-Null
Check ((Run "$bin\initdb.exe" "-D C:\data -U postgres --auth=trust --encoding=UTF8 --locale=C --data-checksums" 180) -eq 0) "a new database is created"
Check ((Run "$bin\pg_ctl.exe" "start -D C:\data -w -t 60 -l C:\data\start.log -o `"-p 5433 -h 127.0.0.1`"" 90) -eq 0) "the database starts"
Check ((Run "$bin\psql.exe" "-h 127.0.0.1 -p 5433 -U postgres -d postgres -v ON_ERROR_STOP=1 -c `"SELECT count(*) FROM pg_class ORDER BY 1`"") -eq 0) "the database answers"
Check ((Run "$bin\pg_dump.exe" "-h 127.0.0.1 -p 5433 -U postgres -Fc -f C:\data\test.dump postgres") -eq 0) "a backup is taken"
Check ((Run "$bin\pg_restore.exe" "--list C:\data\test.dump") -eq 0) "the backup is readable"
$null = Run "$bin\pg_ctl.exe" "stop -D C:\data -m fast -w -t 30" 60

# The server program with its native module (passwords).
Check ((Run "C:\stage\server\node.exe" "-e `"require('argon2').hash('x').then(()=>process.exit(0),()=>process.exit(1))`"" 60 "C:\stage\server") -eq 0) "Node.js and the password module work"
Check ((Run "C:\stage\server\node.exe" "C:\stage\server\dist\setup\cli.js check-port --port 4999" 60 "C:\stage\server") -eq 0) "the setup helper works"
Write-Host "CLEAN WINDOWS TEST PASSED"
exit 0
