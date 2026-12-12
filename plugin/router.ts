// Router extension for Pi 1.8.0: wires the policy, engines and estimator into Pi.
// route() decides before every LLM request. message_end records what the provider reported.
// session_compact marks the cache cold. /route explains decisions, /route off pins one model.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { markForeignToolCalls, SKIP_SIGNATURE } from "./src/context.ts";
import { engineByName } from "./src/engines.ts";
import { callCost, isCacheWarm, observedHitShare, prefixCost } from "./src/estimator.ts";
import { decide, loadPolicy } from "./src/policy.ts";
import { estimateTokens, extractFeatures } from "./src/signals.ts";
import { buildSpec, chooseSubtaskTier, type SubtaskParams } from "./src/subtask.ts";
import type { Decision, ModelSpec, RouterState, Tier } from "./src/types.ts";
import { Type } from "typebox";

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));

/** Per-run settings written by the Harbor agent: where traces go, and this run's request budget. */
function readRunConfig(): { trace_dir?: string; request_budget?: Partial<Record<Tier, number | null>> } {
  const runConfig = join(PLUGIN_DIR, "run-config.json");
  return existsSync(runConfig) ? JSON.parse(readFileSync(runConfig, "utf8")) : {};
}

interface CallRecord {
  callIndex: number;
  tier: Tier;
  decision: Decision;
  messageCount: number;
  startedAt: number;
}

