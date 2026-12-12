# Claims

Every claim is limited to the five held-out runs per config, one attempt each, under the caps in [KNOWN_GAPS.md](KNOWN_GAPS.md). Confidence means how sure I am that the claim is true **as stated**:

- **High:** read directly from run files and checked two ways.
- **Medium:** measured, but on few calls or with a known caveat.
- **Low:** a reasoned reading of the evidence, not a measurement.

| # | Claim | Confidence | Backing |
|---|---|---|---|
| C1 | Best passed 1 of 5 held-out tasks (fusesoc). A and B passed 0 of 5. | High | `runs/*/*/verifier/reward.txt`, [RESULTS.md](RESULTS.md) |
| C2 | These runs do **not** show that the router solves more tasks than A. One task in five is within chance, and every A and Best run ended on a provider error. | High | [RESULTS.md](RESULTS.md) "How each run ended", [FAILURES.md](FAILURES.md) F3, F4 |
| C3 | Over all five tasks, Best cost more than A at list price: $0.2466 against $0.2183. | High | `results.json`, [RESULTS.md](RESULTS.md) |
| C4 | On the three tasks where A and Best made about the same number of requests (copier 36 and 36, ytmusicapi 24 and 24, fusesoc 29 and 28), Best cost 9%, 15% and 41% less than A. | Medium. Three tasks only. The saving most likely comes from Best's first 9 calls running on the cheap model, not from routing decisions later in the run | `results.json`, [RESULTS.md](RESULTS.md) "Cost, A against Best" |
| C5 | In practice, Best ran as "9 cheap calls, then the strong model". Every run switched once at call 10, four times forced by the quota guard, and never stepped back down. | High | `traces/*.jsonl` `rules_fired`, [RESULTS.md](RESULTS.md) "What the router did" |
| C6 | The router's token estimates hold against reported usage: median error 0.3% on same-model calls, and within −5.6% to +7.7% on the first call after each switch. | High | `traces/*.jsonl` `estimated_prefix_tokens` against `reported_prompt_tokens` |
| C7 | The router's dollar estimate for a switch is accurate, at a median 0.99 of reported cost over 5 calls. Its estimate for staying is overstated, at 1.52 times on strong and 1.81 times on cheap, because it uses a cache share averaged over cold and warm calls. | Medium. Only 5 switch calls | `traces/*.jsonl` `estimated_input_usd` against `actual_input_usd` |
| C8 | With these prices and the measured cache share, a step down from strong to cheap pays on its first call as long as strong's cache share is below 0.926. | Medium. Computed from the policy prices and measured shares. No step down took effect in the held-out runs, so this is not observed | [plugin/policy.json](plugin/policy.json), [RESULTS.md](RESULTS.md) "Switch economics" |
| C9 | Pi 1.8.0 sends tool calls written by another model to Gemini with no thought signature, which Gemini rejects with a 400. Adding Google's `skip_thought_signature_validator` marker fixes it. All 87 Gemini calls after a switch in the held-out Best runs succeeded with the marker. | High for "the 400 stopped". Not measured: whether the marker lowers answer quality | `evidence/e2e-pi-run-traces.jsonl`, `traces/*.jsonl` `context_patch`, [DESIGN.md](DESIGN.md) |
| C10 | Pi 1.8.0 does not retry Gemini's free-tier per-minute 429, because the message contains "billing" and "Quota exceeded". It ended all 5 Best runs and 3 of 5 A runs. | High | pi-ai `utils/retry.ts` (`NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN`), Pi session files |
| C11 | Harbor 0.28.0 passes a Gemini key as `GOOGLE_API_KEY`, which Pi 1.8.0 does not read. So Harbor's stock Pi agent cannot run Gemini models. | High | Harbor `agent_auth_resolution.py` `with_canonical_provider_envs`, `runs/_infra_failures/` |
| C12 | The router's own cost figures match an independent count from Pi's session files. List cost agrees to within $0.000001 and cache hit rate agrees exactly on all five Best runs. | High | `agent/router/receipt.json` against `results.json` |
| C13 | The router did not change between the first and last held-out Best run. | High | [evidence/plugin-0.2.0.sha256](evidence/plugin-0.2.0.sha256), checked after all runs |
| C14 | My failure predictions scored a Brier score of 0.101, against 0.25 for always saying 0.5. None of the five predicted failures happened, and the failures that did happen were mostly not predicted. | High for the score. The low score partly reflects predicting rare events, not foresight | [FAILURES.md](FAILURES.md) |

## Claims I do not make

- **That routing saves money in general.** The comparable saving in C4 is on three tasks, and it comes mostly from the cheap first calls that the cap allowed.
- **That routing keeps or improves the pass rate.** One task is not enough to show either.
- **That the floors work on real tasks.** No held-out task touched `payments/` or `auth/`. The floors are covered by unit tests only.
- **Anything about sub-tasks on held-out tasks.** Sub-tasks were not in the held-out runs.
- **That these costs are what Copperline would pay.** They are list prices applied to free-tier usage.
