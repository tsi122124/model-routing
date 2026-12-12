// Shared types. Pure data, no Pi imports, so the logic can be unit-tested with plain Node.

export type Tier = "cheap" | "strong";

export interface Price {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

export interface ModelSpec {
  provider: string;
  id: string;
  thinking: string;
  price_per_mtok: Price;
  price_source: string;
  cache_ttl_s: number;
  prior_cache_hit_share: number;
}

export interface Policy {
  version: string;
  enabled: boolean;
  engine: string;
  start_tier: Tier;
  models: Record<Tier, ModelSpec>;
  cost_ceiling_per_task_usd: number;
  latency_target_ms_per_call: number;
  floors: { paths: string[]; min_tier: Tier }[];
  step_up: {
    failed_commands: { count: number; window: number };
    failing_tests_after_edit: boolean;
    repeated_edits_same_file: number;
  };
  step_down: { requires_tests_passed: boolean; quiet_calls: number; max_payback_calls: number };
  no_switch: { min_calls_between_switches: number; unless_cache_cold: boolean };
  retry_failover: { on_errors: string[] };
  /** Most requests one run may send to each model. null means no limit. run-config.json can override it. */
  request_budget: Record<Tier, number | null>;
  /** System prompt and tool definitions, added to the first call's estimate only. */
  first_call_overhead_tokens: number;
  /** Level 2: sub-tasks in a fresh Pi with a written spec. */
  subtask: { enabled: boolean; default_tier: Tier; max_turns: number };
}

/** What the router can see about the session before a call. Built by signals.ts. */
export interface Features {
  callIndex: number;
  reason: string;
  prefixTokens: number;
  failedCommandsInWindow: number;
  testsFailingAfterEdit: boolean;
  testsPassedLast: boolean;
  maxEditsSameFile: number;
  editsSoFar: number;
  touchedPaths: string[];
  firstUserMessage: string;
}

export interface Suggestion {
  tier: Tier;
  confidence: number;
  reason: string;
}

export interface Engine {
  name: string;
  suggest(features: Features, current: Tier): Suggestion;
}

/** Router state kept by Pi on the session branch (survives compaction). */
export interface RouterState {
  tier: Tier;
  callsSinceSwitch: number;
  callsSinceSignal: number;
  lastCallAt: number | null;
  cacheCold: boolean;
  spentUsd: number;
  pinned: Tier | null;
}

export interface Estimate {
  prefixTokens: number;
  cacheWarm: boolean;
  stayUsd: number;
  switchUsd: number;
  perCallSavingUsd: number;
  paybackCalls: number | null;
}

export interface Decision {
  tier: Tier;
  rulesFired: string[];
  estimate: Estimate;
  switched: boolean;
  /** True when no allowed model has request budget left. The router then ends the run. */
  stop: boolean;
}
