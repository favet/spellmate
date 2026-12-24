# Registers (or updates) the "Spellmate Server" and "Spellmate Watchdog" Windows Scheduled Tasks
# using the exact house pattern (_shared\run_hidden_ps.vbs, AtLogOn, PT0S, RestartCount=3).
$ErrorActionPreference = 'Stop'

$AppDir = Split-Path -Parent $PSScriptRoot
$HiddenVbs = 'C:\Users\justi\Documents\Projects\_shared\run_hidden_ps.vbs'
if (-not (Test-Path -LiteralPath $HiddenVbs)) { throw "Missing shared launcher: $HiddenVbs" }

$ServerScript = Join-Path $AppDir 'start_server.ps1'
$WatchdogScript = Join-Path $AppDir 'watchdog.ps1'

$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -StartWhenAvailable

$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"

$serverAction = New-ScheduledTaskAction `
    -Execute 'wscript.exe' `
    -Argument "//B //NoLogo `"$HiddenVbs`" `"$ServerScript`"" `
    -WorkingDirectory $AppDir

$watchdogAction = New-ScheduledTaskAction `
    -Execute 'wscript.exe' `
    -Argument "//B //NoLogo `"$HiddenVbs`" `"$WatchdogScript`"" `
    -WorkingDirectory $AppDir

Register-ScheduledTask -TaskName 'Spellmate Server' -Action $serverAction -Trigger $trigger -Settings $settings -Force | Out-Null
Register-ScheduledTask -TaskName 'Spellmate Watchdog' -Action $watchdogAction -Trigger $trigger -Settings $settings -Force | Out-Null

Start-ScheduledTask -TaskName 'Spellmate Server'
Start-Sleep -Seconds 2
Start-ScheduledTask -TaskName 'Spellmate Watchdog'

Write-Host "Registered and started 'Spellmate Server' and 'Spellmate Watchdog'."
