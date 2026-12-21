#requires -Version 5.1
<#
  Start the local (non-Docker) preview of Gift Exchange.

  - The app's external MySQL connection is read from config\app.json -> database.
    For this machine's preview it points at a separate portable MariaDB on
    127.0.0.1:3306. For a truly external server, use npm start / Docker Compose
    with the same config file instead of this script.
  - Uses the portable MariaDB runtime under .local\.
  - Binds only loopback addresses; nothing is exposed to the LAN.
  - Idempotent: if the services are already running, it reports their URLs.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Local = Join-Path $Root '.local'
$Logs = Join-Path $Local 'logs'
$Tmp = Join-Path $Local 'tmp'
$MariaBase = Join-Path $Local 'mariadb'
$MariaBin = Join-Path $MariaBase 'bin\mariadbd.exe'
$MariaCli = Join-Path $MariaBase 'bin\mariadb.exe'
$MariaAdmin = Join-Path $MariaBase 'bin\mariadb-admin.exe'
$MariaInstaller = Join-Path $MariaBase 'bin\mariadb-install-db.exe'
$DataDir = Join-Path $Local 'mariadb-data'
$Ini = Join-Path $Local 'my.ini'
$RootPasswordFile = Join-Path $Local 'local-root-password.txt'
$NodeEntry = Join-Path $Root 'dist\server\index.js'
$WebEntry = Join-Path $Root 'dist\web\index.html'
$EnvFile = Join-Path $Root '.env'
$ConfigFile = Join-Path $Root 'config\app.json'

$HttpPort = 8080
$Loopback = '127.0.0.1'

function Read-DotEnv([string]$Path) {
  $values = @{}
  if (-not (Test-Path -LiteralPath $Path)) { return $values }
  foreach ($raw in Get-Content -LiteralPath $Path -Encoding UTF8) {
    $line = "$raw".Trim()
    if ($line.Length -eq 0 -or $line.StartsWith('#')) { continue }
    $idx = $line.IndexOf('=')
    if ($idx -lt 1) { continue }
    $key = $line.Substring(0, $idx).Trim()
    $val = $line.Substring($idx + 1).Trim()
    if ($val.Length -ge 2 -and (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'")))) {
      $val = $val.Substring(1, $val.Length - 2)
    }
    $values[$key] = $val
  }
  return $values
}

function Test-Listening([int]$PortNumber) {
  $conn = Get-NetTCPConnection -State Listen -LocalPort $PortNumber -ErrorAction SilentlyContinue | Select-Object -First 1
  return [bool]$conn
}

function Wait-Listening([int]$PortNumber, [int]$TimeoutSec) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    if (Test-Listening $PortNumber) { return $true }
    Start-Sleep -Milliseconds 300
  }
  return $false
}

function Test-AppHealthy {
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:$HttpPort/api/health" -UseBasicParsing -TimeoutSec 3
    if ($r.StatusCode -eq 200) {
      $j = $r.Content | ConvertFrom-Json
      return ($j.status -eq 'ok' -and $j.database -eq 'up')
    }
  } catch { }
  return $false
}

function Show-Tail([string]$Path, [int]$Count) {
  if (Test-Path -LiteralPath $Path) {
    Get-Content -LiteralPath $Path -Tail $Count -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "    $_" }
  }
}

if (-not (Test-Path -LiteralPath $ConfigFile)) {
  throw "config\app.json not found."
}
$appConfig = Get-Content -LiteralPath $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $appConfig.database) { throw "config\app.json is missing the database block." }

$dbHost = [string]$appConfig.database.host
$dbPort = [int]$appConfig.database.port
$dbName = [string]$appConfig.database.name
$dbUser = [string]$appConfig.database.user
$dbPassword = [string]$appConfig.database.password
$adminUser = [string]$appConfig.admin.username

