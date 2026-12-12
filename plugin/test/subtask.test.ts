import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadPolicy } from "../src/policy.ts";
import { buildSpec, chooseSubtaskTier } from "../src/subtask.ts";

const policy = loadPolicy(join(dirname(fileURLToPath(import.meta.url)), "..", "policy.json"));
const params = { goal: "Make parse_date accept ISO week dates.", files: ["src/dates.py"], acceptance: "pytest tests/test_dates.py passes" };
const unlimited = { cheap: null, strong: null };

test("the spec holds the goal, files, tried, constraints and check, and says the parent is not visible", () => {
  const spec = buildSpec({ ...params, tried: "regex change broke two tests", constraints: "do not edit tests" });
  for (const part of ["parse_date", "src/dates.py", "regex change broke two tests", "do not edit tests", "pytest tests/test_dates.py passes", "cannot see the parent"]) {
    assert.ok(spec.includes(part), `spec is missing: ${part}`);
  }
});

test("a sub-task starts on the policy's default tier", () => {
  const c = chooseSubtaskTier(policy, params, unlimited);
  assert.equal(c.tier, policy.subtask.default_tier);
  assert.equal(c.stop, false);
});

test("a sub-task on a floor path runs on the strong tier", () => {
  const c = chooseSubtaskTier(policy, { ...params, files: ["app/auth/session.py"] }, unlimited);
  assert.equal(c.tier, "strong");
  assert.ok(c.rulesFired.includes("floor:auth/"));
});

test("a floor named only in the goal text also raises the tier", () => {
  const c = chooseSubtaskTier(policy, { ...params, goal: "Fix the refund rounding in payments/refunds.py" }, unlimited);
  assert.equal(c.tier, "strong");
});

test("quota guard moves a sub-task to the other tier, and refuses it when nothing is left", () => {
  assert.equal(chooseSubtaskTier(policy, params, { cheap: 0, strong: 5 }).tier, "strong");
  assert.equal(chooseSubtaskTier(policy, params, { cheap: 0, strong: 0 }).stop, true);
});

test("a floor sub-task with no strong budget is refused, never run below the floor", () => {
  const c = chooseSubtaskTier(policy, { ...params, files: ["auth/token.py"] }, { cheap: 10, strong: 0 });
  assert.equal(c.stop, true);
  assert.equal(c.tier, "strong");
});
