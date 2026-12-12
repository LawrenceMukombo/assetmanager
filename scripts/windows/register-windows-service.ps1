<#
.SYNOPSIS
  Registers Asset Manager as a Windows Scheduled Task so it starts automatically on login/startup.
#>
[CmdletBinding()]
param(
  [string]$TaskName = "AssetManagerLocalhostServer"
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$StartScript = Join-Path $PSScriptRoot "start-localhost.ps1"

if (-not (Test-Path $StartScript)) {
  throw "Start script not found at $StartScript"
}

$action = New-ScheduledTaskAction `
  -Execute "powershell.exe" `
  -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$StartScript`"" `
  -WorkingDirectory $RepoRoot

$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit (New-TimeSpan -Days 0)

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Description "Starts the Asset Manager Windows localhost server automatically." `
  -Force | Out-Null

Write-Host "[OK] Registered Windows Scheduled Task '$TaskName'." -ForegroundColor Green
Write-Host "     To remove later: .\scripts\windows\unregister-windows-service.ps1" -ForegroundColor DarkGray
