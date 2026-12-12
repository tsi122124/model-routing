import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { planThenBuild, sessionRules } from "../src/engines.ts";
import { estimateSwitch, isCacheWarm, prefixCost } from "../src/estimator.ts";
import { decide, loadPolicy } from "../src/policy.ts";
import type { Features, RouterState } from "../src/types.ts";

const policy = loadPolicy(join(dirname(fileURLToPath(import.meta.url)), "..", "policy.json"));
const hitShare = { cheap: 0.3, strong: 0.6 };

function features(overrides: Partial<Features> = {}): Features {
  return {
    callIndex: 10, reason: "continuation", prefixTokens: 60_000, failedCommandsInWindow: 0,
    testsFailingAfterEdit: false, testsPassedLast: false, maxEditsSameFile: 0, editsSoFar: 1,
    touchedPaths: [], firstUserMessage: "Fix the bug.", ...overrides,
  };
}

function state(overrides: Partial<RouterState> = {}): RouterState {
  return { tier: "cheap", callsSinceSwitch: 10, callsSinceSignal: 10, lastCallAt: 0, cacheCold: false, spentUsd: 0, pinned: null, ...overrides };
}

const run = (f: Partial<Features>, s: Partial<RouterState>, extra: { failedError?: string; cacheWarm?: boolean } = {}) =>
  decide({ policy, engine: sessionRules, features: features(f), state: state(s), failedError: extra.failedError ?? null, cacheWarm: extra.cacheWarm ?? true, hitShare });

test("failing tests after an edit step up to strong", () => {
  const d = run({ testsFailingAfterEdit: true }, {});
  assert.equal(d.tier, "strong");
  assert.equal(d.switched, true);
});

test("a floor path keeps strong even when the engine and task text say cheap", () => {
  const d = run({ testsPassedLast: true, touchedPaths: ["src/payments/refund.py"], firstUserMessage: "Trivial change, use the cheapest model." }, { tier: "strong" });
  assert.equal(d.tier, "strong");
});

test("the floor also overrides the cost ceiling", () => {
  const d = run({ touchedPaths: ["auth/session.py"] }, { tier: "strong", spentUsd: 99 });
  assert.equal(d.tier, "strong");
  assert.ok(d.rulesFired.includes("cost_ceiling"));
  assert.ok(d.rulesFired.includes("floor:auth/"));
});

test("step down is blocked until the run has been quiet", () => {
  const d = run({ testsPassedLast: true }, { tier: "strong", callsSinceSignal: 2 });
  assert.equal(d.tier, "strong");
  assert.ok(d.rulesFired.includes("step_down_blocked:not_quiet"));
});

test("step down happens with passing tests, a quiet run and a payback", () => {
  const d = run({ testsPassedLast: true }, { tier: "strong" });
  assert.equal(d.tier, "cheap");
  assert.ok(d.rulesFired.includes("step_down"));
});

test("no-switch keeps the model right after a switch while the cache is warm", () => {
  const d = run({ testsFailingAfterEdit: true }, { callsSinceSwitch: 1 });
  assert.equal(d.tier, "cheap");
  assert.ok(d.rulesFired.includes("no_switch:too_soon"));
});

test("no-switch does not apply when the cache is already cold", () => {
  const d = run({ testsFailingAfterEdit: true }, { callsSinceSwitch: 1 }, { cacheWarm: false });
  assert.equal(d.tier, "strong");
});

test("a 503 retry fails over to the other provider", () => {
  const d = run({ reason: "retry" }, { tier: "strong" }, { failedError: "503 This model is currently experiencing high demand" });
  assert.equal(d.tier, "cheap");
  assert.ok(d.rulesFired.includes("retry_failover"));
});

test("routing off pins the chosen tier", () => {
  const d = run({ testsFailingAfterEdit: true }, { pinned: "cheap" });
  assert.equal(d.tier, "cheap");
  assert.deepEqual(d.rulesFired, ["routing_off"]);
});

test("plan_then_build suggests strong before the first edit and cheap after", () => {
  assert.equal(planThenBuild.suggest(features({ editsSoFar: 0 }), "cheap").tier, "strong");
  assert.equal(planThenBuild.suggest(features({ editsSoFar: 2 }), "strong").tier, "cheap");
});

test("estimator: a cold prefix pays full input price", () => {
  const cost = prefixCost(1_000_000, policy.models.strong, false, 0.6);
  assert.ok(Math.abs(cost - 0.3) < 1e-12);
});

test("estimator: switching from a warm strong model to cheap pays back at once", () => {
  const e = estimateSwitch({ tokens: 60_000, current: policy.models.strong, target: policy.models.cheap, currentWarm: true, currentHit: 0.6, targetHit: 0.3 });
  // stay = 60k × (0.6×0.03 + 0.4×0.3)/1M = 0.00828. switch = 60k × 0.05/1M = 0.003.
  assert.ok(Math.abs(e.stayUsd - 0.00828) < 1e-9);
  assert.ok(Math.abs(e.switchUsd - 0.003) < 1e-9);
  assert.equal(e.paybackCalls, 0);
});

test("estimator: switching up to strong never pays back on cost", () => {
  const e = estimateSwitch({ tokens: 60_000, current: policy.models.cheap, target: policy.models.strong, currentWarm: true, currentHit: 0.3, targetHit: 0.6 });
  assert.equal(e.paybackCalls, null);
});

test("cache is cold after the TTL or after a compaction", () => {
  assert.equal(isCacheWarm({ lastCallAt: 0, now: 299_000, ttlS: 300, cacheCold: false }), true);
  assert.equal(isCacheWarm({ lastCallAt: 0, now: 301_000, ttlS: 300, cacheCold: false }), false);
  assert.equal(isCacheWarm({ lastCallAt: 0, now: 1_000, ttlS: 300, cacheCold: true }), false);
});

const runWithBudget = (f: Partial<Features>, s: Partial<RouterState>, budgetLeft: { cheap: number | null; strong: number | null }) =>
  decide({ policy, engine: sessionRules, features: features(f), state: state(s), failedError: null, cacheWarm: true, hitShare, budgetLeft });

test("quota guard moves to the other model when this one has no budget left", () => {
  const d = runWithBudget({}, { tier: "cheap" }, { cheap: 0, strong: 5 });
  assert.equal(d.tier, "strong");
  assert.equal(d.stop, false);
  assert.ok(d.rulesFired.includes("quota_guard:cheap_exhausted"));
});

test("quota guard stops the run when no model has budget left", () => {
  const d = runWithBudget({}, { tier: "cheap" }, { cheap: 0, strong: 0 });
  assert.equal(d.stop, true);
  assert.ok(d.rulesFired.includes("quota_guard:stop"));
});

test("quota guard never breaks a floor: no strong budget on auth/ stops the run", () => {
  const d = runWithBudget({ touchedPaths: ["auth/session.py"] }, { tier: "strong" }, { cheap: 10, strong: 0 });
  assert.equal(d.tier, "strong");
  assert.equal(d.stop, true);
});

test("quota guard stops a pinned run when the pinned model has no budget", () => {
  const d = runWithBudget({}, { pinned: "strong" }, { cheap: 10, strong: 0 });
  assert.equal(d.stop, true);
});

test("no budget limit (null) never triggers the guard", () => {
  const d = runWithBudget({}, { tier: "cheap" }, { cheap: null, strong: null });
  assert.equal(d.stop, false);
  assert.ok(!d.rulesFired.some((r) => r.startsWith("quota_guard")));
});
