# Copyright (c) 2026 agents-sync. SPDX-License-Identifier: AGPL-3.0-or-later
"""Safety contract for the eval review server."""

import json
from pathlib import Path
from typing import TYPE_CHECKING, cast

if TYPE_CHECKING:
    from collections.abc import Callable

    import pytest

EXPECTED_EVAL_ID = 7
SKILL: Path = Path(__file__).resolve().parents[1]
VIEWER_DIR: Path = SKILL / "eval-viewer"
MODULE: dict[str, object] = {}
exec(  # noqa: S102 - test loads the script module into a controlled namespace
    compile(
        (VIEWER_DIR / "generate_review.py").read_text(encoding="utf-8"),
        str(VIEWER_DIR / "generate_review.py"),
        "exec",
    ),
    MODULE,
)
SERVER_CONFIG = cast("Callable[..., object]", MODULE["ServerConfig"])
SERVE = cast("Callable[[object], None]", MODULE["_serve"])
FIND_RUNS = cast("Callable[[Path], list[dict[str, object]]]", MODULE["find_runs"])


def test_eval_metadata_is_read_from_the_eval_directory(tmp_path: Path) -> None:
    """The run-N layout stores eval metadata two levels above each run directory."""
    eval_dir = tmp_path / "iteration-1" / "eval-7"
    run_dir = eval_dir / "with_skill" / "run-1"
    outputs_dir = run_dir / "outputs"
    outputs_dir.mkdir(parents=True)
    _ = (outputs_dir / "result.txt").write_text("output\n", encoding="utf-8")
    metadata = {"eval_id": 7, "prompt": "Build the fixture output"}
    _ = (eval_dir / "eval_metadata.json").write_text(
        json.dumps(metadata), encoding="utf-8"
    )

    runs = FIND_RUNS(tmp_path)

    assert len(runs) == 1
    assert runs[0]["prompt"] == "Build the fixture output"
    assert runs[0]["eval_id"] == EXPECTED_EVAL_ID


def test_eval_directory_metadata_wins_over_a_stale_run_copy(tmp_path: Path) -> None:
    """A numbered run trusts its eval directory's canonical metadata."""
    eval_dir = tmp_path / "iteration-1" / "eval-7"
    run_dir = eval_dir / "with_skill" / "run-1"
    (run_dir / "outputs").mkdir(parents=True)
    _ = (run_dir / "outputs" / "result.txt").write_text("output\n", encoding="utf-8")
    _ = (eval_dir / "eval_metadata.json").write_text(
        json.dumps({"eval_id": 7, "prompt": "current"}), encoding="utf-8"
    )
    _ = (run_dir / "eval_metadata.json").write_text(
        json.dumps({"eval_id": 91, "prompt": "stale"}), encoding="utf-8"
    )

    runs = FIND_RUNS(tmp_path)

    assert runs[0]["prompt"] == "current"
    assert runs[0]["eval_id"] == EXPECTED_EVAL_ID


def test_occupied_port_falls_back_without_killing_its_owner(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An occupied viewer port is never freed by terminating a foreign process."""
    bound_ports: list[int] = []
    opened_urls: list[str] = []

    class FakeServer:
        def __init__(
            self,
            address: tuple[str, int],
            handler: object,
        ) -> None:
            del handler
            port = address[1]
            bound_ports.append(port)
            if len(bound_ports) == 1:
                raise OSError("port already in use")
            self.server_address: tuple[str, int] = (address[0], 45678)
            self.closed: bool = False

        def serve_forever(self) -> None:
            raise KeyboardInterrupt

        def server_close(self) -> None:
            self.closed = True

    monkeypatch.setitem(MODULE, "HTTPServer", FakeServer)
    webbrowser_module = MODULE["webbrowser"]

    def fake_open(url: str) -> bool:
        opened_urls.append(url)
        return True

    monkeypatch.setattr(webbrowser_module, "open", fake_open)

    config = SERVER_CONFIG(
        workspace=tmp_path,
        skill_name="fixture",
        feedback_path=tmp_path / "feedback.json",
        previous={},
        previous_workspace=None,
        benchmark_path=None,
        port=3117,
    )
    SERVE(config)

    assert bound_ports == [3117, 0]
    assert opened_urls == ["http://localhost:45678"]
