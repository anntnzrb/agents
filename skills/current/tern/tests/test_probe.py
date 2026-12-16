"""`cli.py probe` through its entry point, against a fake `tern`."""

from __future__ import annotations

import json
import shlex
import subprocess
import sys
from pathlib import Path
from typing import cast

import pytest

SKILL = Path(__file__).resolve().parents[1]
CLI = SKILL / "scripts" / "cli.py"
FAKE = SKILL / "tests" / "fakes" / "fake_tern.py"

type Json = dict[str, object]

EXIT_CODE = 3
MISSING_TOOL = 127


class Fake:
    """The fake Tern's command line and its recorded state."""

    def __init__(self, directory: Path) -> None:
        """Keep the fake's state in `directory`."""
        self.state: Path = directory / "state.json"

    def run(self, **env: str) -> subprocess.CompletedProcess[str]:
        """Run the probe with the fake Tern and extra environment."""
        environment = {
            "PATH": "",
            "TERN_CLI": shlex.join([sys.executable, str(FAKE)]),
            "FAKE_TERN_STATE": str(self.state),
            "FAKE_TERN_SHELL_PROMPT": "124",
            **env,
        }
        return subprocess.run(
            [sys.executable, str(CLI), "probe", "--timeout", "1"],
            capture_output=True,
            text=True,
            check=False,
            env=environment,
            timeout=60,
        )

    def recorded(self) -> Json:
        """Return the fake's state after the run."""
        if not self.state.exists():
            return {"calls": [], "killed": [], "sessions": {}}
        return cast("Json", json.loads(self.state.read_text(encoding="utf-8")))

    def calls(self) -> list[list[str]]:
        """Return every command line the probe ran."""
        return cast("list[list[str]]", self.recorded()["calls"])


@pytest.fixture
def fake(tmp_path: Path) -> Fake:
    """Return a fresh fake Tern."""
    return Fake(tmp_path)


def report(result: subprocess.CompletedProcess[str]) -> Json:
    """Parse the probe's JSON report."""
    return cast("Json", json.loads(result.stdout))


def test_documented_behavior_reports_no_drift(fake: Fake) -> None:
    """A Tern that behaves as documented exits 0 with every check matching."""
    result = fake.run()
    assert result.returncode == 0, result.stderr
    output = report(result)
    assert output["tern"] == "tern 9.9.9 (abc1234)"
    assert output["drift"] == []
    assert output["prompt_wait_usable"] is False
    checks = cast("dict[str, Json]", output["checks"])
    assert checks["wait_prompt_osc133_two_line"]["observed"] == "works"
    assert checks["wait_exit_status"]["observed"] == EXIT_CODE
    assert checks["wait_prompt_shell"]["observed"] == {
        "shell": "bash",
        "result": "timeout",
    }


def test_probe_session_is_hidden_named_and_killed(fake: Fake) -> None:
    """The probe works in its own session and removes it."""
    _ = fake.run()
    state = fake.recorded()
    sessions = list(cast("dict[str, object]", state["sessions"]))
    assert len(sessions) == 1
    assert sessions[0].startswith("tern-probe-")
    assert state["killed"] == sessions
    targets = [c[1] for c in fake.calls() if c[0] in {"run", "send", "wait"}]
    assert all(t.startswith(f"{sessions[0]}/") for t in targets)


def test_broken_two_line_prompt_is_drift(fake: Fake) -> None:
    """A two-line prompt that Tern stops detecting no longer matches the skill."""
    result = fake.run(FAKE_TERN_TWO_LINE_PROMPT="124")
    assert result.returncode == 1
    assert report(result)["drift"] == ["wait_prompt_osc133_two_line"]


def test_broken_one_line_prompt_is_drift(fake: Fake) -> None:
    """A one-line prompt that Tern stops detecting no longer matches the skill."""
    result = fake.run(FAKE_TERN_OSC_PROMPT="124")
    assert result.returncode == 1
    assert report(result)["drift"] == ["wait_prompt_osc133_one_line"]


def test_shell_prompt_is_reported_without_expectation(fake: Fake) -> None:
    """The user's prompt decides the shell result, so it never counts as drift."""
    result = fake.run(FAKE_TERN_SHELL="zsh", FAKE_TERN_SHELL_PROMPT="0")
    assert result.returncode == 0, result.stdout
    output = report(result)
    assert output["prompt_wait_usable"] is True
    checks = cast("dict[str, Json]", output["checks"])
    assert checks["wait_prompt_shell"]["documented"] is None


def test_no_running_tern_creates_nothing(fake: Fake) -> None:
    """Without a running Tern the probe fails before creating a session."""
    result = fake.run(FAKE_TERN_DOWN="1")
    assert result.returncode == 1
    assert not any(call[0] == "new" for call in fake.calls())


def test_failure_mid_probe_still_kills_the_session(fake: Fake) -> None:
    """A Tern error after the session exists still removes it."""
    result = fake.run(FAKE_TERN_FAIL="capture")
    assert result.returncode == 1
    assert fake.recorded()["killed"] != []


def test_surface_is_read_only_markdown(fake: Fake) -> None:
    """`surface` records help text without touching sessions or boilerplate."""
    result = subprocess.run(
        [sys.executable, str(CLI), "surface"],
        capture_output=True,
        text=True,
        check=False,
        env={
            "PATH": "",
            "TERN_CLI": shlex.join([sys.executable, str(FAKE)]),
            "FAKE_TERN_STATE": str(fake.state),
        },
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    assert "## tern wait --help" in result.stdout
    assert "usage: tern wait" in result.stdout
    assert "tern 9.9.9 (abc1234)" in result.stdout
    assert "Every command works on one window" not in result.stdout
    assert " guide/remote\n" in result.stdout
    read_only = [
        call
        for call in fake.calls()
        if call[-1] == "--help" or call[0] in {"help", "docs", "--version"}
    ]
    assert read_only == fake.calls()


def test_missing_tern_exits_127(tmp_path: Path) -> None:
    """No `TERN_CLI`, `TERN_EXE`, or `tern` on `PATH` is a missing tool."""
    result = subprocess.run(
        [sys.executable, str(CLI), "probe"],
        capture_output=True,
        text=True,
        check=False,
        env={"PATH": str(tmp_path)},
        timeout=30,
    )
    assert result.returncode == MISSING_TOOL
