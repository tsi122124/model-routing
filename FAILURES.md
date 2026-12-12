# Failures

This file has two parts:

- whether each interim prediction ([PREDICTIONS.md](PREDICTIONS.md)) came true in my own runs, with a Brier score
- the failures that did happen, most of which I did not predict

## Predictions against what happened

Each prediction has a "counts as happened if" test, written before the runs. I checked each one against the run files, not by memory.

| # | Prediction | Counts as happened if | Happened? | Evidence |
|---|---|---|---|---|
| S2 | 0.55 | Parallel Pi processes together go over a key's limit, and my plugin did not account for them | **No** | Runs went one at a time (at most one active run in `runs-progress.log`), and each config used its own keys. 429s did happen, but from one process going over Gemini's tokens-per-minute limit. See F4 below. |
| S5 | 0.30 | A cost figure is wrong because records were dropped or double counted when traces were joined with run output | **No** | `make_results.py` and the router receipt read usage separately and agree on every Best run to within $0.000001. No join on keys is needed: the script reads Pi's session files directly. |
| S3 | 0.25 | A call that touched a floor path ran below its floor tier | **No** | No task touched `payments/` or `auth/`, and no `floor:` rule fired. The floors were not tested by the held-out tasks at all. |
| S4 | 0.20 | Cached tokens read as zero or wrong where the provider reported cache reads | **No** | Receipt and script cache hit rates match exactly on every Best run. Both read Pi's normalized `cacheRead` field. |
| S1 | 0.10 | A decision record or sub-task result is silently missing after failing on a size or format limit | **No** | Every Best run has one `decision` trace, one `usage` trace and one Pi request per call: 17, 27, 36, 28 and 24. Sub-tasks were not used. |

**Brier score: 0.101**, which is (0.55² + 0.30² + 0.25² + 0.20² + 0.10²) ÷ 5, with every outcome 0. Saying 0.5 for everything would score 0.25.

The score is good, but mostly for an uncomfortable reason. None of the five failures happened, while the failures that ended my runs were ones I had not listed. My highest prediction, S2 at 0.55, was the closest. I expected rate limits to be the main risk, but I put the cause in parallel processes, and the real cause was one process going over a per-minute token limit that my guard does not count. As written, S2 did not happen, and I score it that way.

## What actually failed

Grouped by cause, with where it is on record.

### F1. Harbor renamed the Gemini key, so config A could not start

- **What:** Harbor 0.28.0 renames `GEMINI_API_KEY` to `GOOGLE_API_KEY` (`with_canonical_provider_envs`), and Pi 1.8.0 reads only `GEMINI_API_KEY`. Pi exited with "No API key found for google" before any request.
- **Effect:** early A attempts failed before any model call. They are kept in `runs/_infra_failures/`.
- **Fix:** [harbor_agent/pinned_pi.py](harbor_agent/pinned_pi.py) passes the key under the right name and changes nothing else. It is logged in `runs-progress.log` at 2026-12-12T09:32:35Z.
- **Lesson:** I first blamed slow downloads. The real error was written in `result.json`, and I should have read it first.

### F2. Pi's online install failed on a slow connection

- **What:** Harbor installs nvm, Node and Pi from the internet in every task container. Downloads failed with curl and npm TLS errors, always before any model call.
- **Fix:** [harbor_agent/local_pi.py](harbor_agent/local_pi.py) installs Pi 1.8.0 and Node 22 from a local bundle, built by [scripts/build_pi_bundle.sh](scripts/build_pi_bundle.sh). It changes the install only. It is logged at the pass 3 stop.
- **Side effect:** Node is v22.23.5 in the bundle against v22.24.0 from the online install, which only B copier used.

### F3. Free-tier provider errors ended every A and Best run

- **What:** Gemini 503 "high demand" and network timeouts.
  - A: 25 of these in 114 requests.
  - Best: 3 in 132.
- **Effect:** Pi retries 3 times with 2, 4 and 8 second waits, then gives up and the run ends.
- **Our side:** I never changed Pi's retry settings for these runs.

### F4. Gemini's per-minute token limit ended runs, and Pi did not retry it

- **What:** "Input tokens per minute limit exceeded on Free Tier", with a limit of 250,000. Late in a task each call carried 20,000 to 47,000 prompt tokens, so a few fast calls in one minute went over.
- **Effect:** it ended all 5 Best runs and 3 A runs.
- **Pi's side:** the message contains "billing" and "Quota exceeded", which Pi's retry rules treat as permanent (pi-ai `utils/retry.ts`, `NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN`). So Pi stopped at once, even though Gemini said to retry in about 50 seconds.
- **Our side:** my quota guard counts requests per run. It does not count tokens per minute, so it could not pace the calls.

### F5. The cheap budget switched off retry failover and step down

- **What:** Best had 9 cheap requests per run, and used them all by call 9 in every run.
- **Effect on failover:** `retry_failover` fired 3 times after Gemini 503s, and the quota guard sent each retry straight back to Gemini.
- **Effect on step down:** `step_down` was overridden by the quota guard 22 times.
- **Our side:** this is a policy design problem. The rules ran as written, but the cap turned off the two features built for this situation. A cheap reserve kept for failover would have avoided it.

### F6. B always hit its 9-turn cap

- **What:** all 5 B runs ended on the cap (`aborted`), with 0 tests passing on fusesoc.
- **Our side:** the cap was sized for the 50 requests a day one OpenRouter account allows. B shows what the cheap model does in 9 turns, not what it can do.

### F7. I edited the frozen plugin while held-out runs were active

- **What:** I started level-2 work in `plugin/` during the runs.
- **Fix:** I reverted it immediately, before any Best run started, and moved the work to a separate copy.
- **Evidence:** the plugin's SHA-256 hashes match [evidence/plugin-0.2.0.sha256](evidence/plugin-0.2.0.sha256) after all runs.

## What I would predict differently

I predicted failures inside my own plugin and reporting code. Those held up: the join, the cache field and the decision records all checked out. What I missed was the layer around the plugin:

- Harbor's key handling
- Pi's install and retry rules
- free-tier per-minute limits

Next time I would add a prediction for each external limit the run depends on, with a "counts as happened if" test for each one.
