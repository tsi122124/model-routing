import assert from "node:assert/strict";
import { test } from "node:test";
import { markForeignToolCalls, SKIP_SIGNATURE } from "../src/context.ts";
import { extractFeatures } from "../src/signals.ts";

const call = (name: string) => ({ functionCall: { name, args: {} } });

test("a tool-call step from another model gets the marker on its first call only", () => {
  const { contents, patchedSteps } = markForeignToolCalls([
    { role: "user", parts: [{ text: "Fix the bug." }] },
    { role: "model", parts: [{ text: "Looking." }, call("bash"), call("read")] },
  ]);
  assert.equal(patchedSteps, 1);
  assert.equal(contents[1].parts[0].thoughtSignature, undefined);
  assert.equal(contents[1].parts[1].thoughtSignature, SKIP_SIGNATURE);
  assert.equal(contents[1].parts[2].thoughtSignature, undefined);
});

test("Gemini's own signed steps and user turns are left untouched", () => {
  const input = [
    { role: "user", parts: [{ text: "Fix the bug." }] },
    { role: "model", parts: [{ ...call("bash"), thoughtSignature: "c2lnbmVk" }, call("read")] },
    { role: "model", parts: [{ text: "Done." }] },
  ];
  const { contents, patchedSteps } = markForeignToolCalls(input);
  assert.equal(patchedSteps, 0);
  assert.deepEqual(contents, input);
});

// Pi 1.8.0 message shapes: tool calls on assistant messages, results as toolResult messages.
let id = 0;
const bash = (command: string, isError: boolean) => {
  id += 1;
  return [
    { role: "assistant", content: [{ type: "toolCall", id: `c${id}`, name: "bash", arguments: { command } }] },
    { role: "toolResult", toolCallId: `c${id}`, toolName: "bash", isError, content: [{ type: "text", text: isError ? "1 failed" : "ok" }] },
  ];
};
const edit = (path: string) => {
  id += 1;
  return [
    { role: "assistant", content: [{ type: "toolCall", id: `c${id}`, name: "edit", arguments: { path } }] },
    { role: "toolResult", toolCallId: `c${id}`, toolName: "edit", isError: false, content: [{ type: "text", text: "edited" }] },
  ];
};
const opts = { callIndex: 5, reason: "continuation", failedWindow: 3, lastPromptTokens: null };

test("failing test runs before the first edit are reproduction, not failed commands", () => {
  const f = extractFeatures([{ role: "user", content: "Fix it." }, ...bash("pytest tests/", true), ...bash("pytest tests/ -k one", true)], opts);
  assert.equal(f.failedCommandsInWindow, 0);
});

test("failing commands after an edit still count", () => {
  const f = extractFeatures([{ role: "user", content: "Fix it." }, ...edit("src/a.py"), ...bash("pytest tests/", true), ...bash("python run.py", true)], opts);
  assert.equal(f.failedCommandsInWindow, 2);
});

test("a failing non-test command before any edit still counts", () => {
  const f = extractFeatures([{ role: "user", content: "Fix it." }, ...bash("cat missing.txt", true)], opts);
  assert.equal(f.failedCommandsInWindow, 1);
});
