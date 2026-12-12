<#
.SYNOPSIS
  Turnkey Windows Localhost Server Installer for Asset Manager.
.DESCRIPTION
  Checks prerequisites (Node.js 20+, pnpm, PostgreSQL), initializes a local .env
  file if none exists (never overwrites an existing .env), installs workspace
  dependencies, applies additive database schema updates, and builds the
  production frontend + API server bundle ready to run on http://localhost:<PORT>.
#>
[CmdletBinding()]
param(
  [int]$Port = 5000,
  [string]$DbHost = "localhost",
  [int]$DbPort = 5432,
  [string]$DbName = "asset_manager",
  [string]$DbUser = "postgres",
  [string]$DbPassword = "",
  [ValidateSet("minimal", "demo", "none")]
  [string]$SeedMode = "minimal",
  [string]$AdminEmail = "admin@organization.local",
  [string]$AdminPassword = "",
  [switch]$SkipDbPush,
  [switch]$SkipInstall,
  [switch]$RegisterStartupTask,
  [switch]$StartNow
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $RepoRoot

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  Asset Manager — Windows Localhost Server Installer" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "Workspace: $RepoRoot"

# 1. Verify Node.js
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  throw "Node.js is not installed or not on PATH. Install Node.js 20+ LTS from https://nodejs.org/ and re-run this script."
}
$nodeVersion = (& node -v).Trim()
Write-Host "[OK] Node.js detected: $nodeVersion" -ForegroundColor Green

# 2. Verify pnpm
$pnpmCmd = Get-Command pnpm -ErrorAction SilentlyContinue
if (-not $pnpmCmd) {
  Write-Host "[!] pnpm not found. Attempting to enable via corepack..." -ForegroundColor Yellow
  & corepack enable
  $pnpmCmd = Get-Command pnpm -ErrorAction SilentlyContinue
  if (-not $pnpmCmd) {
    throw "pnpm is required. Run 'npm install -g pnpm' and re-run this script."
  }
}
$pnpmVersion = (& pnpm -v).Trim()
Write-Host "[OK] pnpm detected: v$pnpmVersion" -ForegroundColor Green

# 3. Check PostgreSQL TCP port reachability (informational)
$pgReachable = $false
try {
  $tcp = New-Object System.Net.Sockets.TcpClient
  $iar = $tcp.BeginConnect($DbHost, $DbPort, $null, $null)
  $wait = $iar.AsyncWaitHandle.WaitOne(2000, $false)
  if ($wait -and $tcp.Connected) {
    $pgReachable = $true
    $tcp.EndConnect($iar)
  }
  $tcp.Close()
} catch {
  $pgReachable = $false
}

if ($pgReachable) {
  Write-Host "[OK] PostgreSQL reachable at ${DbHost}:${DbPort}" -ForegroundColor Green
} else {
  Write-Host "[WARN] PostgreSQL was not detected on ${DbHost}:${DbPort}." -ForegroundColor Yellow
  Write-Host "       Install PostgreSQL 16 (e.g. 'winget install PostgreSQL.PostgreSQL.16')" -ForegroundColor Yellow
  Write-Host "       and create database '$DbName' before starting the server." -ForegroundColor Yellow
}

# 4. Create .env ONLY if missing (never overwrite existing configuration)
$EnvPath = Join-Path $RepoRoot ".env"
if (Test-Path $EnvPath) {
  Write-Host "[OK] Existing .env preserved at $EnvPath (not modified)." -ForegroundColor Green
} else {
  Write-Host "[*] Creating initial .env configuration..." -ForegroundColor Cyan

  if (-not $DbPassword) {
    $DbPassword = Read-Host "Enter PostgreSQL password for user '$DbUser' (leave blank if trust auth)"
  }
  if (-not $AdminPassword) {
    $AdminPassword = Read-Host "Enter initial Super Admin password (min 8 chars, default: Admin1234!)"
    if (-not $AdminPassword) { $AdminPassword = "Admin1234!" }
  }

  # Generate cryptographically strong 64-byte hex JWT secret
  $rngBytes = New-Object byte[] 48
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($rngBytes)
  $jwtSecret = [System.BitConverter]::ToString($rngBytes).Replace("-", "").ToLowerInvariant()

  $encodedPwd = [System.Uri]::EscapeDataString($DbPassword)
  $authSegment = if ($DbPassword) { "${DbUser}:${encodedPwd}" } else { $DbUser }
  $dbUrl = "postgresql://${authSegment}@${DbHost}:${DbPort}/${DbName}"

  $envContent = @"
NODE_ENV=production
HOST=127.0.0.1
PORT=$Port
APP_BASE_URL=http://localhost:$Port
DATABASE_URL=$dbUrl
JWT_SECRET=$jwtSecret
SEED_MODE=$SeedMode
INITIAL_ADMIN_NAME=System Administrator
INITIAL_ADMIN_EMAIL=$AdminEmail
INITIAL_ADMIN_PASSWORD=$AdminPassword
LOCAL_OBJECT_DIR=./data/objects
MAX_UPLOAD_SIZE=50mb
"@

  Set-Content -Path $EnvPath -Value $envContent -Encoding UTF8
  Write-Host "[OK] Created $EnvPath with generated JWT_SECRET." -ForegroundColor Green
}

