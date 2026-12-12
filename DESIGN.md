# Design

## Shape

```
Harbor ── RoutedPi (harbor_agent/routed_pi.py)
            │ uploads plugin/ + run-config.json (trace dir, request budget)
            │ passes OPENROUTER_API_KEY, GEMINI_API_KEY as env vars
            ▼
Pi 1.8.0 --model router/auto --extension plugin/router.ts
   route(request)            signals → engine.suggest → policy.decide → real model + thinking level
   before_provider_request   Gemini payloads: mark tool calls written by another model
   message_end               reported usage, list cost, latency → traces.jsonl
   session_compact           cache marked cold
   agent_settled             receipt.json
```

`router.ts` only wires things to Pi. The logic is in plain functions with no Pi dependency (`policy.ts`, `engines.ts`, `estimator.ts`, `signals.ts`, `context.ts`, `subtask.ts`), and those are what the 30 unit tests cover.

## Engines and the policy

An engine is `suggest(features, currentTier) -> { tier, confidence, reason }`. Two exist, `session_rules` and `plan_then_build`, and neither calls a model. The engine is chosen by name in `policy.json`. The policy runs after the engine and can overrule it. Floors run last. See [POLICY.md](POLICY.md) for each rule, its code and its trace name.

I kept engines rule-based on purpose. An LLM classifier would add a request per decision, which costs money and free-tier quota, and its decisions would be harder to explain in a trace.

## Routing levels and the context each one gets

- **Per call** (held-out runs). `route()` runs before every request. It sees Pi's full message list and the router state from the previous call. The chosen model receives the full conversation, so nothing is lost except what a switch loses (below).
- **Per sub-task** (policy 0.3.0, added after the held-out runs and tested on practice fixtures only).
  - The main agent calls a `subtask` tool.
  - The child Pi process receives only a written spec: goal, files, what was tried, constraints and a done-when test. It cannot see the parent conversation. In the live test the spec was about 130 tokens.
  - This is the one place a switch is free, because the child starts with an empty cache anyway.
  - The child's tier comes from the policy default, the quota guard, then floors on the spec's files.
  - Its requests and usage count in the parent's budget and receipt.
  - It is capped at the smaller of `max_turns` and the remaining budget. The cap stops the child in `turn_start`, before a request is sent.
  - Stopping in `turn_end`, as Harbor's max-turns helper does, lets one more turn start. That shows up as an aborted message with zero tokens: in my B runs, a 9-turn cap gave 10 messages.
- **Thinking level** is fixed per tier (medium). I did not route on it, because O4 showed that changing only the thinking level on Gemini also lost the cache once.

## Switch-cost model

[plugin/src/estimator.ts](plugin/src/estimator.ts) prices both options before every decision:

```
cold prefix  = tokens × (input + cache_write)
warm prefix  = tokens × (h × cache_read + (1 − h) × input)        h = observed cache-hit share
stay         = prefix on the current model, warm or cold
switch       = prefix on the target model, always cold
payback      = (switch − stay) ÷ (warm cost on current − warm cost on target)
```

- **h is observed, not assumed.** It starts from a prior in `policy.json` (0.3 cheap, 0.6 strong) and moves to the share the provider actually reported. O5 showed Gemini caches only part of the prefix, so assuming 100% would overstate savings.
- **Warm** means the last reported call ran on the same model, within its cache TTL, with no compaction since. The TTL is 300 seconds for both models. That is an assumption I did not measure.
- **Prefix tokens** come from the last reported prompt plus an estimate of what was added since. Call 1 has no report, so it adds a measured 1,638-token overhead for Pi's system prompt and tools.
- **Accuracy.** In the end-to-end Pi run the estimate was 1,812 vs 1,822 reported on call 2 and 6,096 vs 6,118 on call 5 ([evidence/e2e-pi-run-traces.jsonl](evidence/e2e-pi-run-traces.jsonl)). It is worse across providers. On the practice run's first Gemini call I estimated 6,092 and Gemini reported 4,554, because the estimate was carried over from Nemotron's token count.

## What a switch loses

1. **The prompt cache.** O3: the first call after a switch read 0 cached tokens (13,322 uncached), and the next call read 12,672 from cache.
2. **The old model's thinking.** Pi passes another model's thinking blocks on as plain text.
3. **Thought signatures.** Pi drops another model's signatures, which is correct because they are invalid for the new model.
4. **Token counts.** Each provider tokenizes differently, so the stay vs switch comparison carries the error shown above.

## Context integrity: the Gemini signature break

In my end-to-end run, switching from Nemotron to Gemini mid-task failed with a Gemini 400 about a missing `thought_signature`. I read Pi's source (`pi-ai` `google-shared.js`). Pi drops the foreign signatures, then sends the earlier tool calls with no signature at all. Gemini 3 and later reject that in the current turn.

Google documents a marker for exactly this case, `skip_thought_signature_validator`, for history that did not come from Gemini. [plugin/src/context.ts](plugin/src/context.ts) adds it in `before_provider_request`, only on the first tool call of each model step that has no signature. Steps Gemini wrote itself keep their real signature.

Evidence: in the practice Harbor run, call 4 switched to Gemini and succeeded, and the trace logged `context_patch` with `patched_steps: 3`. Google calls this marker a last resort that may reduce quality. I did not measure that.

## Compaction as a cache reset

Compaction rewrites the prefix, so the next call misses the cache on any model. The router traces `compaction` and marks the cache cold. A cold cache removes the reason not to switch: the no-switch wait is skipped, and a step down only needs passing tests and a quiet stretch.

## Mid-run model change

O2: a `setModel()` from a `turn_end` handler took effect on the very next request in Pi 1.8.0. The router uses `registerVirtualModel` with `route()` instead, which Pi calls before every request, including retries (`reason: "retry"` with the failed message). That is what makes retry failover possible.

## Quota guard

Free tiers allow 50 requests a day per OpenRouter account and 500 a day for Flash-Lite, and failed requests count. The router counts every request per tier against the run's budget from `run-config.json`. When a tier runs out it moves to the other tier, and when both are out it stops with a `quota_stop` trace instead of failing halfway. In the practice run it made 3 cheap calls, switched on `quota_guard:cheap_exhausted`, made 2 strong calls, then stopped.

## Harbor integration

`RoutedPi` subclasses Harbor's own Pi agent. It adds three things:

- typed options `budget_cheap` and `budget_strong`, passed with `--ak`
- the upload of the plugin and `run-config.json`
- the provider keys for the real models, passed as environment variables and never on the command line

All three agents build on `LocalPi` ([harbor_agent/local_pi.py](harbor_agent/local_pi.py)), which installs Pi 1.8.0 and Node 22 from a local bundle, because Pi's online install kept failing on my connection. Configs A and B pin one model, set `max_turns`, and never load the plugin. B is `LocalPi` with nothing else changed. A uses `PinnedPi` ([harbor_agent/pinned_pi.py](harbor_agent/pinned_pi.py)), which only fixes a key name. Harbor 0.28.0 renames `GEMINI_API_KEY` to `GOOGLE_API_KEY`, but Pi 1.8.0 reads only `GEMINI_API_KEY`, so stock Pi exited with "No API key found for google" before any request.
