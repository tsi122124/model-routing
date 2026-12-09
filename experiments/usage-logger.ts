import { appendFileSync } from "node:fs";
import type { ExtensionAPI, ThinkingLevel } from "@earendil-works/pi-coding-agent";

// Measurement instrument, not the router. It records what the provider reported for
// every LLM call, and can change model or thinking level after a chosen turn, so I can
// measure (1) whether a mid-run change reaches the next call and (2) what it does to the cache.
const LOG_PATH = process.env.USAGE_LOG ?? "usage.jsonl";
// Counted in LLM calls across the whole session: Pi's turnIndex restarts at 0 on every
// agent run (retries, continuations), so it cannot identify one point in a session.
const SWITCH_AFTER_CALL = Number(process.env.SWITCH_AFTER_CALL ?? "-1");
const SWITCH_TO_MODEL = process.env.SWITCH_TO_MODEL; // "provider/model-id"
const SWITCH_TO_THINKING = process.env.SWITCH_TO_THINKING as ThinkingLevel | undefined;

function log(record: Record<string, unknown>): void {
  appendFileSync(LOG_PATH, JSON.stringify({ ts: new Date().toISOString(), ...record }) + "\n");
}

export default function (pi: ExtensionAPI) {
  let turnStartedAt = 0;
  let callCount = 0;
  let switched = false;

  pi.on("turn_start", async (event) => {
    turnStartedAt = Date.now();
    log({ event: "turn_start", turn: event.turnIndex });
  });

  pi.on("message_end", async (event) => {
    const message = event.message;
    if (message.role !== "assistant") return;
    callCount += 1;
    log({
      event: "llm_call",
      call: callCount,
      provider: message.provider,
      model: message.model,
      thinkingLevel: message.thinkingLevel,
      stopReason: message.stopReason,
      errorMessage: message.errorMessage,
      latencyMs: Date.now() - turnStartedAt,
      usage: message.usage,
    });
  });

  pi.on("turn_end", async (_event, ctx) => {
    if (switched || callCount < SWITCH_AFTER_CALL || SWITCH_AFTER_CALL < 0) return;
    switched = true;
    if (SWITCH_TO_MODEL) {
      const [provider, ...idParts] = SWITCH_TO_MODEL.split("/");
      const model = ctx.modelRegistry.find(provider, idParts.join("/"));
      const accepted = model ? await pi.setModel(model) : false;
      log({ event: "switch_requested", kind: "model", afterCall: callCount, to: SWITCH_TO_MODEL, found: Boolean(model), accepted });
    }
    if (SWITCH_TO_THINKING) {
      pi.setThinkingLevel(SWITCH_TO_THINKING);
      log({ event: "switch_requested", kind: "thinking", afterCall: callCount, to: SWITCH_TO_THINKING, now: pi.getThinkingLevel() });
    }
  });

  pi.on("model_select", async (event) => {
    log({
      event: "model_select",
      source: event.source,
      from: event.previousModel ? `${event.previousModel.provider}/${event.previousModel.id}` : null,
      to: `${event.model.provider}/${event.model.id}`,
    });
  });

  pi.on("thinking_level_select", async (event) => {
    log({ event: "thinking_level_select", from: event.previousLevel, to: event.level });
  });

  pi.on("session_compact", async () => {
    log({ event: "session_compact" });
  });
}
