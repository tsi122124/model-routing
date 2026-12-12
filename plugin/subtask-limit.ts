// Loaded only into a sub-task's child Pi: allow at most SUBTASK_MAX_TURNS model requests, so a
// sub-task cannot spend more of the run's request budget than the parent allowed it.
// It stops in turn_start, which Pi fires before each model request. Stopping in turn_end, as
// Harbor's max-turns helper does, still lets one more turn start: in my held-out B runs a 9-turn
// cap gave 10 assistant messages, the last one aborted.
export default function (pi: any) {
  const maxTurns = Number(process.env.SUBTASK_MAX_TURNS ?? "0");
  if (!Number.isFinite(maxTurns) || maxTurns <= 0) return;
  let started = 0;
  pi.on("turn_start", (_event: any, ctx: any) => {
    started += 1;
    if (started > maxTurns) ctx.abort();
  });
}
