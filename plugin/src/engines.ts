// Two engines, one interface. Neither calls an LLM.
// An engine only suggests. The policy (policy.ts) decides, so an engine can never break a floor.
import type { Engine, Features, Suggestion, Tier } from "./types.ts";

/**
 * E1 session_rules: reads how the session is going.
 * Trouble in the run (failed commands, failing tests, repeated edits) suggests the strong model.
 * A calm run with passing tests suggests the cheap model. Otherwise keep the current tier.
 */
export const sessionRules: Engine = {
  name: "session_rules",
  suggest(f: Features, current: Tier): Suggestion {
    if (f.testsFailingAfterEdit) return { tier: "strong", confidence: 0.8, reason: "tests fail after an edit" };
    if (f.failedCommandsInWindow >= 2) return { tier: "strong", confidence: 0.7, reason: "several recent commands failed" };
    if (f.maxEditsSameFile >= 3) return { tier: "strong", confidence: 0.6, reason: "same file edited 3+ times without passing tests" };
    if (f.testsPassedLast) return { tier: "cheap", confidence: 0.7, reason: "last test run passed" };
    return { tier: current, confidence: 0.5, reason: "no signal, keep current tier" };
  },
};

/**
 * E2 plan_then_build: strong model to read the code and plan, cheap model once editing starts.
 * The idea follows Pi's example jev-router.ts (plan strong, switch once), without the Jev classifier.
 */
export const planThenBuild: Engine = {
  name: "plan_then_build",
  suggest(f: Features): Suggestion {
    if (f.editsSoFar === 0) return { tier: "strong", confidence: 0.6, reason: "no edit yet, still exploring and planning" };
    return { tier: "cheap", confidence: 0.6, reason: "first edit made, building on the plan" };
  },
};

export const ENGINES: Record<string, Engine> = {
  [sessionRules.name]: sessionRules,
  [planThenBuild.name]: planThenBuild,
};

export function engineByName(name: string): Engine {
  const engine = ENGINES[name];
  if (!engine) throw new Error(`router: unknown engine "${name}" in policy (known: ${Object.keys(ENGINES).join(", ")})`);
  return engine;
}
