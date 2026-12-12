// Context integrity for a switch into Gemini.
// Pi 1.8.0 (pi-ai google-shared.js) drops thought signatures that came from another model, so that
// model's tool calls reach Gemini with none, and Gemini 3+ rejects the request with a 400
// "missing thought_signature". Google documents a marker for history "from a model that does not
// include thought signatures": https://ai.google.dev/gemini-api/docs/thought-signatures
// It is a last resort that can lower quality, so it goes only on the first tool call of a step where
// no part has a signature, which is a step another model wrote. Gemini's own steps are left untouched.

export const SKIP_SIGNATURE = "skip_thought_signature_validator";

export function markForeignToolCalls(contents: any[]): { contents: any[]; patchedSteps: number } {
  let patchedSteps = 0;
  const patched = contents.map((content) => {
    if (content?.role !== "model" || !Array.isArray(content.parts)) return content;
    if (content.parts.some((part: any) => part?.thoughtSignature)) return content;
    const first = content.parts.findIndex((part: any) => part?.functionCall);
    if (first < 0) return content;
    patchedSteps += 1;
    const parts = content.parts.map((part: any, i: number) => (i === first ? { ...part, thoughtSignature: SKIP_SIGNATURE } : part));
    return { ...content, parts };
  });
  return { contents: patched, patchedSteps };
}
