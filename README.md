# Model routing for Pi

A cost-aware model router for the [Pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) coding agent, built for TRP2 Week 1.

Before every LLM call, the router picks a cheap or a strong model. An engine suggests a model, and a readable policy file makes the final choice. Every switch is priced before it happens, because a switch loses the prompt cache. Every decision is written to a trace. The router is evaluated with Harbor on five held-out SWE-rebench tasks against two baselines pinned to one model.

## Repository

| Path | Contents |
|---|---|
| [plugin/](plugin/) | The router, a Pi extension. `router.ts` connects it to Pi. The logic is in `src/` |
| [plugin/policy.json](plugin/policy.json) | The policy: models, prices, floors, step up and down, no-switch, cost ceiling, quota |
| [harbor_agent/routed_pi.py](harbor_agent/routed_pi.py) | Harbor agent for config Best: Harbor's Pi agent with the router loaded |
| [harbor_agent/pinned_pi.py](harbor_agent/pinned_pi.py) | Harbor agent for config A: Harbor's Pi agent with a key-name fix for Gemini |
| [harbor_agent/local_pi.py](harbor_agent/local_pi.py) | Base for all three agents: installs Pi from a local bundle instead of the internet |
| [runs/](runs/) | Harbor output for A, B and Best on every held-out task. Failed setup attempts are in `runs/_infra_failures/` |
| [traces/](traces/) | The router's decision records from the five Best runs, one JSONL file per task |
| [RESULTS.md](RESULTS.md), [FAILURES.md](FAILURES.md), [CLAIMS.md](CLAIMS.md), [MEMO.md](MEMO.md) | Results, failures against predictions, claims with confidence, and a one-page memo |
| [scripts/run_heldout.sh](scripts/run_heldout.sh) | Runs B, A and Best on the held-out tasks |
| [scripts/make_results.py](scripts/make_results.py) | Builds the results tables from the run folders only |
| [scripts/check_no_keys.py](scripts/check_no_keys.py) | Fails if any API key value is in a file Git would commit |
| [scripts/show_decision.py](scripts/show_decision.py) | Prints one decision record next to the usage the provider reported, with line numbers |
| [HELDOUT.md](HELDOUT.md) | The five held-out task ids |
| [POLICY.md](POLICY.md) | Each rule, its setting, its trace name and its code. Changelog |
| [DESIGN.md](DESIGN.md) | Architecture, switch-cost model, context integrity, Harbor integration |
| [KNOWN_GAPS.md](KNOWN_GAPS.md) | What my results cannot show |
| [PREDICTIONS.md](PREDICTIONS.md) | Interim predictions of which failures would happen in my own runs |
| [evidence/](evidence/) | End-to-end Pi trace, a practice Harbor run, the plugin fingerprint |
| [experiments/](experiments/) | Observations O1 to O7 of Pi and the providers, with raw output |
| [interim/](interim/) | Sim Hours world and scenarios from the interim submission |

## Configs

| Config | Agent | Model | Cap |
|---|---|---|---|
| B | Harbor `pi` | `openrouter/nvidia/nemotron-3.5-lightning:free` | 9 turns |
| A | `PinnedPi` | `google/gemini-3.5-flash-lite` | 40 turns |
| Best | `RoutedPi` | `router/auto` (both models above) | 9 cheap + 31 strong requests |

The caps exist because of free-tier daily limits. See [KNOWN_GAPS.md](KNOWN_GAPS.md).

## Setup

Requirements: Docker, Harbor 0.28.0, and Node 22.6 or later for the unit tests (I used 24.14).

```powershell
docker build -t trp-pi:1.8.0 -f docker/pi.Dockerfile .   # Pi 1.8.0 in a container
bash scripts/build_pi_bundle.sh                           # Node + Pi bundle that the Harbor agents install from
Copy-Item .env.example .env                               # fill in free-tier keys with no billing attached
```

Pi has no permission prompts, and its extensions run with full access, so I only run Pi inside containers.

## Run

Unit tests (30):

```powershell
cd plugin
node --test --experimental-strip-types test/policy.test.ts test/context.test.ts test/subtask.test.ts
```

One task with the router:

```bash
PYTHONPATH=. harbor run -p <swe-rebench-leaderboard>/<task> --env-file .env \
  --agent harbor_agent.routed_pi:RoutedPi -m router/auto --ak version=1.8.0 \
  --ak budget_cheap=9 --ak budget_strong=31 -o runs
```

The router writes `traces.jsonl` and `receipt.json` under the trial's `agent/router/` folder. All held-out runs, then the tables:

```bash
HARBOR_DATASET_DIR=<swe-rebench-leaderboard> bash scripts/run_heldout.sh
python scripts/make_results.py
```

In an interactive Pi session, `/route` explains the last five decisions and `/route off` pins one model.

Check one decision against the provider's numbers:

```powershell
python scripts/show_decision.py traces/olofk__fusesoc-776_interface.jsonl 10
```

## Results

Held-out results are in [RESULTS.md](RESULTS.md), built by `scripts/make_results.py` from the run folders. All costs are list-price estimates, because both models ran on free tiers.

| Config | Passed | Total cost (USD, list price) | LLM requests | Switches |
|---|---|---|---|---|
| A | 0 / 5 | 0.2183 | 114 | 0 |
| B | 0 / 5 | 0.0110 | 50 | 0 |
| Best | 1 / 5 | 0.2466 | 132 | 5 |

- **Best cost 13% more than A in total.** On the three tasks where both made about the same number of requests, Best cost 9 to 41% less.
- **Every A and Best run ended on a free-tier provider error,** so these runs do not show a pass-rate difference.
- See [CLAIMS.md](CLAIMS.md) for what the results do and do not show.

## Versions

- Pi `@earendil-works/pi-coding-agent` 1.8.0
- Harbor 0.28.0, dataset `swe-rebench-leaderboard`
- Router policy 0.2.0 for all held-out runs (commit `873882c`), fingerprinted in [evidence/plugin-0.2.0.sha256](evidence/plugin-0.2.0.sha256)
- Router policy 0.3.0 in `plugin/` now. It adds sub-tasks, tested on practice fixtures only ([evidence/subtask-live/](evidence/subtask-live/))

## Credits

- `harbor_agent/` subclasses Harbor's own Pi agent (`harbor/agents/installed/pi.py`) and keeps its install, session capture and usage accounting.
- The `plan_then_build` engine follows the idea of Pi's example extension `jev-router.ts`: plan on a strong model, then build on a cheaper one.
- The Gemini signature fix uses Google's documented `skip_thought_signature_validator` marker.
