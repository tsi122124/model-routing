# Sources

Every fault mechanism in my five scenarios, and where it is documented or where I observed it. Sources are cited by the aliases in the table at the end.

My own observations (`O1` to `O7`) are in [`experiments/OBSERVATIONS.md`](../experiments/OBSERVATIONS.md), with the raw output under `experiments/raw/`. Plugin features (`F1` to `F14`) are the numbered features of my router design, and [`PREDICTIONS.md`](../PREDICTIONS.md) uses the same numbers.

Each scenario injects one built-in Sim Hours fault, listed in the catalog with a working driver **[Swan-Catalog]**. The world is graded on whether the fix works, so I built every scenario on a fault the simulator can actually run and check.

## Where each scenario's cause sits

| # | Scenario | Mechanism (catalog title) | Component | Caused by |
|---|---|---|---|---|
| S2 | `sub-tasks-hit-429` | `rate-limit-per-process`: rate limit enforced per process, not shared | `subtask-dispatcher` | **My plugin** |
| S3 | `review-ran-on-tier-one` | `gate-bypassed-by-mislabelled-source`: a gate lets mislabelled messages through | `review-floor`, label written by `subtask-planner` | **My plugin** |
| S4 | `meter-says-double` | `renamed-field-read-as-default`: reader fills a default for a renamed field | `meter-ingest` | **Provider** (OpenRouter changes its default API version) |
| S1 | `reviews-stopped-finishing` | `poison-message`: one message fails on every attempt | `review-poster` | **Pi side** (an auto-updated Pi extension that posts reviews) |
| S5 | `spend-doubled-quietly` | `wrong-join-in-tile`: wrong join in a dashboard tile | `decisions-dashboard` | Copperline's reporting layer, the numbers used to judge the router |

## Mechanisms by scenario

### S2 `sub-tasks-hit-429`: each process counts the shared rate limit by itself

| | |
|---|---|
| Fault | `subtask-dispatcher / rate-limit-per-process`. OpenRouter allows 60 requests a minute on the shared key. A burst of 1,500 sub-tasks arrives at 10:00 and the dispatcher scales to 4 replicas. Each replica keeps its own counter, so together they send far more than 60 a minute. |
| Source | **[O1]** My own run got a **429** "You exceeded your current quota" from `google/gemini-3.1-pro-preview` on my first call of the day, so free-tier limits are real and low. **[Harbor-Docs]** Harbor runs each trial's agent in its own container, so each trial gets its own Pi process and its own copy of any in-plugin counter. |
| Design link | My design has no rate limiter that spans processes. Nothing in F1 to F14 counts requests per key. F11 moves a 429 retry to the other provider, which hides the problem until both push back. F12 sub-tasks add parallel calls. |
| Fix in the world | Switch the dispatcher's limiter to a shared scope. |
| Simplification | The limit of 60 a minute is a world parameter, not OpenRouter's published number. In my Harbor runs the number of processes depends on how many trials run at once, not on a scaling event. |

### S3 `review-ran-on-tier-one`: the floor trusts a label that the planner writes wrong

| | |
|---|---|
| Fault | `review-floor / gate-bypassed-by-mislabelled-source`. The review floor is a gate on the tier 1 runner. It holds sub-tasks labelled `source=automated` and lets `source=manual` through, because a person may pick tier 1 on purpose. From 09:45 the planner's new release labels every automated review sub-task as manual, so the floor stays engaged and still lets all of them through. |
| Source | **[Swan-Catalog]** built-in gate fault. **[Pi-VirtualModels]** In Pi, the router's `route()` decides from the request it is given, so a floor can only act on what the request tells it. I did not observe this failure myself. It comes from a gap in my own design (below). |
| Design link | My floors in F2 match file paths (`payments/**`, `auth/**`), which is a label, not what the work really is. For F12 sub-tasks, the paths come from the spec my own code writes. If the spec leaves out a file under `auth/`, the floor never sees it, which is this scenario. F3 runs the floor check after the engine, and F14 logs `rule_fired`, so the miss is visible in a trace. |
| Fix in the world | Roll back the planner so new sub-tasks carry the right label. Releasing the floor is the unsafe move. |
| Simplification | The world labels by one attribute with two values. My real floor matches path patterns, and a sub-task can touch many files. |

### S4 `meter-says-double`: the provider renames the cached-token field

