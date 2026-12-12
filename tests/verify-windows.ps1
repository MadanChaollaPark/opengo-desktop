# Run from a checkout on Windows, passing the extracted OpenGo directory.
param(
    [Parameter(Mandatory)][string]$App,
    [switch]$LongGame
)
$ErrorActionPreference = 'Stop'
$App = (Resolve-Path -LiteralPath $App).Path
$state = Join-Path ([IO.Path]::GetTempPath()) ("OpenGo test " + [guid]::NewGuid())
$priorPort = $env:OPENGO_DESKTOP_PORT
$priorState = $env:OPENGO_TEST_STATE_DIR
$env:OPENGO_DESKTOP_PORT = '0'
$env:OPENGO_TEST_STATE_DIR = $state
$log = Join-Path $state 'server.log'
$exe = Join-Path $App 'OpenGo.exe'
$runtime = Join-Path $App 'runtime\node.exe'
$resources = Join-Path $App 'resources'
$runner = Join-Path $PSScriptRoot 'review-runner.mjs'
try {
    $process = Start-Process -FilePath $exe -ArgumentList '--test' -PassThru
    $until = [DateTime]::UtcNow.AddSeconds(45)
    do {
        if ($process.HasExited) { throw "Launcher exited early ($($process.ExitCode))." }
        Start-Sleep -Milliseconds 200
        if (Test-Path -LiteralPath $log) {
            $ready = Get-Content -LiteralPath $log | Select-String '^OPENGO_READY (http://127\.0\.0\.1:\d+/)$' | Select-Object -First 1
        }
    } until ($ready -or [DateTime]::UtcNow -gt $until)
    if (!$ready) { throw 'No ready message in the isolated profile.' }
    $origin = $ready.Matches[0].Groups[1].Value
    & $runtime $runner $origin $resources (Join-Path $App 'sample.sgf') 12
    if ($LASTEXITCODE -ne 0) { throw 'Sample review failed.' }
    if ($LongGame) {
        foreach ($visits in 24,125) {
            & $runtime $runner $origin $resources (Join-Path $PSScriptRoot 'long.sgf') $visits
            if ($LASTEXITCODE -ne 0) { throw "Long game review failed at $visits visits." }
        }
    }
} finally {
    $env:OPENGO_DESKTOP_PORT = $priorPort
    $env:OPENGO_TEST_STATE_DIR = $priorState
    if ($process -and !$process.HasExited) {
        if (!$process.CloseMainWindow() -or !$process.WaitForExit(12000)) {
            $process.Kill()
            throw 'The launcher did not exit gracefully.'
        }
        if ($process.ExitCode -ne 0) { throw "Unexpected exit code $($process.ExitCode)." }
    }
    if (Test-Path -LiteralPath $state) { Remove-Item -Recurse -Force -LiteralPath $state }
}
