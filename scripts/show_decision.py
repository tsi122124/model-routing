"""Print one routing decision next to the usage the provider reported for the same call.

Usage:
    python scripts/show_decision.py traces/olofk__fusesoc-776_interface.jsonl 10

Every number printed is read from the trace file. Line numbers are given so each
value can be checked in the file itself.
"""
import argparse
import json
from datetime import datetime
from pathlib import Path


def read_records(path: Path) -> list[tuple[int, dict]]:
    with path.open(encoding="utf-8") as f:
        return [(n, json.loads(line)) for n, line in enumerate(f, 1) if line.strip()]


def find(records: list[tuple[int, dict]], record_type: str, call: int | None = None) -> tuple[int, dict]:
    for n, record in records:
        if record["type"] == record_type and (call is None or record.get("call") == call):
            return n, record
    raise SystemExit(f"no {record_type} record" + (f" for call {call}" if call is not None else ""))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("trace", type=Path)
    parser.add_argument("call", type=int)
    args = parser.parse_args()

    records = read_records(args.trace)
    _, loaded = find(records, "plugin_loaded")
    d_line, decision = find(records, "decision", args.call)
    u_line, usage = find(records, "usage", args.call)

    models = loaded["models"]
    current, chosen = decision["from"], decision["to"]
    estimate, state = decision["estimate"], decision["state_before"]
    decided_at = datetime.fromisoformat(decision["ts"].replace("Z", "+00:00")).timestamp() * 1000
    idle = "no earlier call on this model" if state["lastCallAt"] is None else f"{decided_at - state['lastCallAt']:.0f} ms"

    print(f"{args.trace}  call {args.call}  (decision: line {d_line}, usage: line {u_line})")
    print(f"\nDecision      {current} -> {chosen}  switched={decision['switched']}")
    print(f"  engine      {decision['engine']['output']['tier']}: {decision['engine']['output']['reason']}")
    print(f"  rules fired {', '.join(decision['rules_fired']) or 'none'}")
    print(f"\nInputs to the estimate")
    print(f"  prefix      {estimate['prefixTokens']} tokens (estimated)")
    print(f"  idle gap    {idle}, cache TTL {models[current]['cache_ttl_s']} s, warm={estimate['cacheWarm']}")
    for tier in sorted({current, chosen}):
        p = models[tier]["price_per_mtok"]
        print(f"  {tier:<11} ${p['input']} input, ${p['cache_read']} cache read, ${p['cache_write']} cache write per million tokens")
    print(f"\nEstimate")
    print(f"  stay on {current}: ${estimate['stayUsd']:.6f}")
    if decision["switched"]:
        payback = estimate["paybackCalls"]
        print(f"  switch to {chosen}: ${estimate['switchUsd']:.6f} (cold cache), {estimate['switchUsd'] / estimate['stayUsd']:.1f}x staying")
        print(f"  payback     {'never in cost' if payback is None else f'{payback:.1f} calls'}")
    else:
        print("  (the trace keeps the price of the chosen model only)")

    reported = usage["usage"]
    est_tokens, rep_tokens = usage["estimated_prefix_tokens"], usage["reported_prompt_tokens"]
    print(f"\nProvider reported")
    print(f"  prompt      {rep_tokens} tokens ({reported['input']} uncached + {reported['cacheRead']} cache read + {reported['cacheWrite']} cache write)")
    print(f"  token error {(est_tokens - rep_tokens) / rep_tokens:+.1%} (estimated {est_tokens})")
    print(f"  input cost  ${usage['actual_input_usd']:.6f} actual vs ${usage['estimated_input_usd']:.6f} estimated, ratio {usage['estimated_input_usd'] / usage['actual_input_usd']:.2f}")


if __name__ == "__main__":
    main()