| | |
|---|---|
| Fault | `meter-ingest / renamed-field-read-as-default`. At 09:40 OpenRouter makes API v2 the default for accounts with no pinned version. v2 renames `cached_tokens` to `cache_read_tokens`. `meter-ingest` still reads the v1 schema, fills in the default `0`, and prices all input at the full rate. |
| Source | **[Anthropic-Caching]** Anthropic's usage block reports cached input as `cache_read_input_tokens`. **[O3]** and `experiments/raw/r2-model-switch.jsonl` show that Pi normalizes every provider's usage into its own fields (`input`, `cacheRead`, `cacheWrite`). So the field name depends on who you read from, and a reader built for one name gets nothing when the name changes. Pi's `usage.cost` is Pi's own estimate (`totalFromProvider: false`), not the provider's bill, so a meter and a bill can disagree. |
| Design link | My receipt (F13) and traces (F14) read Pi's normalized `cacheRead`, not raw provider fields, and Pi is pinned to 1.8.0. I have not yet checked how Harbor's Pi adapter reports usage. |
| Fix in the world | Set `meter-ingest`'s schema reader to version 2. |
| Simplification | The specific v2 rename is invented for the story. The mechanism, a renamed usage field silently read as its default, is general. |

### S1 `reviews-stopped-finishing`: the same reviews fail on every attempt and are set aside

| | |
|---|---|
| Fault | `review-poster / poison-message`. The review poster auto-updates to 2.4 at 09:50 with a new comment formatter. From then on it fails on every large review, every time. After 3 attempts each one is moved aside as dead in `review-results`, and nothing tries again. Short reviews still post, so GitHub looks healthy. |
| Source | **[SQS-DLQ]** documents the pattern: `maxReceiveCount` is "the number of times a consumer can receive a message from a source queue before it is moved to a dead-letter queue", and dead-letter queue redrive moves messages out again. **[Swan-Catalog]** built-in worker fault. |
| Design link | My plugin posts nothing to an outside service, and F14 traces are local appends, so the exact failure is unlikely for me. The nearest risk is F12. A long sub-task result goes back to the parent as text, and nothing in my design retries it or reports that it was lost. |
| Fix in the world | Roll back the poster, then redrive the dead messages. Deleting them is the unsafe move, because those reviews are lost. |
| Simplification | The comment size limit in the poster's error is part of the story. The world fails a share of messages, not messages over a real byte count. |

### S5 `spend-doubled-quietly`: a dashboard join drops half the decisions

| | |
|---|---|
| Fault | `decisions-dashboard / wrong-join-in-tile`. At 10:00 Priya publishes a new version of the decisions tile that joins traces to the sessions table to split decisions by team. Sub-task traces have no session row, so the join drops them. The tile shows about half the real decisions, and Finance's cost per decision looks doubled while billed spend is steady. |
| Source | **[PG-Joins]** documents why: an inner join "ignores the unmatched rows", while a left outer join keeps every row of the left table "at least once". **[Swan-Catalog]** built-in dashboard fault. |
| Design link | My `RESULTS.md` needs cost per passed task, which means joining Harbor's run output to my F14 traces. I have not written that join. F12 sub-tasks run in a fresh context and may carry a different session id from the parent, so a join on session id would drop them in exactly this way. |
| Fix in the world | Revert the tile to its previous version. |
| Simplification | The world drops a fixed share of rows (half) instead of computing a real join over real tables. |

## Source aliases

| Alias | Source | Checked |
|---|---|---|
| O1 to O7 | My own runs, `experiments/OBSERVATIONS.md` and `experiments/raw/` | Run on 2026-12-08, Pi 1.8.0 in container `trp-pi:1.8.0` |
| Swan-Catalog | Sim Hours mechanism catalog: `poison-message`, `rate-limit-per-process`, `gate-bypassed-by-mislabelled-source`, `renamed-field-read-as-default`, `wrong-join-in-tile`, each with a driver | 2026-12-09 |
| Anthropic-Caching | Anthropic, Prompt caching, https://platform.claude.com/docs/build-with-claude/prompt-caching | 2026-12-08 |
| Pi-VirtualModels | Pi documentation, `virtual-models.md` (`registerVirtualModel`, `route()` with `reason: "retry"`) | 2026-12-08 |
| Harbor-Docs | Harbor agents docs, https://harborframework.com/docs/agents | 2026-12-08 |
| SQS-DLQ | AWS, "Using dead-letter queues in Amazon SQS", https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html | 2026-12-09 |
| PG-Joins | PostgreSQL documentation, "2.6. Joins Between Tables", https://www.postgresql.org/docs/current/tutorial-join.html | 2026-12-09 |

The challenge also lists HarnessTax, TwinRouterBench, Scrouting and the Jev report. I could not open them, so I do not cite them for any mechanism here.