$useLocalDb = (($dbHost -eq '127.0.0.1' -or $dbHost -eq 'localhost' -or $dbHost -eq '::1') -and $dbPort -eq 3306)
if (-not $dbName -or $dbName -notmatch '^[A-Za-z0-9_$-]+$') { throw 'config database.name is invalid.' }
if (-not $dbUser -or $dbUser -notmatch '^[A-Za-z0-9_$-]+$') { throw 'config database.user is invalid.' }

$envMap = Read-DotEnv $EnvFile
if ($envMap['APP_PORT'] -match '^\d+$') { $HttpPort = [int]$envMap['APP_PORT'] }
if ($env:GIFT_LOCAL_PORT -match '^\d+$') { $HttpPort = [int]$env:GIFT_LOCAL_PORT }

if (-not (Test-Path -LiteralPath $NodeEntry) -or -not (Test-Path -LiteralPath $WebEntry)) {
  throw "Build output is missing. Run 'npm run build' in the project root first."
}
if ($useLocalDb) {
  if (-not (Test-Path -LiteralPath $MariaBin) -or -not (Test-Path -LiteralPath $Ini)) {
    throw "Local DB runtime is missing (.local). Use an external MySQL in config\app.json or restore .local\mariadb."
  }
  if (-not (Test-Path -LiteralPath $RootPasswordFile)) {
    throw "Local MariaDB root password file is missing: .local\local-root-password.txt"
  }
  $rootPassword = (Get-Content -LiteralPath $RootPasswordFile -Raw -Encoding UTF8).Trim()
  if (-not $rootPassword) { throw "Local MariaDB root password file is empty." }
}

New-Item -ItemType Directory -Force -Path $Logs, $Tmp | Out-Null

