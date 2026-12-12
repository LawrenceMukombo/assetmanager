<#
.SYNOPSIS
  Removes the Asset Manager Windows Scheduled Task registered by register-windows-service.ps1.
#>
[CmdletBinding()]
param(
  [string]$TaskName = "AssetManagerLocalhostServer"
)

$ErrorActionPreference = "Stop"

$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host "[OK] Removed Windows Scheduled Task '$TaskName'." -ForegroundColor Green
} else {
  Write-Host "[INFO] Scheduled Task '$TaskName' was not found." -ForegroundColor Yellow
}
