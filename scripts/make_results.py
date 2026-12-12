"""Build the results tables from Harbor run folders. Every number comes from a file under runs/.

Sources per run (runs/<config>-<task>/<trial>/):
  result.json                   reward, exception, timings (Harbor)
  agent/pi/sessions/*.jsonl     one assistant message per LLM request: model, usage, timestamp (Pi)
  agent/router/receipt.json     Best only: switches, requests sent (router)

Cost is list price from plugin/policy.json for both models, because the free tiers bill $0.
Latency per call is the time from the session entry before an assistant message to that message.

Usage: python scripts/make_results.py [--runs runs] [--tasks id ...] [--out results.json]
"""

import argparse
import json
import re
import statistics
from datetime import datetime
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
CONFIGS = ("A", "B", "Best")


def heldout_ids() -> list[str]:
    text = (REPO / "HELDOUT.md").read_text(encoding="utf-8")
    return list(dict.fromkeys(re.findall(r"^\s*([\w.-]+__[\w.-]+):", text, flags=re.MULTILINE)))


def prices() -> dict[str, dict[str, float]]:
    policy = json.loads((REPO / "plugin" / "policy.json").read_text(encoding="utf-8"))
    return {f"{m['provider']}/{m['id']}": m["price_per_mtok"] for m in policy["models"].values()}