if ($useLocalDb) {
# ---- 1. Local MariaDB (separate server at 127.0.0.1:3306) ------------------
if (-not (Test-Listening $dbPort)) {
  if (-not (Test-Path -LiteralPath (Join-Path $DataDir 'mysql'))) {
    Write-Host '[local] Initializing local MariaDB data directory (first run)...'
    $savedEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      & $MariaInstaller '-d' $DataDir '-p' $rootPassword '-P' "$dbPort" 2>&1 | ForEach-Object { Write-Host "    $_" }
      $installCode = $LASTEXITCODE
    } finally {
      $ErrorActionPreference = $savedEap
    }
    if ($installCode -ne 0) { throw "mariadb-install-db failed with exit code $installCode." }
  }
  Write-Host "[local] Starting MariaDB on ${Loopback}:$dbPort ..."
  $mariaOut = Join-Path $Logs 'mariadb.stdout.log'
  $mariaErr = Join-Path $Logs 'mariadb.stderr.log'
  $mariaArgs = @("--defaults-file=`"$Ini`"")
  $mariaProc = Start-Process -FilePath $MariaBin -ArgumentList $mariaArgs -WorkingDirectory $Root -WindowStyle Hidden -RedirectStandardOutput $mariaOut -RedirectStandardError $mariaErr -PassThru
  Set-Content -LiteralPath (Join-Path $Local 'mariadb.pid') -Value $mariaProc.Id -Encoding ASCII
  if (-not (Wait-Listening $dbPort 30)) {
    Write-Host '[local] MariaDB did not start. Recent error log:'
    Show-Tail (Join-Path $Logs 'mariadb-error.log') 25
    Show-Tail $mariaErr 15
    throw 'MariaDB startup failed.'
  }
} else {
  Write-Host "[local] MariaDB already listening on ${Loopback}:$dbPort."
}

# ---- 2. Database + application user from config\app.json (idempotent) -----
$dbNameSql = $dbName.Replace("'", "''")
$dbUserSql = $dbUser.Replace("'", "''")
$dbPassSql = $dbPassword.Replace('\', '\\').Replace("'", "''")
$sql = @"
CREATE DATABASE IF NOT EXISTS $dbName CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '$dbUserSql'@'127.0.0.1' IDENTIFIED BY '$dbPassSql';
ALTER USER '$dbUserSql'@'127.0.0.1' IDENTIFIED BY '$dbPassSql';
CREATE USER IF NOT EXISTS '$dbUserSql'@'localhost' IDENTIFIED BY '$dbPassSql';
ALTER USER '$dbUserSql'@'localhost' IDENTIFIED BY '$dbPassSql';
GRANT ALL PRIVILEGES ON $dbName.* TO '$dbUserSql'@'127.0.0.1';
GRANT ALL PRIVILEGES ON $dbName.* TO '$dbUserSql'@'localhost';
FLUSH PRIVILEGES;
"@

$previousMySqlPwd = $env:MYSQL_PWD
$savedEap = $ErrorActionPreference
try {
  $env:MYSQL_PWD = $rootPassword
  # Windows PowerShell 5.1 turns native stderr (e.g. the client's SSL warning)
  # into a terminating error when ErrorActionPreference is Stop. Capture it.
  $ErrorActionPreference = 'Continue'
  $ensureOutput = & $MariaCli '--protocol=TCP' '--host=127.0.0.1' "--port=$dbPort" '--user=root' "--execute=$sql" 2>&1
  $ensureCode = $LASTEXITCODE
} finally {
  $ErrorActionPreference = $savedEap
  if ($null -eq $previousMySqlPwd) { Remove-Item Env:MYSQL_PWD -ErrorAction SilentlyContinue }
  else { $env:MYSQL_PWD = $previousMySqlPwd }
}
if ($ensureCode -ne 0) {
  $ensureOutput | ForEach-Object { Write-Host "    $_" }
  throw "Could not prepare local database/user for '$dbName' (exit $ensureCode). Check config\app.json database and .local\local-root-password.txt."
}
} else {
  Write-Host "[local] Using external MySQL at ${dbHost}:$dbPort/$dbName (local MariaDB not started)."
}

# ---- 3. App (reads database from config\app.json) --------------------------
if (-not (Test-AppHealthy)) {
  if (Test-Listening $HttpPort) {
    throw "Port $HttpPort is already in use by another process. Stop it or set GIFT_LOCAL_PORT."
  }
  Write-Host "[local] Starting Gift Exchange on ${Loopback}:$HttpPort ..."
  $env:PORT = "$HttpPort"
  $env:HOST = $Loopback
  $env:NODE_ENV = 'production'
  $env:COOKIE_SECURE = 'false'
  $env:APP_CONFIG_PATH = $ConfigFile

  $appOut = Join-Path $Logs 'app.stdout.log'
  $appErr = Join-Path $Logs 'app.stderr.log'
  $nodeExe = (Get-Command node -ErrorAction Stop).Source
  $appProc = Start-Process -FilePath $nodeExe -ArgumentList @('dist/server/index.js') -WorkingDirectory $Root -WindowStyle Hidden -RedirectStandardOutput $appOut -RedirectStandardError $appErr -PassThru
  Set-Content -LiteralPath (Join-Path $Local 'app.pid') -Value $appProc.Id -Encoding ASCII

  $healthy = $false
  $healthSeconds = 30
  if (-not $useLocalDb) { $healthSeconds = 80 }
  $deadline = (Get-Date).AddSeconds($healthSeconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-AppHealthy) { $healthy = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $healthy) {
    Write-Host '[local] App did not become healthy. Recent log:'
    Show-Tail $appErr 25
    Show-Tail $appOut 25
    throw 'App startup failed.'
  }
}

Write-Host ''
Write-Host 'Gift Exchange is running (local preview, loopback only):'
Write-Host "  Home     : http://localhost:$HttpPort"
Write-Host "  Admin    : http://localhost:$HttpPort/admin/login"
Write-Host "  Health   : http://localhost:$HttpPort/api/health"
Write-Host "  Admin user: $adminUser"
if ($useLocalDb) { Write-Host "  MariaDB  : ${Loopback}:$dbPort  database '$dbName' (data: .local\mariadb-data)" }
else { Write-Host "  MySQL    : ${dbHost}:$dbPort  database '$dbName' (external server)" }
Write-Host '  Stop     : scripts\local-stop.cmd'
Write-Host '  Admin password and external MySQL settings are in config\app.json.'
