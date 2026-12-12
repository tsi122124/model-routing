# Memo: should Copperline route Pi between a cheap and a strong model?

**To:** VP Engineering, Copperline. **From:** Tsion. **Date:** 2026-12-12.

## Recommendation

**Do not roll the router out to all engineers yet.** Run it for 2 weeks on paid keys, logging only, on one team's real tasks, and decide with that data.

The router works and is safe to run. Its cost estimates hold, it never broke a model switch, and every decision is traced. But my evaluation is too small, and too limited by free-tier errors, to show that it saves money without losing quality.

## What I measured

Five held-out coding tasks, one attempt each. Costs are at list price, because I ran on free tiers.

- **Solved:** the router solved 1 of 5. The strong model alone solved 0, and the cheap model alone solved 0. One task is within chance.
- **Total cost:** the router cost **13% more** in total than the strong model alone, $0.25 against $0.22. That is mainly because the strong-only runs were cut short by provider errors.
- **Same amount of work:** on the 3 tasks where both did about the same number of calls, the router cost **9%, 15% and 41% less**.
- **Why runs ended:** every router and strong-model run ended on a Google free-tier error, either overload or a per-minute token limit. None stopped because the agent was done.

## Why it is not ready

1. **The savings are not proven.** They come from 3 tasks, and mostly from the first 9 calls running cheap.
2. **The caps decided the routing.** My free-tier budget allowed only 9 cheap calls per task. After that, the router could not step back down, even though it tried to 22 times after tests passed.
3. **Two parts are untested on real work.** No task touched payments or auth code, so the safety floors are only unit-tested. Hand-off to a fresh sub-agent is built but was not in these runs.

## What the trial should fix and measure

- **Fix:**
  - pace calls under each provider's tokens-per-minute limit
  - keep a reserve of cheap calls so a failed request can move to the other provider
  - make Pi retry rate limits instead of stopping
- **Measure:**
  - pass rate and cost per solved task against the strong model alone, on at least 50 tasks
  - how often the router steps down, and whether those steps cost quality
- **Decide:** go if cost per solved task falls by 20% or more with no fall in pass rate. Otherwise, stay on one model.

## Findings worth knowing now, routing or not

- **Gemini and Pi.** Switching to Gemini in the middle of a Pi task fails, because Pi sends the earlier tool calls with no signature. I fixed it with a marker Google documents. The open risk is whether that marker lowers answer quality, which Google warns it might.
- **Pi and rate limits.** Pi treats Gemini's per-minute limit as permanent and stops the task. Teams on Gemini will lose work to this until Pi changes.
- **Harbor and Gemini keys.** Harbor 0.28.0 passes Gemini keys under a name Pi does not read. Anyone evaluating Pi on Gemini with Harbor needs the small fix in this repo.

Details: [RESULTS.md](RESULTS.md), [CLAIMS.md](CLAIMS.md), [KNOWN_GAPS.md](KNOWN_GAPS.md).
