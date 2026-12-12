// Level 2 routing: a sub-task runs in a fresh Pi with only a written spec, never the parent's history.
// A fresh context has no cache to lose, so the model is chosen once, at the start, at no switch cost.
// The same policy decides: floors apply to the spec's files and goal, and the quota guard applies.
import { matchedFloor, other } from "./policy.ts";
import type { Features, Policy, Tier } from "./types.ts";

export interface SubtaskParams {
  goal: string;
  files: string[];
  tried?: string;
  constraints?: string;
  acceptance: string;
}

/** The whole context the child gets. Nothing else from the parent session is passed. */
export function buildSpec(p: SubtaskParams): string {
  return [
    "You are doing one sub-task of a larger change in this repository. You cannot see the parent conversation.",
    `Goal: ${p.goal}`,
    `Relevant files: ${p.files.length > 0 ? p.files.join(", ") : "(none given, find them yourself)"}`,
    `Already tried: ${p.tried?.trim() || "nothing yet"}`,
    `Constraints: ${p.constraints?.trim() || "none beyond the goal"}`,
    `Done when: ${p.acceptance}`,
    "Work only on this goal. Finish with a short summary: what you changed, and the result of the done-when check.",
  ].join("\n");
}

export interface SubtaskChoice {
  tier: Tier;
  rulesFired: string[];
  stop: boolean;
}

function exhausted(left: Record<Tier, number | null>, tier: Tier): boolean {
  const remaining = left[tier];
  return remaining !== null && remaining <= 0;
}

/** Model for a sub-task: the policy's default, then the quota guard, then floors last (as in decide()). */
export function chooseSubtaskTier(policy: Policy, p: SubtaskParams, budgetLeft: Record<Tier, number | null>): SubtaskChoice {
  const rules: string[] = ["subtask_default"];
  let tier: Tier = policy.subtask.default_tier;
  if (exhausted(budgetLeft, tier) && !exhausted(budgetLeft, other(tier))) {
    rules.push(`quota_guard:${tier}_exhausted`);
    tier = other(tier);
  }
  const features = { touchedPaths: p.files, firstUserMessage: p.goal } as Features;
  const floor = matchedFloor(policy, features);
  if (floor && floor.min === "strong" && tier !== "strong") {
    tier = "strong";
    rules.push(`floor:${floor.path}`);
  }
  if (exhausted(budgetLeft, tier)) {
    rules.push("quota_guard:stop");
    return { tier, rulesFired: rules, stop: true };
  }
  return { tier, rulesFired: rules, stop: false };
}
