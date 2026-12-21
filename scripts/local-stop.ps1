#requires -Version 5.1
<#
  Stop the local Gift Exchange preview started by scripts\local-start.ps1.
  Only processes belonging to this project's preview are stopped.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Local = Join-Path $Root '.local'
$MariaBase = Join-Path $Local 'mariadb'
$MariaAdmin = Join-Path $MariaBase 'bin\mariadb-admin.exe'
$RootPasswordFile = Join-Path $Local 'local-root-password.txt'
$Port = 8080
if ($env:GIFT_LOCAL_PORT -match '^\d+$') { $Port = [int]$env:GIFT_LOCAL_PORT }
$DbPort = 3306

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

function Get-ProcessInfo([int]$ProcessId) {
  return Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
}

# ---- 1. Stop app -----------------------------------------------------------
$stoppedApp = $false
$appPidFile = Join-Path $Local 'app.pid'
if (Test-Path -LiteralPath $appPidFile) {
  $rawPid = (Get-Content -LiteralPath $appPidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
  if ($rawPid -match '^\d+$') {
    $info = Get-ProcessInfo ([int]$rawPid)
    if ($info -and $info.CommandLine -and $info.CommandLine -match 'dist[\\/]server[\\/]index\.js') {
      Stop-Process -Id ([int]$rawPid) -Force -ErrorAction SilentlyContinue
      $stoppedApp = $true
    }
  }
  Remove-Item -LiteralPath $appPidFile -Force -ErrorAction SilentlyContinue
}

# Fallback if the pid file was lost: stop only a node process that serves our built app.
if (-not $stoppedApp) {
  $listener = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($listener) {
    $candidate = Get-ProcessInfo ([int]$listener.OwningProcess)
    if ($candidate -and $candidate.Name -eq 'node.exe' -and $candidate.CommandLine -and $candidate.CommandLine -match 'dist[\\/]server[\\/]index\.js') {
      Stop-Process -Id ([int]$listener.OwningProcess) -Force -ErrorAction SilentlyContinue
      $stoppedApp = $true
    }
  }
}
if ($stoppedApp) { Write-Host "[local] Stopped Gift Exchange app on port $Port." }
else { Write-Host "[local] Gift Exchange app was not running on port $Port." }

# ---- 2. Stop MariaDB -------------------------------------------------------
$rootPassword = ''
if (Test-Path -LiteralPath $RootPasswordFile) {
  $rootPassword = (Get-Content -LiteralPath $RootPasswordFile -Raw -Encoding UTF8).Trim()
}
$stillListening = [bool](Get-NetTCPConnection -State Listen -LocalPort $DbPort -ErrorAction SilentlyContinue | Select-Object -First 1)

if ($stillListening -and $rootPassword -and (Test-Path -LiteralPath $MariaAdmin)) {
  $previousMySqlPwd = $env:MYSQL_PWD
  $savedEap = $ErrorActionPreference
  try {
    $env:MYSQL_PWD = $rootPassword
    $ErrorActionPreference = 'Continue'
    & $MariaAdmin '--protocol=TCP' '--host=127.0.0.1' "--port=$DbPort" '--user=root' 'shutdown' 2>&1 | Out-Null
  } catch {
    # Fall back to the pid below.
  } finally {
    $ErrorActionPreference = $savedEap
    if ($null -eq $previousMySqlPwd) { Remove-Item Env:MYSQL_PWD -ErrorAction SilentlyContinue }
    else { $env:MYSQL_PWD = $previousMySqlPwd }
  }
  $deadline = (Get-Date).AddSeconds(15)
  while ((Get-Date) -lt $deadline) {
    $stillListening = [bool](Get-NetTCPConnection -State Listen -LocalPort $DbPort -ErrorAction SilentlyContinue | Select-Object -First 1)
    if (-not $stillListening) { break }
    Start-Sleep -Milliseconds 300
  }
}

if ($stillListening) {
  $candidatePids = @()
  foreach ($pidFile in @((Join-Path $Local 'mariadb.pid'), (Join-Path $Local 'mariadb-data\mariadb.pid'))) {
    if (Test-Path -LiteralPath $pidFile) {
      $raw = Get-Content -LiteralPath $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($raw -match '^\d+$') { $candidatePids += [int]$raw }
    }
  }
  foreach ($candidatePid in ($candidatePids | Select-Object -Unique)) {
    $info = Get-ProcessInfo $candidatePid
    if ($info -and $info.ExecutablePath -and $info.ExecutablePath -like '*\.local\mariadb\bin\mariadbd.exe') {
      Stop-Process -Id $candidatePid -Force -ErrorAction SilentlyContinue
      $stillListening = $false
      break
    }
  }
  Start-Sleep -Milliseconds 500
  $stillListening = [bool](Get-NetTCPConnection -State Listen -LocalPort $DbPort -ErrorAction SilentlyContinue | Select-Object -First 1)
}

if ($stillListening) { Write-Host "[local] MariaDB is still listening on port $DbPort; it may have been started by another process." }
else {
  Remove-Item -LiteralPath (Join-Path $Local 'mariadb.pid') -Force -ErrorAction SilentlyContinue
  Write-Host "[local] MariaDB is stopped."
}
