# Predictions

For each interim scenario, this is the probability that the same failure happens **in my own runs this week**. "My own runs" means the Harbor runs of configs A, B and Best, plus my tuning runs, all on free-tier keys.

Each scenario is set in Copperline's world, so the failure in my runs is the same mechanism in my plugin's own parts, not the same component. The "counts as happened if" column says exactly what I will look for.

Each reason names the plugin features (`F#`, from my design) or my own observed runs (`O#`, from [`experiments/OBSERVATIONS.md`](experiments/OBSERVATIONS.md)) that push the number up or down. The mechanisms are cited in [`interim/SOURCES.md`](interim/SOURCES.md). At the final submission I will score these with a Brier score and match each one to `FAILURES.md`.

| # | Scenario | Mechanism | Probability | Counts as happened if |
|---|---|---|---|---|
| S2 | `sub-tasks-hit-429` | rate limit counted per process | **0.55** | A run gets 429s because parallel Pi processes together go over a key's limit, and my plugin did not account for the other processes |
| S5 | `spend-doubled-quietly` | wrong join in a reporting query | **0.30** | A cost figure in a receipt or in `RESULTS.md` is wrong because records were dropped or double counted when traces were combined with run output, while the underlying spend was right |
| S3 | `review-ran-on-tier-one` | floor keyed on a label that the writer got wrong | **0.25** | A trace shows a call or sub-task that touched a floor path answered below its floor tier, because the policy did not see the path |
| S4 | `meter-says-double` | renamed field read as its default | **0.20** | My receipt or results read cached tokens as zero, or as a wrong number, for calls where the provider reported cache reads |
| S1 | `reviews-stopped-finishing` | one bad item fails on every attempt and is set aside | **0.10** | A decision record or a sub-task result is missing because it failed on a size or format limit every time, and the run carried on without saying so |

## How I chose the numbers

The numbers are my judgment, not the output of a formula. Only O1 and O6 are measured data. The rest is reasoning from my design. Each number answers the same three questions:

1. **Will the trigger happen in my runs?** Based on my observations (O#).
2. **Does my design already block the cause?** Based on my features (F#).
3. **Is the code that could fail written and checked yet?** Unwritten code cannot have been checked, so the risk stays open.

| # | Trigger in my runs? | Design blocks it? | Code checked? | Probability |
|---|---|---|---|---|
| S2 | Yes, a 429 on the first call (O1) | No, no shared limiter in F1 to F14 | No | 0.55 |
| S5 | Yes, I must join runs to traces for `RESULTS.md` | No | No, not written yet | 0.30 |
| S3 | Rarely, few tasks touch floor paths | Partly, F3 checks floors and F14 logs `rule_fired`, but F12 writes the paths | No | 0.25 |
| S4 | Yes, cache reads happen (O3) | Mostly, F13 and F14 read Pi's normalized field | One path unchecked, the Harbor adapter | 0.20 |
| S1 | Rarely, my plugin posts nothing outside | Mostly, traces are local appends and records are short | Yes | 0.10 |

"Yes, not blocked" puts a scenario above 0.5. Each partial block, and a rare trigger, moves it down a step. I kept every number away from 0 and 1 because the Brier score punishes confident wrong guesses most.

## Reasons

### S2: 0.55, the most likely

- **Up:** My design has no rate limiter shared across processes. Nothing in F1 to F14 counts requests per key. Harbor runs each trial in its own container with its own Pi process, so any counter I add would be per process by default. This is the exact mechanism of the scenario.
- **Up:** Free-tier limits are low. O1 got a 429 on the first call of the day from `gemini-3.1-pro-preview`.
- **Up:** F12 sub-tasks add calls on top of the parent session.
- **Down:** F11 moves a 429 retry to the other provider, which absorbs some of it. My 7.8 GB laptop also limits how many trials I can run at once.

### S5: 0.30

- **Up:** `RESULTS.md` needs cost per passed task split into cached input, uncached input and output. That number only exists after I combine two sources: Harbor's run output (pass or fail, reported usage) and my F14 traces (one line per decision). I have not written that join yet, and a join that matches on the wrong key drops rows silently, which is the scenario's mechanism.
- **Up:** F12 sub-tasks run in their own fresh context, so their calls may carry a different session id from the parent task. A join on session id would drop them, the same way the scenario's tile drops traces with no session row.
- **Up:** The F13 receipt divides one total by another (cost, cache hit rate). A wrong denominator makes a correct total look doubled or halved.
- **Down:** The number of runs is small enough that I can check totals by hand against the providers' own usage pages before I publish a table.

### S3: 0.25

- **Up:** My floors in F2 work like the scenario's review floor. They match a label, the file paths a task touches (`payments/**`, `auth/**`), not what the work really is. If the paths are missing or wrong, the floor lets the call through.
- **Up:** For F12 sub-tasks, the paths come from the spec I write ("relevant files"). The writer of the label is my own code, as in the scenario. A spec that leaves out a file under `auth/` would send that sub-task to tier 1.
- **Up:** There is a second route to the same outcome. F11 fails over to "the other provider at the same or a higher tier", but my only tier 3 model is on Google. On a floor task the retry path has no legal target. O6 shows retries are common (5 of 17 calls failed with 503).
- **Down:** Few SWE-rebench tasks touch `payments/` or `auth/` paths, so the floor rarely applies at all.
- **Down:** F3 runs the floor check after the engine on every call, and F14 records `rule_fired`, so a miss is visible in the trace. I will add a test that a sub-task touching a floor path never runs below its floor.

### S4: 0.20

- **Down:** My receipt (F13) and traces (F14) read Pi's normalized `cacheRead` field, not raw provider fields. Pi is pinned to 1.8.0, so its mapping does not change mid-week. O3 shows Pi reported cache reads for both providers.
- **Up:** I have not yet checked how Harbor's Pi adapter reports usage. If my `RESULTS.md` cost split parses Harbor's output, a field name mismatch there would read as zero in exactly the scenario's way.
- **Up:** Pi's `usage.cost` is Pi's own estimate (`totalFromProvider: false`), so any meter I build already compares against an estimate, not a bill.

### S1: 0.10, the least likely

- **Down:** My plugin posts nothing to an outside service. F14 traces are lines appended to a local JSONL file, so there is no size limit to hit there.
- **Down:** F13 decision records are one short line each, built by my code, so they stay far below any limit.
- **Up:** F12 sub-task results go back to the parent session as text. A very long result could be cut or rejected, and nothing in my design retries it or reports that it was lost.

## Spread

The numbers run from 0.10 to 0.55. The spread follows one question. Does anything in my design already block the cause? Nothing blocks S2, so it is high. S5 rests on reporting code I have not written yet, so I cannot rule it out. S3 has a real gap in how F2 and F12 label paths, but it needs a rare floor path. S4 is mostly blocked by reading Pi's normalized field. S1 needs an outside limit that my plugin mostly never meets.