def ts(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def trial_dir(job: Path) -> Path | None:
    trials = [p for p in job.iterdir() if p.is_dir()] if job.is_dir() else []
    return trials[0] if len(trials) == 1 else None


def read_trial(trial: Path, price_table: dict) -> dict:
    result = json.loads((trial / "result.json").read_text(encoding="utf-8"))
    exception = (result.get("exception_info") or {}).get("exception_type")
    rewards = (result.get("verifier_result") or {}).get("rewards") or {}
    reward = rewards.get("reward")
    finished = result.get("finished_at")

    calls, latencies, models_in_order = [], [], []
    cost = {"uncached_input": 0.0, "cached_input": 0.0, "output": 0.0}
    tokens = {"input": 0, "cache_read": 0, "cache_write": 0, "output": 0}
    unpriced = set()
    for session in sorted((trial / "agent" / "pi" / "sessions").glob("*.jsonl")):
        previous_at = None
        for line in session.read_text(encoding="utf-8").splitlines():
            entry = json.loads(line)
            at = entry.get("timestamp")
            message = entry.get("message") or {}
            if message.get("role") == "assistant" and message.get("provider") != "router":
                model = f"{message.get('provider')}/{message.get('model')}"
                usage = message.get("usage") or {}
                calls.append({"model": model, "stop": message.get("stopReason")})
                models_in_order.append(model)
                if previous_at and at:
                    latencies.append((ts(at) - ts(previous_at)).total_seconds() * 1000)
                price = price_table.get(model)
                if price is None:
                    unpriced.add(model)
                else:
                    cost["uncached_input"] += usage.get("input", 0) * price["input"] / 1e6 + usage.get("cacheWrite", 0) * price["cache_write"] / 1e6
                    cost["cached_input"] += usage.get("cacheRead", 0) * price["cache_read"] / 1e6
                    cost["output"] += usage.get("output", 0) * price["output"] / 1e6
                tokens["input"] += usage.get("input", 0)
                tokens["cache_read"] += usage.get("cacheRead", 0)
                tokens["cache_write"] += usage.get("cacheWrite", 0)
                tokens["output"] += usage.get("output", 0)
            if at:
                previous_at = at

    prompt = tokens["input"] + tokens["cache_read"] + tokens["cache_write"]
    receipt_path = trial / "agent" / "router" / "receipt.json"
    receipt = json.loads(receipt_path.read_text(encoding="utf-8")) if receipt_path.exists() else None
    return {
        "trial": str(trial.relative_to(REPO)) if trial.is_relative_to(REPO) else str(trial),
        "finished": finished is not None,
        "exception": exception,
        "reward": reward,
        "passed": reward is not None and reward >= 1.0,
        "wall_clock_s": (ts(finished) - ts(result["started_at"])).total_seconds() if finished else None,
        "llm_requests": len(calls),
        "error_responses": sum(1 for c in calls if c["stop"] == "error"),
        "models": sorted(set(models_in_order)),
        "switches": sum(1 for a, b in zip(models_in_order, models_in_order[1:]) if a != b),
        "cost_usd": {k: round(v, 6) for k, v in cost.items()},
        "tokens": tokens,
        "cache_hit_rate": tokens["cache_read"] / prompt if prompt else None,
        "latencies_ms": latencies,
        "unpriced_models": sorted(unpriced),
        "router_receipt": receipt,
    }


def summarize(trials: list[dict]) -> dict:
    done = [t for t in trials if t["finished"]]
    passed = [t for t in done if t["passed"]]
    cost = {k: sum(t["cost_usd"][k] for t in done) for k in ("uncached_input", "cached_input", "output")}
    tokens = {k: sum(t["tokens"][k] for t in done) for k in ("input", "cache_read", "cache_write")}
    prompt = sum(tokens.values())
    latencies = [ms for t in done for ms in t["latencies_ms"]]
    walls = [t["wall_clock_s"] for t in done if t["wall_clock_s"] is not None]
    return {
        "passed": len(passed),
        "total": len(trials),
        "finished": len(done),
        "total_cost_usd": round(sum(cost.values()), 6),
        "cost_per_passed_task_usd": {k: round(v / len(passed), 6) for k, v in cost.items()} if passed else None,
        "cost_split_usd": {k: round(v, 6) for k, v in cost.items()},
        "cache_hit_rate": tokens["cache_read"] / prompt if prompt else None,
        "median_latency_ms": statistics.median(latencies) if latencies else None,
        "median_wall_clock_s": statistics.median(walls) if walls else None,
        "llm_requests": sum(t["llm_requests"] for t in done),
        "switches": sum(t["switches"] for t in done),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--runs", default=str(REPO / "runs"))
    parser.add_argument("--tasks", nargs="*", default=None, help="defaults to the ids in HELDOUT.md")
    parser.add_argument("--out", default=str(REPO / "results.json"))
    args = parser.parse_args()

    runs, tasks, price_table = Path(args.runs), args.tasks or heldout_ids(), prices()
    per_task, missing = {}, []
    for task in tasks:
        for config in CONFIGS:
            trial = trial_dir(runs / f"{config}-{task}")
            if trial is None or not (trial / "result.json").exists():
                missing.append(f"{config}-{task}")
                continue
            per_task.setdefault(task, {})[config] = read_trial(trial, price_table)

    summary = {c: summarize([per_task[t][c] for t in per_task if c in per_task[t]]) for c in CONFIGS}
    Path(args.out).write_text(json.dumps({"tasks": tasks, "missing_runs": missing, "summary": summary, "per_task": per_task}, indent=2) + "\n", encoding="utf-8")

    print("| Config | Passed / total | Cost per passed task: uncached input / cached input / output (USD, list price) | Total cost (USD) | Cache hit rate | Median latency per call (s) | Median wall-clock per task (min) | LLM requests | Switches |")
    print("|---|---|---|---|---|---|---|---|---|")
    for config, s in summary.items():
        per_passed = " / ".join(f"{v:.4f}" for v in s["cost_per_passed_task_usd"].values()) if s["cost_per_passed_task_usd"] else "n/a, no task passed"
        hit = f"{s['cache_hit_rate']:.1%}" if s["cache_hit_rate"] is not None else "n/a"
        lat = f"{s['median_latency_ms'] / 1000:.1f}" if s["median_latency_ms"] is not None else "n/a"
        wall = f"{s['median_wall_clock_s'] / 60:.1f}" if s["median_wall_clock_s"] is not None else "n/a"
        print(f"| {config} | {s['passed']} / {s['total']} | {per_passed} | {s['total_cost_usd']:.4f} | {hit} | {lat} | {wall} | {s['llm_requests']} | {s['switches']} |")
    print()
    print("| Task | A | B | Best |")
    print("|---|---|---|---|")
    for task in tasks:
        cells = []
        for config in CONFIGS:
            t = per_task.get(task, {}).get(config)
            cells.append("missing" if t is None else (f"error: {t['exception']}" if t["reward"] is None else f"{t['reward']:.0f} ({t['llm_requests']} req)"))
        print(f"| {task} | " + " | ".join(cells) + " |")
    if missing:
        print(f"\nMissing runs: {', '.join(missing)}")


if __name__ == "__main__":
    main()
