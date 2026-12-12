<#
.SYNOPSIS
  Stops the Asset Manager Windows localhost server started by start-localhost.ps1.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$PidFile = Join-Path $RepoRoot "logs\localhost.pid"

if (-not (Test-Path $PidFile)) {
  Write-Host "[INFO] No PID file found at $PidFile. Server does not appear to be running." -ForegroundColor Yellow
  exit 0
}

$serverPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()
if ($serverPid) {
  $proc = Get-Process -Id $serverPid -ErrorAction SilentlyContinue
  if ($proc) {
    Stop-Process -Id $serverPid -Force
    Write-Host "[OK] Stopped Asset Manager server (PID $serverPid)." -ForegroundColor Green
  } else {
    Write-Host "[INFO] Process $serverPid is no longer running." -ForegroundColor Yellow
  }
}

Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
