# Durable standalone launcher for spell.favet.net (127.0.0.1:8045).
# Invoked hidden via C:\Users\justi\Documents\Projects\_shared\run_hidden_ps.vbs
# by the "Spellmate Server" Windows Scheduled Task.
$ErrorActionPreference = 'Stop'

$AppDir = $PSScriptRoot
$EntryJs = Join-Path $AppDir 'dist-server\server\index.js'
$DistHtml = Join-Path $AppDir 'dist\index.html'
$LogFile = Join-Path $AppDir 'server.log'
$MaxLogBytes = 5MB

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$NodeExe = if ($nodeCmd) { $nodeCmd.Source } elseif (Test-Path 'C:\Program Files\nodejs\node.exe') { 'C:\Program Files\nodejs\node.exe' } else { throw 'node.exe not found' }
if (-not (Test-Path -LiteralPath $EntryJs)) { throw "Missing compiled server entry: $EntryJs" }
if (-not (Test-Path -LiteralPath $DistHtml)) { throw "Missing built frontend: $DistHtml" }

Set-Location -LiteralPath $AppDir

# Stop-ScheduledTask only kills wscript; clear any stale node instance running this exact entrypoint
# so a task start is always a clean restart on port 8045.
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($EntryJs) } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 300

# Rotate log if > 5 MB
if ((Test-Path -LiteralPath $LogFile) -and ((Get-Item -LiteralPath $LogFile).Length -gt $MaxLogBytes)) {
    Move-Item -LiteralPath $LogFile -Destination "$LogFile.old" -Force -ErrorAction SilentlyContinue
}

Add-Content -LiteralPath $LogFile -Value ("{0:yyyy-MM-dd HH:mm:ss} [start] launching {1} on 127.0.0.1:8045" -f (Get-Date), $NodeExe) -Encoding utf8

$env:HOST = '127.0.0.1'
$env:PORT = '8045'
$env:NODE_ENV = 'production'

# Node warnings/logs may write to stderr; avoid PowerShell 5.1 treating them as terminating errors
$ErrorActionPreference = 'Continue'
& $NodeExe $EntryJs *>> $LogFile
$code = $LASTEXITCODE
Add-Content -LiteralPath $LogFile -Value ("{0:yyyy-MM-dd HH:mm:ss} [exit] code={1}" -f (Get-Date), $code) -Encoding utf8
exit $code
