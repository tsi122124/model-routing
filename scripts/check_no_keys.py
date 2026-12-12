"""Key guard: fail if any API key value from the local .env files appears in files Git would commit.

Run before every commit. It never prints a key, only the variable name and the file it leaked into.
Usage: python scripts/check_no_keys.py
"""

import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
MIN_SECRET_LENGTH = 16  # shorter values are settings, not keys


def secrets() -> dict[str, str]:
    """Map each key value to a label like '.env.Best:OPENROUTER_API_KEY'."""
    found: dict[str, str] = {}
    for env_file in sorted(REPO.glob(".env*")):
        if env_file.name == ".env.example" or not env_file.is_file():
            continue
        for line in env_file.read_text(encoding="utf-8").splitlines():
            name, sep, value = line.partition("=")
            value = value.strip().strip('"').strip("'")
            if sep and not name.lstrip().startswith("#") and len(value) >= MIN_SECRET_LENGTH:
                found.setdefault(value, f"{env_file.name}:{name.strip()}")
    return found


def files_to_commit() -> list[Path]:
    """Tracked files plus untracked files that .gitignore does not exclude."""
    out = subprocess.run(["git", "ls-files", "--cached", "--others", "--exclude-standard"],
                         cwd=REPO, capture_output=True, text=True, check=True).stdout
    return [REPO / line for line in out.splitlines() if line]


def main() -> int:
    keys = secrets()
    if not keys:
        print("key guard: no keys found in .env files, nothing to check")
        return 0
    leaks = []
    for path in files_to_commit():
        try:
            text = path.read_bytes().decode("utf-8", errors="ignore")
        except OSError:
            continue
        leaks += [(path.relative_to(REPO), label) for value, label in keys.items() if value in text]
    for path, label in leaks:
        print(f"key guard: LEAK of {label} in {path}")
    print(f"key guard: checked {len(keys)} keys against the files Git would commit: {'FAIL' if leaks else 'clean'}")
    return 1 if leaks else 0


if __name__ == "__main__":
    sys.exit(main())
