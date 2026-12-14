"""Subprocess contract: stdout, stderr, exit codes, and failure envelope."""

import json
import subprocess
import sys
from pathlib import Path
from typing import cast

ROOT = Path(__file__).resolve().parents[1]


def _run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "cli.py"), *args],
        text=True,
        capture_output=True,
        check=False,
    )


def test_schema_is_offline_json() -> None:
    result = _run("--schema")

    assert result.returncode == 0, result.stderr
    document = cast("dict[str, object]", json.loads(result.stdout))
    assert document["type"] == "flight-live.schema"


def test_llm_json_failure_is_envelope_on_stdout() -> None:
    result = _run(
        "--llm-json",
        "--origin",
        "SFO",
        "--destination",
        "JFK",
        "--depart-start",
        "2026-06-10",
        "--depart-end",
        "2026-06-01",
    )

    assert result.returncode == 1
    assert result.stderr == ""
    failure = cast("dict[str, object]", json.loads(result.stdout))
    assert failure["ok"] is False
    assert failure["type"] == "flight-live.search_results"
    assert failure["error"] == {
        "code": "SEARCH_FAILED",
        "message": "depart-end must be >= depart-start",
    }


def test_human_failure_stays_on_stderr() -> None:
    result = _run(
        "--origin",
        "SFO",
        "--destination",
        "JFK",
        "--depart-start",
        "2026-06-10",
        "--depart-end",
        "2026-06-01",
    )

    assert result.returncode == 1
    assert result.stdout == ""
    assert result.stderr == "error: depart-end must be >= depart-start\n"


def test_usage_error_exits_2_with_empty_stdout() -> None:
    result = _run("--llm-json", "--bogus")

    assert result.returncode == 2
    assert result.stdout == ""
    assert result.stderr
