#!/usr/bin/env bash
# Runs configs B, A and Best on every held-out task, one run at a time, into runs/.
#
# Free tiers cap requests per account per day (OpenRouter 50 for :free models, Gemini 3.5
# Flash-Lite 500), so each config uses its own key file and each run has a request cap.
# A and Best get the same total cap, so their costs compare fairly.
#   B    : Pi pinned to the cheap model,  9 turns          (key file: .env.B)
#   A    : Pi pinned to the strong model, 40 turns         (key file: .env.A, agent PinnedPi)
#   Best : Pi + router, 9 cheap + 31 strong requests       (key file: .env.Best)
#
# Reruns: a run is rerun (up to 3 attempts) only if it ended with an error before any model was
# called (infrastructure: Docker down, a download failing during Pi's install, a build timeout).
# Each failed attempt is kept under runs/_infra_failures/ so every rerun is on record. A run that
# reached a model is never rerun, whatever its result.
#
# Usage: HARBOR_DATASET_DIR=<swe-rebench-leaderboard folder> scripts/run_heldout.sh [task ...]
set -uo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
DATASET="${HARBOR_DATASET_DIR:?set HARBOR_DATASET_DIR to the local swe-rebench-leaderboard folder}"
CHEAP="openrouter/nvidia/nemotron-3.5-lightning:free"
STRONG="google/gemini-3.5-flash-lite"

TASKS=("$@")
if [ ${#TASKS[@]} -eq 0 ]; then
  TASKS=(copier-org__copier-2646 nesquena__hermes-webui-330_interface pyinfra-dev__pyinfra-1679_interface
         olofk__fusesoc-776_interface sigma67__ytmusicapi-909_interface)
fi

COMMON=(--ak version=1.8.0 --override-memory-mb 2560
        --environment-build-timeout-multiplier 3 --agent-setup-timeout-multiplier 5
        --max-retries 2 --retry-include AgentSetupTimeoutError --retry-include EnvironmentStartTimeoutError
        --no-delete -o "$REPO/runs" -y)

base_image() { head -1 "$DATASET/$1/environment/Dockerfile" | awk '{print $2}'; }

# Prints "done", "infra" (error before any model call) or "none" for a run folder.
run_state() {
  python - "$1" <<'EOF'
import json, sys
from pathlib import Path
job = Path(sys.argv[1])
trials = [p for p in job.iterdir() if p.is_dir()] if job.is_dir() else []
if len(trials) != 1 or not (trials[0] / "result.json").exists():
    print("none"); sys.exit()
result = json.loads((trials[0] / "result.json").read_text(encoding="utf-8"))
if result.get("finished_at") is None:
    print("none"); sys.exit()
called_model = any('"role":"assistant"' in s.read_text(encoding="utf-8")
                   for s in (trials[0] / "agent" / "pi" / "sessions").glob("*.jsonl"))
print("infra" if result.get("exception_info") and not called_model else "done")
EOF
}

run() {  # run <config> <task> <harbor args...>
  local config="$1" task="$2"; shift 2
  local job="$REPO/runs/$config-$task" state attempt
  state="$(run_state "$job")"
  if [ "$state" = "done" ]; then
    echo "[$(date -u +%FT%TZ)] skip  $config $task (finished)"; return
  fi
  if [ ! -f "$REPO/.env.$config" ]; then
    echo "[$(date -u +%FT%TZ)] skip  $config $task (no key file .env.$config yet)"; return
  fi
  for attempt in 1 2 3; do
    if [ -d "$job" ]; then
      mkdir -p "$REPO/runs/_infra_failures"
      mv "$job" "$REPO/runs/_infra_failures/$config-$task-$(date -u +%Y%m%dT%H%M%SZ)"
      echo "[$(date -u +%FT%TZ)] rerun $config $task (previous attempt: $state, kept in runs/_infra_failures)"
    fi
    echo "[$(date -u +%FT%TZ)] start $config $task (attempt $attempt)"
    PYTHONPATH="$REPO" harbor run -p "$DATASET/$task" --job-name "$config-$task" \
      --env-file "$REPO/.env.$config" "${COMMON[@]}" "$@" > "$REPO/runs/$config-$task.console.log" 2>&1
    state="$(run_state "$job")"
    echo "[$(date -u +%FT%TZ)] end   $config $task (state $state)"
    [ "$state" = "done" ] && return
  done
}

mkdir -p "$REPO/runs"
for task in "${TASKS[@]}"; do
  # Download this task's image on its own first. A big download running next to Pi's install
  # starved the install's downloads on this connection (both setup failures in pass 1 happened
  # while the next image was downloading).
  docker pull -q "$(base_image "$task")" > /dev/null 2>&1

  # All three agents install Pi from the local bundle (harbor_agent/local_pi.py), not the internet.
  # A's PinnedPi also passes GEMINI_API_KEY under the name Pi reads (see harbor_agent/pinned_pi.py).
  run B    "$task" --agent harbor_agent.local_pi:LocalPi -m "$CHEAP"  --ak max_turns=9
  run A    "$task" --agent harbor_agent.pinned_pi:PinnedPi -m "$STRONG" --ak max_turns=40
  run Best "$task" --agent harbor_agent.routed_pi:RoutedPi -m router/auto --ak budget_cheap=9 --ak budget_strong=31

  # Disk is tight (about 4.6 GB per task image): free this task's images once all three runs finished.
  if [ "$(run_state "$REPO/runs/B-$task")" = "done" ] && [ "$(run_state "$REPO/runs/A-$task")" = "done" ] \
     && [ "$(run_state "$REPO/runs/Best-$task")" = "done" ]; then
    # Harbor tags one built image per trial, named <task>__<trial>__env-main.
    docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -i "^${task}__" | xargs -r docker image rm -f > /dev/null 2>&1
    docker image rm -f "$(base_image "$task")" > /dev/null 2>&1
  fi
done
echo "[$(date -u +%FT%TZ)] all done"
