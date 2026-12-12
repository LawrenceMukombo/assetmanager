<#
.SYNOPSIS
  Starts the Asset Manager server on Windows localhost.
.DESCRIPTION
  Runs the production bundle (artifacts\api-server\dist\index.mjs), verifies
  health via /api/healthz, and optionally opens the default browser.
#>
[CmdletBinding()]
param(
  [switch]$Foreground,
  [switch]$OpenBrowser
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$ServerEntry = Join-Path $RepoRoot "artifacts\api-server\dist\index.mjs"
$LogsDir = Join-Path $RepoRoot "logs"
$PidFile = Join-Path $LogsDir "localhost.pid"
$OutLog = Join-Path $LogsDir "server-stdout.log"
$ErrLog = Join-Path $LogsDir "server-stderr.log"
$EnvPath = Join-Path $RepoRoot ".env"

if (-not (Test-Path $ServerEntry)) {
  throw "Server build not found at $ServerEntry. Run '.\scripts\windows\install-localhost.ps1' first."
}

# Read configured PORT from .env (default 5000)
$port = 5000
if (Test-Path $EnvPath) {
  Get-Content $EnvPath | ForEach-Object {
    $line = $_.Trim()
    if ($line -match "^PORT\s*=\s*(\d+)") {
      $port = [int]$Matches[1]
    }
  }
}

New-Item -ItemType Directory -Force -Path $LogsDir | Out-Null

# Check if already running
if (Test-Path $PidFile) {
  $existingPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()
  if ($existingPid -and (Get-Process -Id $existingPid -ErrorAction SilentlyContinue)) {
    Write-Host "[OK] Asset Manager server is already running (PID $existingPid) at http://localhost:$port" -ForegroundColor Green
    if ($OpenBrowser) { Start-Process "http://localhost:$port" }
    exit 0
  }
  Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
}

if ($Foreground) {
  Write-Host "[*] Starting Asset Manager in foreground on http://localhost:$port ..." -ForegroundColor Cyan
  Set-Location $RepoRoot
  & node --enable-source-maps $ServerEntry
  exit $LASTEXITCODE
}

Write-Host "[*] Starting Asset Manager background server on http://localhost:$port ..." -ForegroundColor Cyan
$proc = Start-Process -FilePath "node" `
  -ArgumentList "--enable-source-maps", $ServerEntry `
  -WorkingDirectory $RepoRoot `
  -RedirectStandardOutput $OutLog `
  -RedirectStandardError $ErrLog `
  -WindowStyle Hidden `
  -PassThru

Set-Content -Path $PidFile -Value $proc.Id -Encoding ASCII

# Wait for /api/healthz
$healthUrl = "http://localhost:$port/api/healthz"
$ready = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 500
  if ($proc.HasExited) {
    Write-Host "[ERROR] Server process exited prematurely (exit code $($proc.ExitCode))." -ForegroundColor Red
    if (Test-Path $ErrLog) {
      Write-Host "--- Recent stderr ---" -ForegroundColor Yellow
      Get-Content $ErrLog -Tail 30
    }
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
    exit 1
  }
  try {
    $resp = Invoke-RestMethod -Uri $healthUrl -Method Get -TimeoutSec 2 -ErrorAction Stop
    if ($resp.success -eq $true) {
      $ready = $true
      break
    }
  } catch {
    # keep waiting
  }
}

if ($ready) {
  Write-Host "[OK] Asset Manager is running (PID $($proc.Id)) at http://localhost:$port" -ForegroundColor Green
  Write-Host "     Logs: $OutLog" -ForegroundColor DarkGray
  if ($OpenBrowser) {
    Start-Process "http://localhost:$port"
  }
} else {
  Write-Host "[WARN] Server started (PID $($proc.Id)) but /api/healthz did not respond within 15s. Check $ErrLog." -ForegroundColor Yellow
}
