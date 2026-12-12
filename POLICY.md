# Routing policy

The policy is one file, [plugin/policy.json](plugin/policy.json). The code that applies it is `decide()` in [plugin/src/policy.ts](plugin/src/policy.ts). An engine only suggests a tier. The policy makes the final choice, and every rule that changes the answer writes its name into `rules_fired` in the decision trace.

Held-out runs use version **0.2.0** (commit `873882c`). It was frozen before the first held-out Best run. The SHA-256 of every plugin file is in [evidence/plugin-0.2.0.sha256](evidence/plugin-0.2.0.sha256). The current `plugin/` is 0.3.0, which adds sub-tasks (see the changelog). The rules below are the same in both versions.

## Models

| Tier | Model | Thinking | List price per Mtok (input / output / cache read) |
|---|---|---|---|
| cheap | `openrouter/nvidia/nemotron-3.5-lightning:free` | medium | 0.05 / 0.16 / 0.01 |
| strong | `google/gemini-3.5-flash-lite` | medium | 0.30 / 2.50 / 0.03 |

The strong model costs 6 times the cheap model's input price and about 16 times its output price. Both run on free tiers that bill $0, so every dollar figure in this repository is a list-price estimate. The price source for each model is recorded in `policy.json`.

## Rules, in the order they run

| # | Rule | Setting in policy.json | Trace name | Code |
|---|---|---|---|---|
| 1 | Off switch. Routing disabled, or pinned with `/route off` | `enabled` | `routing_off` | policy.ts:66 |
| 2 | Retry failover. A retry after a provider error goes to the other provider | `retry_failover.on_errors`: 429, 503, overloaded, high demand | `retry_failover` | policy.ts:79 |
| 3 | Engine suggestion | `engine`: `session_rules` | (in `engine.output`) | engines.ts |
| 4 | Step up to strong on any run signal | `step_up`: 2 failed commands in the last 3, failing tests after an edit, same file edited 3 times | `step_up:<signal>` | policy.ts:90 |
| 5 | Step down to cheap only if the last tests passed, the last 5 calls were quiet, and the switch pays back in 5 calls or the cache is cold anyway | `step_down` | `step_down`, or `step_down_blocked:<why>` | policy.ts:101 |
| 6 | No-switch. At least 5 calls between switches, unless the cache is already cold | `no_switch` | `no_switch:too_soon` | policy.ts:120 |
| 7 | Cost ceiling. After $0.50 list cost in a task, use cheap | `cost_ceiling_per_task_usd` | `cost_ceiling` | policy.ts:129 |
| 8 | Quota guard. A tier with no request budget left gets no more requests. Move to the other tier | `request_budget`, overridden per run | `quota_guard:<tier>_exhausted` | policy.ts:136 |
| 9 | Floors. Work that touches `payments/` or `auth/` gets strong | `floors` | `floor:<path>` | policy.ts:142 |
| 10 | Stop. If the tier still chosen has no budget left, stop the run instead of breaking a floor or the quota | | `quota_guard:stop` | policy.ts:149 |

Why this order:

- **Floors run last.** Nothing before them can push a call below a floor. A floor matches file paths the agent has touched and the task text. Text in a task can only raise the tier, which costs money but never lowers quality on sensitive code.
- **The quota guard runs before floors, and the stop check runs after them.** The guard may move work to the other model to save quota. It may never move work below a floor. If the floor needs a model with no budget left, the run stops.
- **Step down is harder than step up.** A wrong step up costs money. A wrong step down can cost the task. So stepping down needs three conditions, and stepping up needs one.
- **No-switch waits only while the cache is warm.** A switch costs one cold prefix. When the cache is cold anyway (first call, after compaction, after a pause past the TTL), switching costs nothing extra, so the wait is skipped.

## Engines

Both engines implement `suggest(features, currentTier) -> { tier, confidence, reason }` and neither calls an LLM. See [plugin/src/engines.ts](plugin/src/engines.ts).

- **`session_rules`** (used in held-out runs). Failing tests after an edit, 2 or more recent failed commands, or 3 or more edits to one file suggest strong. Passing tests suggest cheap. Otherwise it keeps the current tier.
- **`plan_then_build`**. Strong until the first edit, then cheap. The idea follows Pi's example `jev-router.ts`, without its LLM classifier.

## Signals

[plugin/src/signals.ts](plugin/src/signals.ts) reads the conversation that Pi passes to `route()`:

- failed commands in the last N tool results
- test runs that fail after an edit, and whether the last test run passed
- edits per file, and the number of edits so far
- the paths touched, for floors
- the prefix size in tokens

A failing test run before the first edit does not count as a failed command. The agent runs the tests first to see the bug, so that failure is expected.

## Per-run settings

The Harbor agent writes `run-config.json` next to the plugin. It holds the trace folder and this run's `request_budget`, which overrides the `null` (no limit) in `policy.json`. Held-out Best runs use 9 cheap and 31 strong requests. Config A gets the same total of 40 model turns, so the two compare at an equal cap.

## Changelog

**0.1.0.** First version, tuned on practice tasks only.
- Strong model: `google/gemini-4-hydrogen`, list price 1.50 / 7.50 / 0.075.

**0.2.0** (frozen for held-out runs). Every change came from a practice task or an end-to-end Pi run, never from a held-out task.
- Strong model changed to `gemini-3.5-flash-lite`. The free tier allows 500 requests a day against 20 for Gemini 4 Hydrogen, which was too few for the held-out runs.
- Added `request_budget` and the quota guard (rules 8 and 10). Free tiers count failed requests, so the router counts every request, retries included.
- Added `first_call_overhead_tokens` (1,638). On the first call, `route()` does not see Pi's system prompt and tool definitions. In an end-to-end run the first estimate was 43 tokens against 1,681 reported.
- Added `latency_target_ms_per_call` (60,000). Latency is measured and reported. It is not routed on.
- Signals: test runs before the first edit no longer count as failed commands.
- Router: before a Gemini request, tool calls written by another model get Google's `skip_thought_signature_validator` marker. See [DESIGN.md](DESIGN.md).

**0.3.0** (current `plugin/`, added after all held-out runs finished, and not used in any of them). The held-out runs used 0.2.0, which is commit `873882c`.
- Adds a `subtask` tool (`subtask` in policy.json: on, default tier cheap, at most 12 turns). Code: `src/subtask.ts`, `router.ts`, `subtask-limit.ts`.
- A sub-task's tier is chosen in this order: the policy default (`subtask_default`), then the quota guard (`quota_guard:<tier>_exhausted`), then floors on the spec's files and goal (`floor:<path>`). If the chosen tier has no budget left, the tool refuses (`subtask_refused`).
- The child Pi gets at most the smaller of `max_turns` and the tier's remaining budget. `subtask-limit.ts` stops it in `turn_start`, before the request is sent.
- Tested live on practice fixtures only. See [evidence/subtask-live/](evidence/subtask-live/).
