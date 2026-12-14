"""Subprocess contract: failure envelope and stream split."""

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


def test_llm_json_failure_is_envelope_on_stdout(tmp_path: Path) -> None:
    missing = str(tmp_path / "missing.html")
    result = _run("usb", "--llm-json", "--html", missing)

    assert result.returncode == 1
    assert result.stderr == ""
    failure = cast("dict[str, object]", json.loads(result.stdout))
    assert failure["ok"] is False
    assert failure["type"] == "amz-live.search_results"
    assert cast("dict[str, str]", failure["error"])["code"] == "SEARCH_FAILED"


def test_usage_error_keeps_stdout_empty() -> None:
    result = _run("--llm-json", "--bogus")

    assert result.returncode == 2
    assert result.stdout == ""
    assert result.stderr