# Load .env into current session for db:push and build steps
Get-Content $EnvPath | ForEach-Object {
  $line = $_.Trim()
  if ($line -and -not $line.StartsWith("#")) {
    $idx = $line.IndexOf("=")
    if ($idx -gt 0) {
      $k = $line.Substring(0, $idx).Trim()
      $v = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
      [System.Environment]::SetEnvironmentVariable($k, $v, "Process")
    }
  }
}

# 5. Ensure local data & logs directories exist
$dataDir = Join-Path $RepoRoot "data\objects\uploads"
$logsDir = Join-Path $RepoRoot "logs"
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
New-Item -ItemType Directory -Force -Path $logsDir | Out-Null

# 6. Install dependencies
if (-not $SkipInstall) {
  Write-Host "[*] Installing workspace dependencies..." -ForegroundColor Cyan
  $hasSh = [bool](Get-Command sh -ErrorAction SilentlyContinue)
  if ($hasSh) {
    & pnpm install
  } else {
    Write-Host "[INFO] POSIX 'sh' not on PATH — installing with --ignore-scripts to bypass root POSIX preinstall check." -ForegroundColor Yellow
    & pnpm install --ignore-scripts
  }
  if ($LASTEXITCODE -ne 0) { throw "pnpm install failed with exit code $LASTEXITCODE" }
}

# 7. Push additive Drizzle schema to PostgreSQL
if (-not $SkipDbPush) {
  if ($pgReachable) {
    Write-Host "[*] Applying additive database schema (drizzle-kit push)..." -ForegroundColor Cyan
    & pnpm --filter @workspace/db run push
    if ($LASTEXITCODE -ne 0) {
      Write-Host "[WARN] Database schema push returned exit code $LASTEXITCODE. Ensure database '$DbName' exists and credentials in .env are valid." -ForegroundColor Yellow
    } else {
      Write-Host "[OK] Database schema synchronized." -ForegroundColor Green
    }
  } else {
    Write-Host "[SKIP] Skipping database schema push because PostgreSQL is not reachable yet." -ForegroundColor Yellow
  }
}

# 8. Build frontend + API server bundle
Write-Host "[*] Building web application and API server..." -ForegroundColor Cyan
& pnpm --filter @workspace/npams-web run build
if ($LASTEXITCODE -ne 0) { throw "Frontend build failed with exit code $LASTEXITCODE" }

& pnpm --filter @workspace/api-server run build
if ($LASTEXITCODE -ne 0) { throw "API server build failed with exit code $LASTEXITCODE" }

$serverEntry = Join-Path $RepoRoot "artifacts\api-server\dist\index.mjs"
$frontendEntry = Join-Path $RepoRoot "artifacts\api-server\dist\frontend\index.html"
if (-not (Test-Path $serverEntry)) { throw "Build verification failed: $serverEntry not found." }
if (-not (Test-Path $frontendEntry)) { throw "Build verification failed: $frontendEntry not found." }

Write-Host "[OK] Build verified: API server and bundled frontend are ready." -ForegroundColor Green

# 9. Optional Windows Startup Task registration
if ($RegisterStartupTask) {
  & (Join-Path $PSScriptRoot "register-windows-service.ps1")
}

Write-Host ""
Write-Host "Installation complete!" -ForegroundColor Green
Write-Host "  Start server: .\scripts\windows\start-localhost.ps1 -OpenBrowser" -ForegroundColor White
Write-Host "  Stop server:  .\scripts\windows\stop-localhost.ps1" -ForegroundColor White
Write-Host "  App URL:      http://localhost:$($env:PORT)" -ForegroundColor Cyan
Write-Host ""

if ($StartNow) {
  & (Join-Path $PSScriptRoot "start-localhost.ps1") -OpenBrowser
}
