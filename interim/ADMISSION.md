# Admission

Admission results for the world and each scenario. A result is recorded here only after the Sim Hours Admission check has actually returned it.

## World

| | |
|---|---|
| Local file | [`world/world.yaml`](world/world.yaml), domain `software`, 36 components, 26 connectors |
| Saved draft | `software/tsionhabte6-copperline-agent-platform` version 1.2.0, hash `sha256:c5260754415cfe44296715ce1f4d7fc370b30c765d36b9073fe31df77cda636a`, no warnings |
| World checks on the Author page | All green: compiles, in the `software` domain, observed through `audit`, `decisions-dashboard` and `route-traces`, 36 of 6 components |

## Scenarios

Every scenario pins world 1.2.0. Admission runs the oracle's fix and checks that the fix checks pass, then runs with no action and checks that they fail.

| # | Scenario | Caused by | Version | Fix check | Admission |
|---|---|---|---|---|---|
| S2 | `sub-tasks-hit-429` | Plugin | 1.1.0 | `callers_within_rate_limit` on `openrouter-api` | Failed, see the attempt log |
| S3 | `review-ran-on-tier-one` | Plugin | 1.1.0 | `gate_holds` on `review-floor`, 30 min window | Admitted |
| S4 | `meter-says-double` | Provider | 1.3.0 | `reader_schema_current` (v2) and `fields_read_correctly` on `meter-ingest` | Admitted |
| S1 | `reviews-stopped-finishing` | Pi side | 1.1.0 | `store_no_dead` on `review-results` | Admitted |
| S5 | `spend-doubled-quietly` | Reporting layer | 1.1.0 | `dashboard_consistent` on `decisions-dashboard` | Admitted |

Saved draft hashes (ids carry the `tsionhabte6-` prefix):

```
S2 sha256:8386c2d516108881a73787d3dfd9da39df81588f34fa601225dce964ca831eb6
S3 sha256:e25fc804667b79a977e464ab1f91f101699b195e472949574a67303fdc512159
S4 sha256:6c4d6abb75ef3e1243e06d3bf49a4bbbe6e5d3768924170e3ea306d7663e6463
S1 sha256:4954f2fa675669daafebe7f2299354719978c04f96e0621bdaf694a900e331e5
S5 sha256:54a83531af3e7bf864ced3dd75a8eba27499bad2ff2c27c942db69473810cc02
```

## Attempt log

| When | What happened | What I did |
|---|---|---|
| 2026-12-08 | `scenario_check` returned `admission_busy` for over an hour | Waited, then retried the next day |
| 2026-12-09 | The first versions failed admission. Their faults sat on composed components that had no fix checks, so the oracle's fix could not be shown to work | Rebuilt all five scenarios on built-in Sim Hours faults, each with a fix check, and added the components they need in world 1.2.0 |
| 2026-12-09 | While saving the rebuilt scenarios, the compiler rejected a deploy beat on a worker with no source queue (S3) and a near-miss mechanism that did not fit the component kind (S3, S1) | Removed the beat and changed the near-miss mechanisms. All five then saved with no warnings |
| 2026-12-09 | The Author page asked to re-check S4 because it still pinned world 1.1.0 | Re-saved S4 against world 1.2.0 as version 1.2.0 |
| 2026-12-09 | Sim Hours went down while all five were queued. The tutors fixed it | Did not re-save anything, so the queue positions stayed. All five queued again once it came back |
| 2026-12-09 | S4 failed admission with `symptom_not_observed`. The fix checks already passed when the solver was paged. The fault pins the reader to the schema version before the rename, but I injected it at 09:00, before the 09:40 rename beat, so there was nothing to pin | Moved the fault to 09:41, one minute after the rename beat, and re-saved S4 as version 1.3.0 |
| 2026-12-09 | S4 1.3.0, S3, S1 and S5 admitted | None needed |
| 2026-12-09 | S2 failed with `oracle_grade_unexpected`: the answer key did not reach tier high with a root-cause match. Its full score is 100 (three milestones at 10 each, root 40, fixed 30). Without the fix it is 70, below the high tier of 80, so the fix check `callers_within_rate_limit` must have failed after `share-limiter`. My likely cause, not yet confirmed: `tier1-runner` also calls `openrouter-api`, up to 100 a minute with no limiter, so the callers together stay above the 60 a minute limit even after the dispatcher shares one bucket. The Sim Hours sample scenario for the same fault was admitted, which points at my world, not the fault | Left S2 out of the interim, since four admitted scenarios meet the requirement. A second fix inside S2, such as pausing `tier1-runner`, would not be enough: the no-drift check needs the world without the fault to look healthy, and `tier1-runner` alone already exceeds the limit. The real fix is in the world: point `tier1-runner` at its own API in world 1.3.0. I did not publish that on deadline day, because a new world version can send the four admitted scenarios back for re-checking |

## Where my world simplifies reality

These go into the interview as well.

- **Faults hit a share of items, not real causes.** S1 fails every fourth review instead of reviews over a real size limit. S5 drops half the rows instead of running a real join over real tables.
- **Labels are simpler than paths.** S3's floor holds by one attribute with two values. My real floor matches file paths, and one sub-task can touch many files.
- **Limits and prices are world parameters.** The 60 requests a minute on the OpenRouter key, the tier prices and the burst of 1,500 sub-tasks are chosen for the story. They are not published provider numbers.
- **Some evidence is static.** The spend meter's hourly table, the usage event sample, the vendor changelog and the deploy feeds are tables written from the story. The live evidence comes from the simulator: worker health and logs, queue depth, API calls, gate state and the dashboard.
- **The story's specifics are invented, the mechanisms are not.** OpenRouter's v2 rename (S4) and the poster's 2.4 formatter (S1) are made up. The mechanisms behind them are cited in [`SOURCES.md`](SOURCES.md).