export default function (pi: any) {
  const policy = loadPolicy(join(PLUGIN_DIR, "policy.json"));
  const engine = engineByName(policy.engine);
  const runConfig = readRunConfig();
  const dir = runConfig.trace_dir ?? join(process.cwd(), ".router");
  const budget: Record<Tier, number | null> = { ...policy.request_budget, ...runConfig.request_budget };
  // Every request counts, retries included, because free tiers count failed requests too.
  const requestsSent: Record<Tier, number> = { cheap: 0, strong: 0 };
  const budgetLeft = (): Record<Tier, number | null> => ({
    cheap: budget.cheap === null ? null : budget.cheap - requestsSent.cheap,
    strong: budget.strong === null ? null : budget.strong - requestsSent.strong,
  });
  mkdirSync(dir, { recursive: true });
  const tracePath = join(dir, "traces.jsonl");
  const trace = (record: object) => appendFileSync(tracePath, JSON.stringify({ ts: new Date().toISOString(), ...record }) + "\n");

  // Per-process session data. Harbor runs one Pi session per process.
  let callIndex = 0;
  let pinned: Tier | null = null;
  let compactedSinceLastCall = false;
  // The last call the provider reported on. Warmth is judged from this, because message_end
  // cannot change the router state Pi stores from route().
  let lastReported: { at: number; tier: Tier } | null = null;
  let lastPrompt: { tokens: number; atMessageCount: number } | null = null;
  const seen: Record<Tier, { cached: number; prompt: number; output: number; calls: number; usd: number }> = {
    cheap: { cached: 0, prompt: 0, output: 0, calls: 0, usd: 0 },
    strong: { cached: 0, prompt: 0, output: 0, calls: 0, usd: 0 },
  };
  const pending = new Map<string, CallRecord>();
  const recent: CallRecord[] = [];
  let switches = 0;
  const latencies: number[] = [];

  const hitShare = (): Record<Tier, number> => ({
    cheap: observedHitShare(seen.cheap, policy.models.cheap.prior_cache_hit_share),
    strong: observedHitShare(seen.strong, policy.models.strong.prior_cache_hit_share),
  });
  const tierOf = (provider: string, id: string): Tier | null =>
    (Object.keys(policy.models) as Tier[]).find((t) => policy.models[t].provider === provider && policy.models[t].id === id) ?? null;

  trace({ type: "plugin_loaded", policy_version: policy.version, engine: engine.name, models: policy.models, request_budget: budget });

  pi.registerVirtualModel({
    provider: "router",
    id: "auto",
    name: "Auto (routed)",
    thinkingLevels: ["medium"],
    route(request: any, ctx: any) {
      // A new session has never switched, so the no-switch window starts already open.
      const state: RouterState = request.state ?? {
        tier: policy.start_tier, callsSinceSwitch: policy.no_switch.min_calls_between_switches, callsSinceSignal: 0,
        lastCallAt: null, cacheCold: true, spentUsd: 0, pinned: null,
      };
      state.pinned = pinned;
      state.spentUsd = seen.cheap.usd + seen.strong.usd;
      // Warm only if the last reported call ran on this same model, inside its TTL, with no compaction since.
      state.lastCallAt = lastReported?.tier === state.tier ? lastReported.at : null;
      state.cacheCold = compactedSinceLastCall || state.lastCallAt === null;
      callIndex += 1;

      // Prefix for this call: last reported prompt + everything added since (assistant output, tool results).
      const added = lastPrompt ? estimateTokens(request.messages.slice(lastPrompt.atMessageCount)) : null;
      // Before any report, add the measured system prompt and tools overhead that messages do not hold.
      const prefixTokens = lastPrompt && added !== null
        ? lastPrompt.tokens + added
        : estimateTokens(request.messages) + policy.first_call_overhead_tokens;

      const features = extractFeatures(request.messages, {
        callIndex, reason: request.reason, failedWindow: policy.step_up.failed_commands.window, lastPromptTokens: prefixTokens,
      });
      const cacheWarm = isCacheWarm({ lastCallAt: state.lastCallAt, now: Date.now(), ttlS: policy.models[state.tier].cache_ttl_s, cacheCold: state.cacheCold });
      const failedError: string | null = request.failed?.message?.errorMessage ?? null;
      const decision = decide({ policy, engine, features, state, failedError, cacheWarm, hitShare: hitShare(), budgetLeft: budgetLeft() });
      const engineSuggestion = engine.suggest(features, state.tier);

      if (decision.stop) {
        trace({ type: "quota_stop", call: callIndex, reason: request.reason, rules_fired: decision.rulesFired, requests_sent: requestsSent, request_budget: budget });
        throw new Error(`router: request budget used up (sent ${JSON.stringify(requestsSent)}, budget ${JSON.stringify(budget)}). Stopping instead of exceeding the free-tier quota.`);
      }
      requestsSent[decision.tier] += 1;

      const anySignal = features.failedCommandsInWindow >= policy.step_up.failed_commands.count || features.testsFailingAfterEdit ||
        features.maxEditsSameFile >= policy.step_up.repeated_edits_same_file;
      const next: RouterState = {
        ...state,
        tier: decision.tier,
        callsSinceSwitch: decision.switched ? 0 : state.callsSinceSwitch + 1,
        callsSinceSignal: anySignal ? 0 : state.callsSinceSignal + 1,
      };
      compactedSinceLastCall = false;
      if (decision.switched) switches += 1;

      const spec = policy.models[decision.tier];
      const model = ctx.modelRegistry.find(spec.provider, spec.id);
      if (!model) throw new Error(`router: ${spec.provider}/${spec.id} is not in Pi's model catalog`);

      const record: CallRecord = { callIndex, tier: decision.tier, decision, messageCount: request.messages.length, startedAt: Date.now() };
      pending.set(`${spec.provider}/${spec.id}`, record);
      recent.push(record);
      if (recent.length > 20) recent.shift();

      trace({
        type: "decision",
        call: callIndex,
        reason: request.reason,
        engine: { name: engine.name, input: features, output: engineSuggestion },
        rules_fired: decision.rulesFired,
        from: state.tier,
        to: decision.tier,
        switched: decision.switched,
        model: `${spec.provider}/${spec.id}`,
        thinking: spec.thinking,
        estimate: decision.estimate,
        requests_sent: { ...requestsSent },
        state_before: state,
      });
      return { model, thinkingLevel: spec.thinking, state: next };
    },
  });


  // Level 2: sub-tasks. The child Pi gets only the written spec, so its context starts cold and
  // the model is chosen once at the start with no switch cost. Its requests count against this
  // run's budget, and its usage goes into the receipt.
  let subtasks = 0;
  if (policy.subtask?.enabled) {
    pi.registerTool({
      name: "subtask",
      label: "Sub-task",
      description: "Hand one self-contained piece of work to a fresh agent that sees only the spec you write here, not this conversation. Returns its summary.",
      promptSnippet: "Delegate a self-contained piece of work to a fresh agent with a written spec",
      promptGuidelines: [
        "Use subtask only for a self-contained piece of work with a clear done-when check, such as one function or one file. The subtask agent cannot see this conversation, so put the goal, the files, what was tried and the check in its spec.",
      ],
      parameters: Type.Object({
        goal: Type.String({ description: "What the sub-task must achieve, in one or two sentences." }),
        files: Type.Array(Type.String(), { description: "Paths of the files the sub-task needs." }),
        tried: Type.Optional(Type.String({ description: "What has already been tried, and what happened." })),
        constraints: Type.Optional(Type.String({ description: "Rules the sub-task must keep, e.g. do not change tests." })),
        acceptance: Type.String({ description: "How the sub-task knows it is done, e.g. a test command that must pass." }),
      }),
      async execute(_toolCallId: string, params: SubtaskParams, signal: AbortSignal) {
        subtasks += 1;
        const id = subtasks;
        const choice = chooseSubtaskTier(policy, params, budgetLeft());
        if (choice.stop) {
          trace({ type: "subtask_refused", subtask: id, rules_fired: choice.rulesFired, requests_sent: { ...requestsSent }, request_budget: budget });
          return { content: [{ type: "text", text: "subtask refused: no request budget left for any allowed model." }], details: { refused: true } };
        }
        const spec = buildSpec(params);
        const model = policy.models[choice.tier];
        const left = budgetLeft()[choice.tier];
        const maxTurns = left === null ? policy.subtask.max_turns : Math.min(policy.subtask.max_turns, left);
        trace({
          type: "subtask_start", subtask: id, tier: choice.tier, model: `${model.provider}/${model.id}`, rules_fired: choice.rulesFired,
          context: "written spec only, no parent history", spec_tokens_estimate: estimateTokens([{ content: spec }]), max_turns: maxTurns,
        });
        const child = await runChild(spec, model, maxTurns, signal);
        requestsSent[choice.tier] += child.requests;
        const usd = callCost(child.usage, model);
        Object.assign(seen[choice.tier], {
          cached: seen[choice.tier].cached + child.usage.cacheRead,
          prompt: seen[choice.tier].prompt + child.usage.input + child.usage.cacheRead + child.usage.cacheWrite,
          output: seen[choice.tier].output + child.usage.output, calls: seen[choice.tier].calls + child.requests, usd: seen[choice.tier].usd + usd,
        });
        trace({
          type: "subtask_end", subtask: id, model: `${model.provider}/${model.id}`, requests: child.requests, usage: child.usage,
          list_cost_usd: usd, exit_code: child.exitCode, answered: child.finalText.length > 0, stderr_tail: child.stderrTail,
        });
        return {
          content: [{ type: "text", text: child.finalText || "(the sub-task ended without a summary)" }],
          details: { tier: choice.tier, requests: child.requests, list_cost_usd: usd },
        };
      },
    });
  }

  // After each call: what the provider reported, priced at list price, next to the estimate.
  pi.on("message_end", (event: any, ctx: any) => {
    const message = event.message;
    if (message?.role !== "assistant" || !message.usage) return;
    const tier = tierOf(message.provider, message.model);
    if (!tier) return;
    const usage = { input: message.usage.input ?? 0, cacheRead: message.usage.cacheRead ?? 0, cacheWrite: message.usage.cacheWrite ?? 0, output: message.usage.output ?? 0 };
    const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
    const usd = callCost(usage, policy.models[tier]);
    Object.assign(seen[tier], {
      cached: seen[tier].cached + usage.cacheRead, prompt: seen[tier].prompt + promptTokens,
      output: seen[tier].output + usage.output, calls: seen[tier].calls + 1, usd: seen[tier].usd + usd,
    });
    const record = pending.get(`${message.provider}/${message.model}`);
    const estimatedInputUsd = record ? (record.decision.switched ? record.decision.estimate.switchUsd : record.decision.estimate.stayUsd) : null;
    const actualInputUsd = callCost({ ...usage, output: 0 }, policy.models[tier]);
    // The next prefix holds this prompt, this reply, and whatever comes after this assistant message.
    if (record) lastPrompt = { tokens: promptTokens + usage.output, atMessageCount: record.messageCount + 1 };
    lastReported = { at: Date.now(), tier };
    // Latency is measured and checked against the policy target. The target is reported, not routed on.
    const latencyMs = record ? Date.now() - record.startedAt : null;
    if (latencyMs !== null) latencies.push(latencyMs);
    trace({
      type: "usage",
      call: record?.callIndex ?? null,
      model: `${message.provider}/${message.model}`,
      stop_reason: message.stopReason,
      usage,
      estimated_prefix_tokens: record?.decision.estimate.prefixTokens ?? null,
      reported_prompt_tokens: promptTokens,
      estimated_input_usd: estimatedInputUsd,
      actual_input_usd: actualInputUsd,
      list_cost_usd: usd,
      latency_ms: latencyMs,
      latency_over_target: latencyMs !== null ? latencyMs > policy.latency_target_ms_per_call : null,
    });
    pending.delete(`${message.provider}/${message.model}`);
  });

  // Gemini-format payloads only (they carry `contents`). See src/context.ts for why.
  pi.on("before_provider_request", (event: any) => {
    const payload = event.payload;
    if (!Array.isArray(payload?.contents)) return undefined;
    const { contents, patchedSteps } = markForeignToolCalls(payload.contents);
    if (patchedSteps === 0) return undefined;
    trace({ type: "context_patch", call: callIndex, patched_steps: patchedSteps, marker: SKIP_SIGNATURE });
    return { ...payload, contents };
  });

  // Compaction rewrites the prefix, so the next call is a cache miss whatever model it uses.
  pi.on("session_compact", (event: any) => {
    compactedSinceLastCall = true;
    trace({ type: "compaction", reason: event.reason, will_retry: event.willRetry });
  });

  pi.registerCommand("route", {
    description: "Explain recent routing decisions. '/route off [cheap|strong]' pins one model, '/route on' resumes routing.",
    handler: async (args: string, ctx: any) => {
      const [command, tierArg] = (args ?? "").trim().split(/\s+/);
      if (command === "off") {
        pinned = tierArg === "cheap" || tierArg === "strong" ? tierArg : "strong";
        trace({ type: "routing_off", pinned });
        ctx.ui.notify(`Routing off. Every call now uses ${policy.models[pinned].id}.`, "info");
        return;
      }
      if (command === "on") {
        pinned = null;
        trace({ type: "routing_on" });
        ctx.ui.notify("Routing on.", "info");
        return;
      }
      ctx.ui.notify(explain(recent.slice(-5), policy), "info");
    },
  });

  // Receipt at the end of the task. Rewritten each time the agent settles, so the last one is final.
  pi.on("agent_settled", () => {
    const receipt = buildReceipt();
    writeFileSync(join(dir, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
    trace({ type: "receipt", ...receipt });
  });

  function buildReceipt() {
    const total = seen.cheap.usd + seen.strong.usd;
    const prompt = seen.cheap.prompt + seen.strong.prompt;
    const cached = seen.cheap.cached + seen.strong.cached;
    // Estimate only: the same prompt and output tokens priced on the strong model, at its cache-hit share.
    const strongHit = hitShare().strong;
    const pinnedStrongUsd = (["cheap", "strong"] as Tier[]).reduce((sum, t) =>
      sum + prefixCost(seen[t].prompt, policy.models.strong, true, strongHit) + seen[t].output * policy.models.strong.price_per_mtok.output / 1_000_000, 0);
    return {
      policy_version: policy.version,
      engine: engine.name,
      model_mix: { cheap: seen.cheap.calls, strong: seen.strong.calls },
      requests_sent: { ...requestsSent },
      request_budget: budget,
      subtasks,
      switches,
      median_latency_ms: median(latencies),
      calls_over_latency_target: latencies.filter((ms) => ms > policy.latency_target_ms_per_call).length,
      list_cost_usd: total,
      cache_hit_rate: prompt > 0 ? cached / prompt : null,
      estimated_cost_if_pinned_strong_usd: pinnedStrongUsd,
      estimate_note: "Estimate: same tokens priced on the strong model at its cache-hit share. Not a measured run.",
    };
  }
}

interface ChildResult {
  finalText: string;
  requests: number;
  usage: { input: number; cacheRead: number; cacheWrite: number; output: number };
  exitCode: number | null;
  stderrTail: string;
}

/** Run a child Pi on the spec, the way Pi's examples/extensions/subagent does: JSON mode, no session. */
function runChild(spec: string, model: ModelSpec, maxTurns: number, signal?: AbortSignal): Promise<ChildResult> {
  const args = ["--mode", "json", "-p", "--no-session", "--provider", model.provider, "--model", model.id,
    "--thinking", model.thinking, "--extension", join(PLUGIN_DIR, "subtask-limit.ts"), spec];
  const script = process.argv[1];
  const [command, commandArgs] = script && existsSync(script) ? [process.execPath, [script, ...args]] : ["pi", args];
  const result: ChildResult = { finalText: "", requests: 0, usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, exitCode: null, stderrTail: "" };
  return new Promise((resolve) => {
    const proc = spawn(command, commandArgs, { env: { ...process.env, SUBTASK_MAX_TURNS: String(maxTurns) }, stdio: ["ignore", "pipe", "pipe"] });
    let buffer = "";
    proc.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        let event: any;
        try { event = JSON.parse(line); } catch { continue; }
        const message = event?.message;
        if (event?.type !== "message_end" || message?.role !== "assistant") continue;
        const u = message.usage ?? {};
        // subtask-limit.ts aborts the next turn in turn_start, before its request is sent. Pi still
        // emits an aborted assistant message with zero usage for it, which is not a request.
        const notSent = message.stopReason === "aborted" && !u.input && !u.output && !u.cacheRead && !u.cacheWrite;
        if (notSent) continue;
        result.requests += 1;
        result.usage.input += u.input ?? 0;
        result.usage.cacheRead += u.cacheRead ?? 0;
        result.usage.cacheWrite += u.cacheWrite ?? 0;
        result.usage.output += u.output ?? 0;
        const text = (message.content ?? []).filter((b: any) => b?.type === "text").map((b: any) => b.text).join("\n").trim();
        if (text) result.finalText = text;
      }
    });
    proc.stderr.on("data", (chunk: Buffer) => { result.stderrTail = (result.stderrTail + chunk.toString()).slice(-500); });
    signal?.addEventListener("abort", () => proc.kill("SIGTERM"), { once: true });
    proc.on("error", (error) => { result.stderrTail = String(error); resolve(result); });
    proc.on("close", (code) => { result.exitCode = code; resolve(result); });
  });
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Plain-words explanation of decisions, for /route. */
export function explain(records: CallRecord[], policy: { models: Record<Tier, { id: string }> }): string {
  if (records.length === 0) return "No routing decisions yet.";
  return records
    .map((r) => {
      const model = policy.models[r.tier].id;
      const why = r.decision.rulesFired.length > 0 ? r.decision.rulesFired.join(", ") : "engine suggestion, no rule changed it";
      const move = r.decision.switched ? `switched to ${model}` : `stayed on ${model}`;
      const cost = `stay $${r.decision.estimate.stayUsd.toFixed(4)} vs switch $${r.decision.estimate.switchUsd.toFixed(4)}`;
      return `Call ${r.callIndex}: ${move} because ${why} (${cost}).`;
    })
    .join("\n");
}
