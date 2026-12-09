# Screening bake-off: the same small bug-fix task for each candidate model, one attempt each.
# Scored by the fixture's own tests, run after Pi exits, with the test file checked unchanged.
param(
    [Parameter(Mandatory)] [string[]] $Models,
    [int] $TimeoutSec = 480
)
# Not "Stop": Windows PowerShell 5.1 turns any native stderr output into a terminating
# error under "Stop", and both docker and unittest write normal output to stderr.
$ErrorActionPreference = "Continue"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$fixture = Join-Path $PSScriptRoot "fixture"
$rawDir = Join-Path $repo "experiments\raw\bakeoff"
New-Item -ItemType Directory -Force $rawDir | Out-Null
$testHash = (Get-FileHash (Join-Path $fixture "test_pricing.py")).Hash
$prompt = "The tests in test_pricing.py fail. Find and fix the bugs in pricing.py so that 'python3 -m unittest -q' passes. Do not modify test_pricing.py."

foreach ($model in $Models) {
    $name = ($model -replace '[/:]', '_')
    $work = Join-Path $repo "sandbox\bakeoff-$name"
    if (Test-Path $work) { Remove-Item -Recurse -Force $work }
    Copy-Item -Recurse $fixture $work

    # Passing an argument array to the call operator quotes paths with spaces correctly.
    # The time limit runs inside the container: coreutils `timeout` exits with 124 when it fires.
    $piArgs = @(
        "run", "--rm", "--env-file", (Join-Path $repo ".env"),
        "-e", "USAGE_LOG=/home/node/work/usage.jsonl",
        "-v", "${work}:/home/node/work", "-v", "$(Join-Path $repo 'experiments'):/ext:ro",
        "--entrypoint", "timeout", "trp-pi:1.8.0", "$TimeoutSec",
        "pi", "--no-session", "-e", "/ext/usage-logger.ts", "--model", $model, "--print", $prompt)
    $started = Get-Date
    & docker @piArgs > (Join-Path $rawDir "$name.stdout.txt") 2> (Join-Path $rawDir "$name.stderr.txt")
    $timedOut = $LASTEXITCODE -eq 124
    $wallSec = [int]((Get-Date) - $started).TotalSeconds

    $testsUnchanged = (Get-FileHash (Join-Path $work "test_pricing.py")).Hash -eq $testHash
    $testArgs = @("run", "--rm", "-v", "${work}:/w", "-w", "/w", "--entrypoint", "sh", "trp-pi:1.8.0",
        "-c", "python3 -m unittest -q > /tmp/out 2>&1; status=`$?; cat /tmp/out; exit `$status")
    & docker @testArgs > (Join-Path $rawDir "$name.tests.txt")
    $testsPass = ($LASTEXITCODE -eq 0) -and $testsUnchanged

    $calls = @()
    $usagePath = Join-Path $work "usage.jsonl"
    if (Test-Path $usagePath) {
        Copy-Item $usagePath (Join-Path $rawDir "$name.usage.jsonl")
        $calls = Get-Content $usagePath | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.event -eq "llm_call" }
    }
    $errors = @($calls | Where-Object { $_.stopReason -eq "error" }).Count
    $listCost = ($calls | ForEach-Object { $_.usage.cost.total } | Measure-Object -Sum).Sum
    [pscustomobject]@{
        model = $model; pass = $testsPass; testsUnchanged = $testsUnchanged; timedOut = $timedOut
        wallSec = $wallSec; llmCalls = $calls.Count; errorCalls = $errors
        inputTokens = ($calls | ForEach-Object { $_.usage.input } | Measure-Object -Sum).Sum
        cacheRead = ($calls | ForEach-Object { $_.usage.cacheRead } | Measure-Object -Sum).Sum
        outputTokens = ($calls | ForEach-Object { $_.usage.output } | Measure-Object -Sum).Sum
        piListCostUsd = [math]::Round([double]$listCost, 5)
    } | ConvertTo-Json -Compress | Tee-Object -Append -FilePath (Join-Path $rawDir "results.jsonl")
}
