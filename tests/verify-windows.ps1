# Run from a checkout on Windows, passing the extracted OpenGo directory.
[CmdletBinding(DefaultParameterSetName = 'Standard')]
param(
    [Parameter(Mandatory)][string]$App,
    [Parameter(ParameterSetName = 'Standard')][switch]$LongGame,
    [Parameter(ParameterSetName = 'Single', Mandatory)][ValidateRange(1, 10000000)][int]$LongGameVisits,
    [switch]$ForceFallback
)
$ErrorActionPreference = 'Stop'
$App = (Resolve-Path -LiteralPath $App).Path
$state = Join-Path ([IO.Path]::GetTempPath()) ("OpenGo test " + [guid]::NewGuid())
$priorPort = $env:OPENGO_DESKTOP_PORT
$priorState = $env:OPENGO_TEST_STATE_DIR
$priorFallback = $env:OPENGO_TEST_FORCE_FALLBACK
$log = Join-Path $state 'server.log'
$exe = Join-Path $App 'OpenGo.exe'
$runtime = Join-Path $App 'runtime\node.exe'
$resources = Join-Path $App 'resources'
$runner = Join-Path $PSScriptRoot 'review-runner.mjs'
$process = $null
$ready = $null

# The isolated profile is removed on failure too. Retain only known launcher
# messages, never a dump of server stderr or engine settings.
function Get-LauncherFailure([string]$Reason) {
    $patterns = @(
        '^Missing or empty (runtime\\node\.exe|resources\\desktop-server\.cjs)\.$'
        '^Cannot start runtime\\node\.exe \(Windows error \d+\)\.$'
        '^OPENGO_(MODULE_NOT_FOUND|INVALID_SERVER_MODULE|INVALID_SERVER_DEPENDENCY|INVALID_WEB_ASSETS|LISTEN_DENIED|LOOPBACK_UNAVAILABLE|PORTS_BUSY \d+ \d+)$'
        '^Local server (startup timed out|shutdown timed out|output closed before readiness|exited unexpectedly with code \d+|exited with code \d+ during shutdown)\.$'
    )
    $details = Get-Content -LiteralPath $log -Tail 32 -Encoding UTF8 -ErrorAction SilentlyContinue |
        Where-Object { $_ -cmatch ($patterns -join '|') } | Select-Object -Last 3
    if ($details) { return "$Reason $($details -join ' ')" }
    return $Reason
}

try {
    $env:OPENGO_DESKTOP_PORT = '0'
    $env:OPENGO_TEST_STATE_DIR = $state
    $env:OPENGO_TEST_FORCE_FALLBACK = if ($ForceFallback) { '1' } else { '0' }
    $process = Start-Process -FilePath $exe -ArgumentList '--test' -WindowStyle Hidden -PassThru
    $until = [DateTime]::UtcNow.AddSeconds(45)
    do {
        if ($process.HasExited) { throw (Get-LauncherFailure "Launcher exited early ($($process.ExitCode)).") }
        Start-Sleep -Milliseconds 200
        if (Test-Path -LiteralPath $log) {
            $ready = Get-Content -LiteralPath $log | Select-String '^OPENGO_READY (http://127\.0\.0\.1:\d+/)$' | Select-Object -First 1
        }
    } until ($ready -or [DateTime]::UtcNow -gt $until)
    if (!$ready) { throw (Get-LauncherFailure 'No ready message in the isolated profile.') }
    $origin = $ready.Matches[0].Groups[1].Value
    $page = Invoke-WebRequest -Uri $origin -UseBasicParsing -TimeoutSec 30
    if ($page.StatusCode -ne 200 -or !$page.Content.Contains('>Online play</button>')) {
        throw 'The launcher did not serve the Studio page.'
    }
    & $runtime $runner $origin $resources (Join-Path $App 'sample.sgf') 12 16
    if ($LASTEXITCODE -ne 0) { throw 'Sample review failed.' }
    $profile = Get-Content -LiteralPath (Join-Path $state 'engine/desktop-v1.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $status = Invoke-RestMethod -Uri ($origin + 'api/status') -TimeoutSec 15
    if ($status.engine -ne 'ready' -or $status.backend -ne $profile.backend) {
        throw 'The running engine does not match the installed profile.'
    }
    if ($ForceFallback) {
        $setupLog = Join-Path $state 'engine/setup-error.log'
        if ($profile.slot -ne 'fallback' -or $status.backend -ne 'eigen' -or
            !(Select-String -LiteralPath $setupLog -SimpleMatch 'missing-primary.exe' -Quiet)) {
            throw 'The missing primary engine did not trigger the packaged CPU fallback.'
        }
    }
    $targets = if ($LongGame) { 24, 125 } elseif ($LongGameVisits) { $LongGameVisits }
    foreach ($visits in $targets) {
        & $runtime $runner $origin $resources (Join-Path $PSScriptRoot 'long.sgf') $visits 200
        if ($LASTEXITCODE -ne 0) { throw "Long game review failed at $visits visits." }
    }
} finally {
    $env:OPENGO_DESKTOP_PORT = $priorPort
    $env:OPENGO_TEST_STATE_DIR = $priorState
    $env:OPENGO_TEST_FORCE_FALLBACK = $priorFallback
    try {
        if ($process) {
            $process.Refresh()
            $earlyExit = $process.HasExited
            if (!$earlyExit -and (!$process.CloseMainWindow() -or !$process.WaitForExit(15000))) {
                if (!$process.HasExited) {
                    $process.Kill()
                    $process.WaitForExit()
                }
                throw 'The launcher did not exit gracefully.'
            }
            $exitCode = $process.ExitCode
        }
    } finally {
        if ($process) { $process.Dispose() }
        if (Test-Path -LiteralPath $state) {
            Remove-Item -Recurse -Force -LiteralPath $state
        }
    }
}
if ($earlyExit) { throw "Launcher exited before Quit (code $exitCode)." }
if ($exitCode -ne 0) { throw "Launcher shutdown failed (code $exitCode)." }
$port = ([uri]$origin).Port
$listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
if ($listeners | Where-Object { $_.Port -eq $port -and $_.Address.Equals([ipaddress]::Loopback) }) {
    throw "The server is still listening on port $port after Quit."
}
Write-Output "Verified $($profile.slot) engine ($($profile.backend)) and clean shutdown on port $port."
