# Results

Five held-out SWE-rebench tasks ([HELDOUT.md](HELDOUT.md)), one attempt per config, run on 2026-12-12 with router policy 0.2.0. Every number below comes from a file under `runs/`, produced by:

```bash
python scripts/make_results.py        # writes results.json and prints the two tables below
```

All costs are **list-price estimates**: both models ran on free tiers that bill $0, so reported tokens are priced at the paid list prices in [plugin/policy.json](plugin/policy.json). The run conditions and caps are in [KNOWN_GAPS.md](KNOWN_GAPS.md).

## Summary

| Config | Passed / total | Cost per passed task: uncached input / cached input / output (USD, list price) | Total cost (USD) | Cache hit rate | Median latency per call (s) | Median wall-clock per task (min) | LLM requests | Switches |
|---|---|---|---|---|---|---|---|---|
| A | 0 / 5 | n/a, no task passed | 0.2183 | 74.4% | 2.8 | 5.2 | 114 | 0 |
| B | 0 / 5 | n/a, no task passed | 0.0110 | 62.0% | 1.6 | 9.6 | 50 | 0 |
| Best | 1 / 5 | 0.1353 / 0.0432 / 0.0682 | 0.2466 | 73.9% | 1.9 | 5.5 | 132 | 5 |

- A: Pi pinned to `google/gemini-3.5-flash-lite`, 40 turns.
- B: Pi pinned to `openrouter/nvidia/nemotron-3.5-lightning:free`, 9 turns.
- Best: Pi with the router, 9 cheap and 31 strong requests.

Cost per passed task for Best is its **total** cost over all five tasks divided by the one task it passed.

## Per task

| Task | A | B | Best |
|---|---|---|---|
| nesquena__hermes-webui-330_interface | 0 (13 req) | 0 (10 req) | 0 (17 req) |
| pyinfra-dev__pyinfra-1679_interface | 0 (12 req) | 0 (10 req) | 0 (27 req) |
| copier-org__copier-2646 | 0 (36 req) | 0 (10 req) | 0 (36 req) |
| olofk__fusesoc-776_interface | 0 (29 req) | 0 (10 req) | **1** (28 req) |
| sigma67__ytmusicapi-909_interface | 0 (24 req) | 0 (10 req) | 0 (24 req) |

On fusesoc, Best passed all 15 tests. A passed 14 of 15 and B passed 0 of 15 (`verifier/test-stdout.txt` in each run).

## How each run ended

| Config | Ended on | Error responses |
|---|---|---|
| A | A provider error, all 5 runs | 28 of 114 requests: 20 Gemini 503 "high demand", 3 Gemini 429, 5 network timeouts |
| B | The 9-turn cap, all 5 runs | 2 of 50 requests: OpenRouter 502 |
| Best | A Gemini 429, all 5 runs (fusesoc after the fix was already in place) | 8 of 132 requests: 3 Gemini 503, 5 Gemini 429 |

- Every Gemini 429 was the free tier's **input tokens per minute** limit (250,000), not the daily limit.
- Pi does not retry it, because its retry rules treat any error text with "quota exceeded" or "billing" as permanent (pi-ai `utils/retry.ts`).
- No A or Best run stopped because the model decided it was done. See [FAILURES.md](FAILURES.md).

## Cost, A against Best

Best's total is higher than A's because A's runs ended earlier on provider errors, so A made fewer requests. Compared task by task:

| Task | A cost (req) | Best cost (req) | Best vs A |
|---|---|---|---|
| copier | 0.0575 (36) | 0.0523 (36) | −9.0% |
| ytmusicapi | 0.0442 (24) | 0.0374 (24) | −15.4% |
| fusesoc | 0.0810 (29) | 0.0476 (28) | −41.2% |
| hermes | 0.0219 (13) | 0.0387 (17) | +76.8% |
| pyinfra | 0.0138 (12) | 0.0707 (27) | +411.5% |

- On the three tasks where both made about the same number of requests, Best cost less.
- On hermes and pyinfra, A stopped early on 503s, so the two runs did different amounts of work and their costs do not compare.
- Per request over all tasks: A $0.00192, Best $0.00187.
- The router's own estimate of Best's tokens priced on the strong model is $0.3069 against $0.2466 measured. That is an estimate from the receipts, not a run.

## Where Best did worse than A

- **Total list cost:** Best spent $0.2466 against A's $0.2183, which is 13% more.
- **hermes:** Best cost 77% more, $0.0387 against $0.0219.
- **pyinfra:** Best cost 5.1 times as much, $0.0707 against $0.0138.
- **On those two tasks the work was not the same.** A stopped early on Gemini 503s after 13 and 12 requests, while Best kept going for 17 and 27.
- **Neither solved hermes or pyinfra,** so Best's extra spend there bought nothing measurable.

## Switch economics

Read from the `decision` and `usage` traces of the five Best runs, 124 calls with reported usage.

**Token estimates hold against reported usage:**

