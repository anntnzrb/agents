# /// script
# requires-python = ">=3.14"
# dependencies = []
# ///
"""PEP 723 entry point for the flight-live CLI."""

import sys
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL_DIR / "lib"))


from flight_live.cli import main

if __name__ == "__main__":
    raise SystemExit(main())
