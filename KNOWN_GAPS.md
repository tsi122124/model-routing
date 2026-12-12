# Known gaps

These are the limits on what my results can show. I list them so that no claim in [CLAIMS.md](CLAIMS.md) or [RESULTS.md](RESULTS.md) reads stronger than the evidence.

## Evaluation size

- **5 held-out tasks, 1 attempt per config.** One task is 20 percentage points of pass rate. I make no claim that one config passes more tasks than another.
- **Run caps.** Every config runs under a cap, so a failed task may have run out of turns rather than out of ability.
  - B: 9 model turns
  - A: 40 model turns
  - Best: 9 cheap and 31 strong requests
  - A and Best have the same total of 40, so their costs compare at equal caps.
  - B is capped lower because one OpenRouter free account allows 50 requests a day. B's results understate what the cheap model can do with more turns.
- **The cap mechanisms differ.** A and B are capped by Harbor's `max_turns` helper, which adds a turn budget to the system prompt. Best is capped by my quota guard, which counts requests and stops the run when the budget is used. The two do not count exactly the same thing.

## Cost figures

- **All dollar figures are list-price estimates.** Both models ran on free tiers that bill $0. I price the reported tokens at the paid list price recorded in [plugin/policy.json](plugin/policy.json).
- **"Cost if pinned to strong" in the receipt is an estimate**, not a measured run. It prices the same tokens on the strong model. A real strong-only run would make different calls.
- **Cache TTL of 300 seconds is an assumption.** I did not measure either provider's cache lifetime.
- **The estimator overstates the cost of staying on a model.**
  - It prices a warm call with one cache-hit share per model, averaged over every call so far, cold ones included.
  - Warm calls hit the cache more, so staying was overstated by a median 1.52 times on strong and 1.81 times on cheap. Switch estimates were accurate, at 0.99.
  - The effect: staying looks more expensive than it is, which can tip close decisions toward switching.
  - The fix is a hit share measured on warm calls only.
- **Cache behaviour differed between runs.** The cheap model reported no cache reads in my practice run (0 on 3 calls), but in the held-out B runs it reported a 62% cache hit rate. I did not find out why.
- **Token estimates across providers.**
  - In the practice run, the first Gemini call after a switch was estimated at 6,092 tokens, and Gemini reported 4,554.
  - In the held-out runs, the first call after each switch was within −5.6% to +7.7%.
  - Same-model calls had a median error of 0.3%.
- **The trace logs the estimate for the chosen model only.** When a later rule overrides a step down (the quota guard did 22 times), the estimate that justified the step down is not in the trace. Those `step_down` lines show `paybackCalls: null`, the value for staying.

## Model pool

- **The strong model is Gemini 3.5 Flash-Lite, not a frontier model.** Gemini 4 Hydrogen allows 20 free requests a day, too few for the held-out runs. Flash-Lite is 6 times the cheap model's input price, so the pool still has a real price gap. A larger gap would give routing more to save.
- **Free-tier errors ended every A and Best run.**
  - A got 28 error responses in 114 requests, and Best got 8 in 132.
  - Gemini returned 503 "high demand", network timeouts, and 429 for its 250,000 input tokens per minute limit.
  - Pi retries 3 times with 2, 4 and 8 second waits. It does not retry the 429 at all, because the message contains "billing" and "Quota exceeded".
  - So no A or Best run ended because the agent finished. The pass rates show what each config did before a provider error, not what it can do.
- **My router has no tokens-per-minute pacing.** The quota guard counts requests per run. It could not slow down to stay under Gemini's per-minute token limit.
- **The cheap budget turned off retry failover and step down.**
  - Best used its 9 cheap requests by call 9 in every run.
  - After that, `retry_failover` (3 times) and `step_down` (22 times) were overridden by the quota guard.
  - Best ran as "9 cheap calls, then strong", so these runs did not test the step-down rules.

## Keys and quota

- **Keys from three accounts.** Config A and B used my own keys. Best used one friend's OpenRouter and Gemini keys, with their permission, because one account's daily limits could not cover all 15 runs. The keys live only in gitignored `.env.*` files, and [scripts/check_no_keys.py](scripts/check_no_keys.py) checks that no key value is in any file Git would commit. The friends' keys will be deleted after the runs.
- **The quota guard counts per run, not per account per day.** Two runs on one key do not share a counter. I sized each run's cap by hand so the daily totals fit.

## Infrastructure reruns

A run is rerun only if it errored **and** no model was called, for example a Docker build or Pi install timeout. Those attempts are moved to `runs/_infra_failures/`, and every attempt is listed in [runs-progress.log](runs-progress.log). A run that called a model is never rerun, whatever its result.

Config A's early attempts all failed before any request. Harbor renamed the Gemini key to a name Pi does not read. I changed A's agent to `PinnedPi`, which passes the key under the right name and changes nothing else. The router, the policy and configs B and Best were not changed. The reason is recorded in the run log at 2026-12-12T09:32:35Z.

Pi's online install (nvm, Node, npm) also kept failing with network errors before any model call. From pass 4, all three agents install Pi 1.8.0 and Node 22 from a local bundle, through [harbor_agent/local_pi.py](harbor_agent/local_pi.py) and [scripts/build_pi_bundle.sh](scripts/build_pi_bundle.sh). It changes the install only. The bundle has Node v22.23.5. B copier finished in pass 2, before this change, with Node v22.24.0 from the online install. Every other run used the bundle.

## Router behaviour I did not measure

- **Quality effect of the signature marker.** Google calls `skip_thought_signature_validator` a last resort that may lower quality. I measured that it stops the 400 error, not what it does to answers.
- **Thinking level is fixed per tier.** I did not route on thinking level. O4 suggests changing it costs the cache on Gemini, but that is one sample.
- **Latency is reported, not routed on.** The policy has a 60-second target per call. The receipt counts calls over it.
- **Floors match path strings.** A floor fires when a touched path or the task text contains `payments/` or `auth/`. Sensitive code under another name is not protected. This is the mechanism behind my scenario S3.
- **Floors were not exercised by the held-out tasks.** None touched a floor path, so floors are covered by unit tests only.
- **Retry settings were Pi's defaults.** I did not tune Pi's retry count or backoff for any config.

## Sub-tasks (level 2)

- **Not in the held-out runs.** The `subtask` tool (policy 0.3.0) was added to `plugin/` after all held-out runs finished, because the plugin was frozen at 0.2.0 before the first Best run. No held-out result uses sub-tasks.
- **Tested on two small practice fixtures only**, not on SWE-rebench tasks. See [evidence/subtask-live/](evidence/subtask-live/).
  - A sub-task ran on the cheap model with only its spec and fixed a bug.
  - A sub-task touching `auth/` was sent to the strong model by the floor.
  - Whether sub-tasks lower cost on real tasks is not measured.
  - In those tests the parent started on the strong model, a test setting.
- **The live test found a bug, now fixed.** The child limit counted an aborted, zero-token message as a request, so `requests_sent` went one over budget (cheap 5 of 4). After the fix, a child capped at 3 made 3 requests and the run stopped at 6 of 6.
- **No shared limiter.** A sub-task's requests count against the parent's budget, but not against other runs on the same key. That is the failure in my scenario S2.
- **The parent agent decides when to delegate.** Nothing in the policy makes it use sub-tasks. In the tests I asked for one in the prompt.

## Harbor's turn cap

Harbor's `max_turns` helper aborts in `turn_end`, so one more turn starts. Every B run made 9 requests and ended with a 10th, `aborted` message with 0 input and 0 output tokens. `make_results.py` counts it, so B shows 10 requests per task. A's runs all ended on provider errors before their cap.
