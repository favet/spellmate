# Restart-on-failure watchdog + daily safe SQLite backup for spell.favet.net.
# Mirrors the house pattern (balatro.favet.net\watchdog.ps1):
# - One watchdog per port via named mutex.
# - Polls http://127.0.0.1:<Port>/api/health every 30s; restarts "Spellmate Server" after 3 consecutive failures.
# - Performs one safe VACUUM INTO backup per calendar day (retaining the last 7).
# Launch hidden via C:\Users\justi\Documents\Projects\_shared\run_hidden_ps.vbs
param(
    [int]$Port = 8045,
    [string]$TaskName = 'Spellmate Server',
    [string]$AppDir = $PSScriptRoot,
    [int]$Interval = 30,
    [int]$Failures = 3,
    [int]$Grace = 60,
    [int]$KeepBackups = 7
)

$ErrorActionPreference = 'Continue'
$LogFile = Join-Path $AppDir 'watchdog.log'
$MaxLogBytes = 2MB

function Log($msg) {
    if ((Test-Path -LiteralPath $LogFile) -and ((Get-Item -LiteralPath $LogFile).Length -gt $MaxLogBytes)) {
        Move-Item -LiteralPath $LogFile -Destination "$LogFile.old" -Force -ErrorAction SilentlyContinue
    }
    Add-Content -LiteralPath $LogFile -Value ("{0:yyyy-MM-dd HH:mm:ss} [{1}] {2}" -f (Get-Date), $Port, $msg) -Encoding utf8
}

$created = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\SpellmateWatchdog_$Port", [ref]$created)
if (-not $created) { exit 0 }

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$NodeExe = if ($nodeCmd) { $nodeCmd.Source } else { 'C:\Program Files\nodejs\node.exe' }
$EntryJs = Join-Path $AppDir 'dist-server\server\index.js'
$BackupScript = Join-Path $AppDir 'scripts\backup_db.mjs'
$BackupDir = Join-Path $AppDir 'data\backups'
$lastBackupDay = ''

function Test-Healthy {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 8 "http://127.0.0.1:$Port/api/health"
        return $r.StatusCode -eq 200
    } catch { return $false }
}

function Restart-Server {
    try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction Stop } catch { Log "stop task warn: $($_.Exception.Message)" }
    $procs = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.Contains($EntryJs) }
    foreach ($p in $procs) {
        Log "killing stale pid $($p.ProcessId)"
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Seconds 2
    try { Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop; Log "started task '$TaskName'" }
    catch { Log "start task failed: $($_.Exception.Message)" }
    $end = (Get-Date).AddSeconds($Grace)
    while ((Get-Date) -lt $end) {
        Start-Sleep -Seconds 3
        if (Test-Healthy) { Log 'server healthy after restart'; return }
    }
    Log "server still unhealthy ${Grace}s after restart"
}

function Invoke-DailyBackup {
    $today = (Get-Date).ToString('yyyy-MM-dd')
    if ($script:lastBackupDay -eq $today) { return }
    if (-not (Test-Path -LiteralPath $BackupScript)) { return }
    try {
        Push-Location -LiteralPath $AppDir
        $out = & $NodeExe $BackupScript 2>&1
        Pop-Location
        Log "daily backup ok: $out"
        if (Test-Path -LiteralPath $BackupDir) {
            Get-ChildItem -LiteralPath $BackupDir -Filter 'spellmate-*.db' |
                Sort-Object LastWriteTime -Descending |
                Select-Object -Skip $KeepBackups |
                Remove-Item -Force -ErrorAction SilentlyContinue
        }
        $script:lastBackupDay = $today
    } catch {
        try { Pop-Location } catch {}
        Log "daily backup error: $($_.Exception.Message)"
    }
}

Log "watchdog started (task '$TaskName', app $AppDir)"
$bad = 0
while ($true) {
    if (Test-Healthy) {
        if ($bad -gt 0) { Log "recovered after $bad failed check(s)" }
        $bad = 0
        Invoke-DailyBackup
    } else {
        $bad++
        Log "health check failed ($bad/$Failures)"
        if ($bad -ge $Failures) {
            Log 'restarting server'
            Restart-Server
            $bad = 0
        }
    }
    Start-Sleep -Seconds $Interval
}
