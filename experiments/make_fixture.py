"""Generate a deterministic Python module large enough to push the prompt prefix past
the providers' minimum cacheable size (Gemini lists 1,024 to 4,096 tokens depending on model)."""

from pathlib import Path

FUNCTION_COUNT = 150


def build_module() -> str:
    parts = ['"""Inventory helpers used as a fixed fixture for cache experiments."""\n']
    for i in range(FUNCTION_COUNT):
        parts.append(
            f"\n\ndef restock_level_{i}(on_hand: int, daily_demand: int) -> int:\n"
            f'    """Return units to order for SKU group {i} to cover {i % 14 + 1} days of demand."""\n'
            f"    target = daily_demand * {i % 14 + 1}\n"
            f"    return max(0, target - on_hand)\n"
        )
    return "".join(parts)


if __name__ == "__main__":
    out = Path(__file__).parent / "fixture" / "inventory.py"
    out.parent.mkdir(exist_ok=True)
    out.write_text(build_module(), encoding="utf-8")
    print(f"wrote {out} ({out.stat().st_size} bytes)")