- Calls on the same model: median error 0.3%, and 107 of 114 within 5%.
- The first call on the new model after each switch: errors from −5.6% to +7.7% (copier −4.3%, hermes −5.6%, fusesoc −0.5%, pyinfra +7.3%, ytmusicapi +7.7%).
- Call 1 of each run, which adds the measured 1,638-token overhead for Pi's system prompt and tools: four within 5%, one at −22.5%.

**Dollar estimates hold for switches, and overstate staying:**

| Call type | Calls | Median estimated ÷ reported input cost |
|---|---|---|
| Switch to strong (cold) | 5 | 0.99 |
| Stay on strong | 74 | 1.52 |
| Stay on cheap | 45 | 1.81 |

The cause is in my estimator. It prices a warm call with one cache-hit share per model, which is the share over all calls so far, including cold ones. But warm calls hit the cache more: the median reported share per call was 0.82 on strong and 0.77 on cheap. So the cost of staying is overstated. This is listed in [KNOWN_GAPS.md](KNOWN_GAPS.md).

**When a switch pays, with these prices and the measured cache shares:**

- **Step down, strong to cheap:** it pays on its first call.
  - Staying warm on strong costs 0.30 − 0.27 × h dollars per million prefix tokens. At the measured h of 0.82 that is $0.079.
  - A cold first call on cheap costs $0.05.
  - So the switch is cheaper from the first call, as long as strong's cache share stays below 0.926.
  - No step down took effect in these runs (see below), so this is computed from the policy prices and measured shares, not observed.
- **Step up, cheap to strong:** it never pays in cost. The first strong call costs $0.30 per million prefix tokens, against about $0.019 to stay warm on cheap at h = 0.77, which is 15.6 times as much. A step up is a quality decision, and its price is what the router logs.

### Worked example: fusesoc, calls 9 and 10

Every value below is a field in [traces/olofk__fusesoc-776_interface.jsonl](traces/olofk__fusesoc-776_interface.jsonl). To print it with line numbers:

```
python scripts/show_decision.py traces/olofk__fusesoc-776_interface.jsonl 10
```

**Call 10, switch from cheap to strong** (decision on line 20, provider usage on line 22):

- Prefix: 11,200 tokens estimated (`estimate.prefixTokens`).
- Idle gap: 28 ms since the last cheap call (decision `ts` minus `state_before.lastCallAt`), against a 300 s cache TTL, so cheap was warm (`estimate.cacheWarm: true`).
- Write pricing: `cache_write` is $0 per million for both models (`plugin_loaded`, line 1), so writes add nothing to either side.
- Stay on cheap: $0.000271 (`estimate.stayUsd`). Switch to strong with a cold cache: $0.003360 (`estimate.switchUsd`, 11,200 × $0.30 per million). That is 12.4 times as much, and `paybackCalls` is null: it never pays back in cost.
- Why it switched anyway: the engine asked for strong, "same file edited 3+ times without passing tests". No policy rule changed that (`rules_fired: []`). This is the run that passed.
- Provider check (usage line 22): 11,261 prompt tokens reported, all uncached (`cacheRead: 0`), so the estimate was 0.5% low and the cold cache was real. Input cost $0.003378 actual against $0.003360 estimated, a ratio of 0.99.

**Call 9, stay on cheap** (decision on line 18, usage on line 19): 11,005 tokens estimated, 11,001 reported, of which 10,560 were cache reads. The stay estimate was $0.000284 against $0.000128 actual, a ratio of 2.23. This is the stay overstatement in the table above.

## What the router did

Read from `agent/router/traces.jsonl` in each Best run.

- **Every run switched once, at call 10, from cheap to strong.** In four runs the switch was the quota guard: the 9 cheap requests were used up (`quota_guard:cheap_exhausted`). In fusesoc the engine asked for strong on the same call ("same file edited 3+ times without passing tests"), so no policy rule had to change its answer.
- **The router never stepped back down.** `step_down` fired 23 times after tests passed. The quota guard overrode it 22 times, because the cheap budget was gone, and the no-switch rule overrode it once (`no_switch:too_soon`, one call after the switch). `step_down_blocked:not_quiet` fired 6 times.
- **Retry failover fired 3 times** (hermes, after Gemini 503s). Each time the quota guard sent the retry back to Gemini, because the cheap budget was gone.
- **No floor fired.** No task touched `payments/` or `auth/`.
- **Each switch paid a cold prefix.** At the four quota-guard switches the router estimated the next call at $0.0034 to $0.0122 on the strong model, against $0.0003 to $0.0012 to stay. It switched anyway, because staying was not allowed.

So in these runs Best behaved as "9 cheap calls, then the strong model". The cheap budget shaped the routing more than the step-up and step-down rules did.

## Context integrity

- 87 Gemini calls in Best ran after a switch from Nemotron. Every one had the signature marker added (`context_patch` in the traces), and none failed with the "missing thought_signature" 400 that broke my end-to-end run before the fix.
- The router's receipts and `make_results.py` read usage separately (router from Pi's `message_end`, the script from Pi's session files). For every Best run they agree on list cost to within $0.000001 and on cache hit rate exactly.

## What this does and does not show

See [CLAIMS.md](CLAIMS.md). In short: one task out of five is not evidence that the router solves more tasks. The run endings show that free-tier limits, not model ability, ended most A and Best runs.
