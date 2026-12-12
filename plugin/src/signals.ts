// Turns Pi's conversation messages into router features.
// Message shapes follow Pi 1.8.0 sessions: assistant content holds {type:"toolCall", id, name, arguments},
// and tool results are {role:"toolResult", toolCallId, toolName, content, isError}.
import type { Features } from "./types.ts";

const TEST_COMMAND = /\b(pytest|py\.test|tox|nox|unittest|npm (run )?test|yarn test|pnpm test|go test|cargo test|mvn test|gradle test)\b/;
const EDIT_TOOLS = new Set(["edit", "write", "multi_edit", "apply_patch"]);
const PATH_KEYS = ["path", "file_path", "filePath", "file"];

interface ToolEvent {
  name: string;
  args: Record<string, unknown>;
  isError: boolean;
  output: string;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: any) => (block?.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join("\n");
}

/** Pair each tool call with its result, in conversation order. */
export function toolEvents(messages: any[]): ToolEvent[] {
  const calls = new Map<string, { name: string; args: Record<string, unknown> }>();
  const events: ToolEvent[] = [];
  for (const message of messages) {
    if (message?.role === "assistant" && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block?.type === "toolCall" && typeof block.id === "string") {
          calls.set(block.id, { name: String(block.name), args: block.arguments ?? {} });
        }
      }
    } else if (message?.role === "toolResult") {
      const call = calls.get(message.toolCallId);
      events.push({
        name: call?.name ?? String(message.toolName),
        args: call?.args ?? {},
        isError: Boolean(message.isError),
        output: textOf(message.content),
      });
    }
  }
  return events;
}

function pathOf(args: Record<string, unknown>): string | null {
  for (const key of PATH_KEYS) {
    if (typeof args[key] === "string") return args[key] as string;
  }
  return null;
}

function isTestRun(event: ToolEvent): boolean {
  return event.name === "bash" && TEST_COMMAND.test(String(event.args.command ?? ""));
}

/** A test run failed if the command errored or its output reports failures. */
export function testFailed(event: ToolEvent): boolean {
  return event.isError || /\b\d+ failed\b|\bFAILED\b|\bERRORS?\b/.test(event.output);
}

export function firstUserMessage(messages: any[]): string {
  const first = messages.find((m) => m?.role === "user");
  return first ? textOf(first.content) : "";
}

/** Rough token count: about 4 characters per token. Used only when no usage is known yet. */
export function estimateTokens(messages: any[]): number {
  let chars = 0;
  for (const message of messages) chars += JSON.stringify(message?.content ?? "").length;
  return Math.ceil(chars / 4);
}

export function extractFeatures(
  messages: any[],
  opts: { callIndex: number; reason: string; failedWindow: number; lastPromptTokens: number | null },
): Features {
  const events = toolEvents(messages);
  // Running the tests before any edit, to see the bug, is expected to fail. It is not a struggle signal.
  const firstEdit = events.findIndex((e) => EDIT_TOOLS.has(e.name));
  const isReproduction = (index: number) => isTestRun(events[index]) && (firstEdit < 0 || index < firstEdit);
  const windowStart = Math.max(0, events.length - opts.failedWindow);
  let failedCommandsInWindow = 0;
  for (let i = windowStart; i < events.length; i++) {
    if (events[i].name === "bash" && events[i].isError && !isReproduction(i)) failedCommandsInWindow += 1;
  }

  const editCounts = new Map<string, number>();
  const touched = new Set<string>();
  let editsSoFar = 0;
  let lastEditIndex = -1;
  let lastTestIndex = -1;
  events.forEach((event, index) => {
    const path = pathOf(event.args);
    if (path) touched.add(path);
    if (EDIT_TOOLS.has(event.name)) {
      editsSoFar += 1;
      lastEditIndex = index;
      if (path) editCounts.set(path, (editCounts.get(path) ?? 0) + 1);
    }
    if (isTestRun(event)) {
      lastTestIndex = index;
      // A passing test run resets the repeated-edit counter.
      if (!testFailed(event)) editCounts.clear();
    }
  });

  const lastTest = lastTestIndex >= 0 ? events[lastTestIndex] : null;
  const testsFailingAfterEdit = lastTest !== null && lastEditIndex >= 0 && lastTestIndex > lastEditIndex && testFailed(lastTest);

  return {
    callIndex: opts.callIndex,
    reason: opts.reason,
    prefixTokens: opts.lastPromptTokens ?? estimateTokens(messages),
    failedCommandsInWindow,
    testsFailingAfterEdit,
    testsPassedLast: lastTest !== null && !testFailed(lastTest),
    maxEditsSameFile: Math.max(0, ...editCounts.values()),
    editsSoFar,
    touchedPaths: [...touched],
    firstUserMessage: firstUserMessage(messages),
  };
}
