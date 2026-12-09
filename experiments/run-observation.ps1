# Runs one cache observation: a fixed multi-step Pi session on the fixture, inside the
# container, with usage-logger.ts loaded. Raw usage lands in experiments/raw/<RunName>.jsonl.
param(
    [Parameter(Mandatory)] [string] $RunName,
    [Parameter(Mandatory)] [string] $Model,
    [string] $Thinking = "low",
    [int] $SwitchAfterCall = -1,
    [string] $SwitchToModel = "",
    [string] $SwitchToThinking = ""
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$work = Join-Path $repo "sandbox\$RunName"
$rawOut = Join-Path $repo "experiments\raw\$RunName.jsonl"

if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null
Copy-Item (Join-Path $repo "experiments\fixture\inventory.py") $work

$prompt = @"
Do these steps strictly one at a time, with exactly one tool call per step, and do not combine steps:
1. Read inventory.py.
2. Run: wc -l inventory.py
3. Run: grep -c "def " inventory.py
4. Run: python3 -c "import inventory; print(inventory.restock_level_7(10, 3))"
5. Run: ls -la
6. Reply with the word DONE and nothing else.
"@

docker run --rm --env-file (Join-Path $repo ".env") `
    -e USAGE_LOG=/home/node/work/usage.jsonl `
    -e SWITCH_AFTER_CALL=$SwitchAfterCall `
    -e SWITCH_TO_MODEL=$SwitchToModel `
    -e SWITCH_TO_THINKING=$SwitchToThinking `
    -v "${work}:/home/node/work" `
    -v "$(Join-Path $repo 'experiments'):/ext:ro" `
    trp-pi:1.8.0 --no-session -e /ext/usage-logger.ts --model $Model --thinking $Thinking --print $prompt

Copy-Item (Join-Path $work "usage.jsonl") $rawOut
Write-Output "raw usage: $rawOut"
