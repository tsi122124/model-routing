# Live sub-task tests (policy 0.3.0, practice fixtures only)

Run in `trp-pi:1.8.0` on two small JavaScript fixtures, not on any SWE-rebench task. Test settings only: `start_tier` strong, so the parent would not spend the cheap budget.

- `t1-default-tier-before-limit-fix.traces.jsonl`: budget cheap 4, strong 6. The sub-task ran on the cheap model (`subtask_default`) with only its written spec (135 tokens estimated) and fixed `math.js`. It shows the bug I then fixed: the child reported 5 requests against `max_turns` 4, so `requests_sent` reached cheap 5 of 4.
- `t2-auth-floor-after-limit-fix.traces.jsonl`: budget cheap 4, strong 6, after the fix. The sub-task touched `auth/token.js`, so the floor sent it to the strong model (`subtask_default`, `floor:auth/`) although cheap budget was left. It made exactly 3 requests for `max_turns` 3. At the end, the parent's strong budget ran out: the quota guard tried cheap, the floor put it back to strong, and the run stopped (`quota_guard:strong_exhausted`, `floor:auth/`, `quota_guard:stop`) at 6 of 6.

The bug: the child limit aborts the next turn in `turn_start`, before its request is sent, but Pi still emits an aborted assistant message with zero usage, which the router counted as a request. Checked by running the child limiter alone with a limit of 1: the second message was `aborted` with 0 input and 0 output tokens.
