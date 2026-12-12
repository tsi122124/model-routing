// The policy decides. The engine only suggests.
// Order: off switch → retry failover → engine → step up → step down → no-switch → cost ceiling → quota guard → floors.
// Floors run last, so no earlier step (and nothing in the task text) can push a call below a floor.
// Every step that changes the answer adds its name to rulesFired, which goes into the trace.
import { readFileSync } from "node:fs";
import { estimateSwitch } from "./estimator.ts";
import type { Decision, Engine, Estimate, Features, Policy, RouterState, Tier } from "./types.ts";

const TIER_RANK: Record<Tier, number> = { cheap: 1, strong: 3 };

export function loadPolicy(path: string): Policy {
  const policy = JSON.parse(readFileSync(path, "utf8")) as Policy;
  for (const tier of ["cheap", "strong"] as Tier[]) {
    if (!policy.models?.[tier]) throw new Error(`router: policy ${path} has no "${tier}" model`);
  }
  return policy;
}

export function other(tier: Tier): Tier {
  return tier === "cheap" ? "strong" : "cheap";
}

export function matchedFloor(policy: Policy, f: Features): { path: string; min: Tier } | null {
  const haystack = [...f.touchedPaths, f.firstUserMessage];
  for (const floor of policy.floors) {
    for (const prefix of floor.paths) {
      if (haystack.some((text) => text.includes(prefix))) return { path: prefix, min: floor.min_tier };
    }
  }
  return null;
}

export interface DecideInput {
  policy: Policy;
  engine: Engine;
  features: Features;
  state: RouterState;
  failedError: string | null;
  cacheWarm: boolean;
  hitShare: Record<Tier, number>;
  /** Requests each model may still receive in this run. null means no limit. */
  budgetLeft?: Record<Tier, number | null>;
}

function exhausted(left: Record<Tier, number | null> | undefined, tier: Tier): boolean {
  const remaining = left?.[tier];
  return remaining !== undefined && remaining !== null && remaining <= 0;
}

export function decide(input: DecideInput): Decision {
  const { policy, engine, features: f, state } = input;
  const rules: string[] = [];
  const current = state.tier;
  const estimateFor = (target: Tier): Estimate =>
    estimateSwitch({
      tokens: f.prefixTokens,
      current: policy.models[current],
      target: policy.models[target],
      currentWarm: input.cacheWarm,
      currentHit: input.hitShare[current],
      targetHit: input.hitShare[target],
    });
  const finish = (tier: Tier, stop = false): Decision => ({ tier, rulesFired: rules, estimate: estimateFor(tier), switched: tier !== current, stop });

  // 1. Off switch: routing disabled in the policy or pinned with /route off.
  if (!policy.enabled || state.pinned) {
    rules.push("routing_off");
    const pinnedTier = state.pinned ?? policy.start_tier;
    if (exhausted(input.budgetLeft, pinnedTier)) {
      rules.push("quota_guard:stop");
      return finish(pinnedTier, true);
    }
    return finish(pinnedTier);
  }

  let tier: Tier = current;

  // 2. Retry failover: a provider error on this model moves the retry to the other provider.
  const failover = f.reason === "retry" && input.failedError !== null &&
    policy.retry_failover.on_errors.some((needle) => input.failedError!.toLowerCase().includes(needle.toLowerCase()));
  if (failover) {
    tier = other(current);
    rules.push("retry_failover");
  } else {
    // 3. Engine suggestion.
    const suggestion = engine.suggest(f, current);
    tier = suggestion.tier;

    // 4. Step up: any configured run signal forces the strong tier.
    const up = policy.step_up;
    const signals: string[] = [];
    if (f.failedCommandsInWindow >= up.failed_commands.count) signals.push("failed_commands");
    if (up.failing_tests_after_edit && f.testsFailingAfterEdit) signals.push("failing_tests_after_edit");
    if (f.maxEditsSameFile >= up.repeated_edits_same_file) signals.push("repeated_edits_same_file");
    if (signals.length > 0 && tier !== "strong") {
      tier = "strong";
      rules.push(...signals.map((s) => `step_up:${s}`));
    }

    // 5. Step down: only with passing tests, a quiet stretch, and a switch that pays back.
    if (TIER_RANK[tier] < TIER_RANK[current]) {
      const down = policy.step_down;
      const estimate = estimateFor(tier);
      const pays = !input.cacheWarm || (estimate.paybackCalls !== null && estimate.paybackCalls <= down.max_payback_calls);
      if (down.requires_tests_passed && !f.testsPassedLast) {
        tier = current;
        rules.push("step_down_blocked:tests_not_passed");
      } else if (state.callsSinceSignal < down.quiet_calls) {
        tier = current;
        rules.push("step_down_blocked:not_quiet");
      } else if (!pays) {
        tier = current;
        rules.push("step_down_blocked:no_payback");
      } else {
        rules.push("step_down");
      }
    }

    // 6. No-switch (hysteresis): keep the model for a few calls after a switch, unless the cache is cold anyway.
    const ns = policy.no_switch;
    const coldException = ns.unless_cache_cold && !input.cacheWarm;
    if (tier !== current && state.callsSinceSwitch < ns.min_calls_between_switches && !coldException) {
      tier = current;
      rules.push("no_switch:too_soon");
    }
  }

  // 7. Cost ceiling: once the task has spent its budget, use the cheap tier.
  if (state.spentUsd >= policy.cost_ceiling_per_task_usd && tier !== "cheap") {
    tier = "cheap";
    rules.push("cost_ceiling");
  }

  // 8. Quota guard: a model with no request budget left gets no more requests, so a free-tier
  // daily limit is not burned halfway through a task.
  if (exhausted(input.budgetLeft, tier) && !exhausted(input.budgetLeft, other(tier))) {
    rules.push(`quota_guard:${tier}_exhausted`);
    tier = other(tier);
  }

  // 9. Floors last: sensitive paths keep a minimum tier, whatever came before.
  const floor = matchedFloor(policy, f);
  if (floor && TIER_RANK[tier] < TIER_RANK[floor.min]) {
    tier = floor.min;
    rules.push(`floor:${floor.path}`);
  }

  // A floor is never broken to save quota: if the tier it needs has no budget, the run stops.
  if (exhausted(input.budgetLeft, tier)) {
    rules.push("quota_guard:stop");
    return finish(tier, true);
  }

  return finish(tier);
}
