// Prices a switch before it happens: what does the next call cost if I stay, and if I switch?
// Prices are per million tokens. The cache-hit share h is what this session actually observed on
// that model (O5: Gemini caches only part of the prefix), starting from the policy prior.
import type { Estimate, ModelSpec } from "./types.ts";

const PER_TOKEN = 1 / 1_000_000;

/** Input cost of sending a prefix of `tokens` to `model`. */
export function prefixCost(tokens: number, model: ModelSpec, warm: boolean, hitShare: number): number {
  const p = model.price_per_mtok;
  if (!warm) return tokens * (p.input + p.cache_write) * PER_TOKEN;
  return tokens * (hitShare * p.cache_read + (1 - hitShare) * p.input) * PER_TOKEN;
}

export function isCacheWarm(opts: { lastCallAt: number | null; now: number; ttlS: number; cacheCold: boolean }): boolean {
  if (opts.cacheCold || opts.lastCallAt === null) return false;
  return opts.now - opts.lastCallAt < opts.ttlS * 1000;
}

/**
 * Compare staying on `current` with switching to `target` for a prefix of `tokens`.
 * A switch always starts cold on the new model. Payback is how many later calls it takes for the
 * per-call saving to cover the extra cost of the switching call. null means it never pays back.
 */
export function estimateSwitch(opts: {
  tokens: number;
  current: ModelSpec;
  target: ModelSpec;
  currentWarm: boolean;
  currentHit: number;
  targetHit: number;
}): Estimate {
  const stayUsd = prefixCost(opts.tokens, opts.current, opts.currentWarm, opts.currentHit);
  const switchUsd = prefixCost(opts.tokens, opts.target, false, opts.targetHit);
  // After the switch, both sides would be warm. Saving per later call:
  const stayWarm = prefixCost(opts.tokens, opts.current, true, opts.currentHit);
  const targetWarm = prefixCost(opts.tokens, opts.target, true, opts.targetHit);
  const perCallSavingUsd = stayWarm - targetWarm;
  const extra = switchUsd - stayUsd;
  let paybackCalls: number | null;
  if (extra <= 0) paybackCalls = 0;
  else if (perCallSavingUsd <= 0) paybackCalls = null;
  else paybackCalls = extra / perCallSavingUsd;
  return { prefixTokens: opts.tokens, cacheWarm: opts.currentWarm, stayUsd, switchUsd, perCallSavingUsd, paybackCalls };
}

/** List-price cost of one reported call. */
export function callCost(usage: { input: number; cacheRead: number; cacheWrite: number; output: number }, model: ModelSpec): number {
  const p = model.price_per_mtok;
  return (usage.input * p.input + usage.cacheRead * p.cache_read + usage.cacheWrite * p.cache_write + usage.output * p.output) * PER_TOKEN;
}

/** Observed cache-hit share for a model, blended with the prior until enough tokens are seen. */
export function observedHitShare(seen: { cached: number; prompt: number }, prior: number, priorWeightTokens = 20_000): number {
  return (seen.cached + prior * priorWeightTokens) / (seen.prompt + priorWeightTokens);
}
