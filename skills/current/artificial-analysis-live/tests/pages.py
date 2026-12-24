"""Build page payloads and drive the CLI as a subprocess."""

import json
import subprocess
import sys
from pathlib import Path

from artificial_analysis.contracts import as_dict, as_list, parse_json

CLI = Path(__file__).resolve().parents[1] / "scripts" / "cli.py"
type Row = dict[str, object]


def page_text(*frames: object) -> str:
    return "\n".join(
        f"{index:x}:{json.dumps(frame)}" for index, frame in enumerate(frames)
    )


def component(props: Row) -> list[object]:
    return ["$", "$L1", None, props]


def run_cli(*args: str) -> tuple[int, Row]:
    completed = subprocess.run(
        [sys.executable, str(CLI), *args, "--json-errors"],
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert completed.stderr == ""
    return completed.returncode, as_dict(parse_json(completed.stdout))


def rows_of(data: Row, key: str = "rows") -> list[Row]:
    return [as_dict(row) for row in as_list(data[key])]
