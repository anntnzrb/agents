# Copyright (c) 2026 agents-sync. SPDX-License-Identifier: AGPL-3.0-or-later
"""Tests for the skill code-gate runner."""

import json
import subprocess
import sys
from textwrap import dedent
from typing import TYPE_CHECKING, Final

from scripts.gates import (
    EXIT_MISSING_EXECUTABLE,
    EXIT_USAGE,
    GateRunner,
    main,
    pep723_deps,
    run_gates,
)

if TYPE_CHECKING:
    from collections.abc import Sequence
    from pathlib import Path

    import pytest

_FAIL_CODE: Final[int] = 3


def _fake_runner(
    seen: list[tuple[Sequence[str], Path]], fail_on: str | None = None
) -> GateRunner:
    """Build a recording runner that fails steps starting with fail_on."""

    def fake_runner(step: Sequence[str], cwd: Path) -> int:
        seen.append((step, cwd))
        if fail_on is not None and step[0] == fail_on:
            return _FAIL_CODE
        return 0

    return fake_runner


def _skill_dir(tmp_path: Path, *, with_python: bool = True) -> Path:
    """Create a minimal skill directory layout under tmp_path."""
    skill = tmp_path / "demo-skill"
    (skill / "scripts").mkdir(parents=True)
    if with_python:
        content = (
            "# /// script\n"
            '# requires-python = ">=3.14"\n'
            '# dependencies = ["PyYAML>=6.0"]\n'
            "# ///\n"
        )
        _ = (skill / "scripts" / "cli.py").write_text(content, encoding="utf-8")
    return skill


def _bun_skill(
    tmp_path: Path,
    *,
    scripts: dict[str, str] | None = None,
    with_lock: bool = True,
) -> Path:
    """Create a Bun skill with a root package.json and, by default, bun.lock."""
    skill = _skill_dir(tmp_path, with_python=False)
    table = (
        {
            "typecheck": "tsc",
            "lint": "oxlint src test",
            "format:check": "oxfmt --check src test",
            "test": "bun test",
        }
        if scripts is None
        else scripts
    )
    package = {"name": "demo-skill", "scripts": table}
    _ = (skill / "package.json").write_text(json.dumps(package), encoding="utf-8")
    if with_lock:
        _ = (skill / "bun.lock").write_text("{}\n", encoding="utf-8")
    return skill


def test_bun_skill_runs_frozen_install_then_static_scripts(tmp_path: Path) -> None:
    """Without --tests the Bun lane installs frozen and runs only static scripts."""
    skill = _bun_skill(tmp_path)
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill)], _fake_runner(seen)) == 0
    assert [list(step) for step, _ in seen] == [
        ["bun", "install", "--frozen-lockfile"],
        ["bun", "run", "typecheck"],
        ["bun", "run", "lint"],
        ["bun", "run", "format:check"],
    ]
    assert all(cwd == skill for _, cwd in seen)


def test_bun_tests_flag_runs_test_script_last(tmp_path: Path) -> None:
    """The tests flag appends the package test script after the static scripts."""
    skill = _bun_skill(tmp_path)
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill), "--tests"], _fake_runner(seen)) == 0
    assert [list(step) for step, _ in seen][-2:] == [
        ["bun", "run", "format:check"],
        ["bun", "run", "test"],
    ]


def test_bun_skill_requires_every_lane_script(tmp_path: Path) -> None:
    """A missing lane script fails before any step runs, even without --tests."""
    for missing in ("typecheck", "lint", "format:check", "test"):
        scripts = {
            "typecheck": "tsc",
            "lint": "oxlint",
            "format:check": "oxfmt --check",
            "test": "bun test",
        }
        del scripts[missing]
        skill = _bun_skill(tmp_path / missing, scripts=scripts)
        seen: list[tuple[Sequence[str], Path]] = []
        assert main([str(skill)], _fake_runner(seen)) == EXIT_USAGE
        assert seen == []


def test_bun_skill_requires_committed_lockfile(tmp_path: Path) -> None:
    """Without bun.lock the lane refuses to install unpinned dependencies."""
    skill = _bun_skill(tmp_path, with_lock=False)
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill)], _fake_runner(seen)) == EXIT_USAGE
    assert seen == []


def test_bun_skill_rejects_malformed_package_json(tmp_path: Path) -> None:
    """Invalid JSON and a non-object scripts table are usage errors."""
    skill = _bun_skill(tmp_path)
    _ = (skill / "package.json").write_text("{not json", encoding="utf-8")
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill)], _fake_runner(seen)) == EXIT_USAGE
    _ = (skill / "package.json").write_text('{"scripts": []}', encoding="utf-8")
    assert main([str(skill)], _fake_runner(seen)) == EXIT_USAGE
    assert seen == []


def test_bun_failure_propagates_its_exit_code(tmp_path: Path) -> None:
    """A failing Bun step stops the lane and surfaces its code."""
    skill = _bun_skill(tmp_path)
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill)], _fake_runner(seen, fail_on="bun")) == _FAIL_CODE
    assert len(seen) == 1


def test_mixed_skill_runs_python_then_bun_then_tests(tmp_path: Path) -> None:
    """A skill with both runtimes keeps the Python path and adds the Bun lane."""
    skill = _bun_skill(tmp_path)
    _ = (skill / "scripts" / "cli.py").write_text(
        '# /// script\n# requires-python = ">=3.14"\n# dependencies = []\n# ///\n',
        encoding="utf-8",
    )
    (skill / "tests").mkdir()
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill), "--tests"], _fake_runner(seen)) == 0
    commands = [list(step) for step, _ in seen]
    assert [cmd[0] for cmd in commands] == [
        "uvx",
        "uvx",
        "uvx",
        "bun",
        "bun",
        "bun",
        "bun",
        "uvx",
        "bun",
    ]


def test_bun_skill_with_tests_dir_skips_pytest(tmp_path: Path) -> None:
    """A tests/ directory without Python does not invoke pytest on a Bun skill."""
    skill = _bun_skill(tmp_path)
    (skill / "tests").mkdir()
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill), "--tests"], _fake_runner(seen)) == 0
    assert not any("pytest==" in arg for step, _ in seen for arg in step)


def test_step_echo_quotes_arguments_for_copy_paste(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The echoed command is shell-safe: a dependency spec is not a redirect."""
    assert run_gates([(sys.executable, "-c", "pass", "PyYAML>=6.0")], tmp_path) == 0
    echoed = capsys.readouterr().out.splitlines()[0]
    assert echoed == f"+ {sys.executable} -c pass 'PyYAML>=6.0'"


def test_run_gates_passes_all_steps_in_order(tmp_path: Path) -> None:
    """All passing steps run in order and return zero."""
    seen: list[tuple[Sequence[str], Path]] = []
    code = run_gates([("aaa",), ("b",), ("c",)], tmp_path, _fake_runner(seen))
    assert code == 0
    assert [list(step) for step, _ in seen] == [["aaa"], ["b"], ["c"]]


def test_run_gates_stops_at_first_failure(tmp_path: Path) -> None:
    """A failing step aborts the run and its code is returned."""
    seen: list[tuple[Sequence[str], Path]] = []
    code = run_gates(
        [("aaa",), ("b",), ("c",)], tmp_path, _fake_runner(seen, fail_on="b")
    )
    assert code == _FAIL_CODE
    assert [list(step) for step, _ in seen] == [["aaa"], ["b"]]


def test_main_runs_static_gates_only_by_default(tmp_path: Path) -> None:
    """Default run executes exactly the static steps, no pytest."""
    skill = _skill_dir(tmp_path)
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill)], _fake_runner(seen)) == 0
    tools = [
        step[1].split("==")[0]
        if step[1].startswith("ruff==")
        else step[-1].split("==")[0]
        for step, _ in seen
    ]
    assert tools == ["ruff", "ruff", "basedpyright"]
    assert all(cwd == skill for _, cwd in seen)


def test_main_appends_pytest_with_tests_flag(tmp_path: Path) -> None:
    """The tests flag appends pytest with the skill dependency environment."""
    skill = _skill_dir(tmp_path)
    (skill / "tests").mkdir()
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill), "--tests"], _fake_runner(seen)) == 0
    tools = [
        step[1].split("==")[0]
        if step[1].startswith("ruff==")
        else step[-1].split("==")[0]
        for step, _ in seen
    ]
    assert tools == ["ruff", "ruff", "basedpyright", "tests"]
    pytest_step = list(seen[-1][0])
    assert "--with" in pytest_step
    assert "PyYAML>=6.0" in pytest_step


def test_basedpyright_step_includes_pytest_when_tests_exist(
    tmp_path: Path,
) -> None:
    """Tests may import pytest; basedpyright needs it on its env path."""
    skill = _skill_dir(tmp_path)
    (skill / "tests").mkdir()
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill)], _fake_runner(seen)) == 0
    pyright_step = list(seen[2][0])
    assert pyright_step[-1].startswith("basedpyright==")
    assert any(arg.startswith("pytest==") for arg in pyright_step)
    assert "PyYAML>=6.0" in pyright_step


def test_gate_envs_use_the_skill_python_requirement(tmp_path: Path) -> None:
    """Basedpyright and pytest run on the interpreter the PEP 723 block requires."""
    skill = _skill_dir(tmp_path)
    (skill / "tests").mkdir()
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill), "--tests"], _fake_runner(seen)) == 0
    for step, _ in seen[2:]:
        argv = list(step)
        assert argv[argv.index("--python") + 1] == ">=3.14"


def test_basedpyright_step_omits_pytest_without_tests_dir(
    tmp_path: Path,
) -> None:
    """Without tests/ the basedpyright env carries only runtime deps."""
    skill = _skill_dir(tmp_path)
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill)], _fake_runner(seen)) == 0
    pyright_step = list(seen[2][0])
    assert pyright_step[-1].startswith("basedpyright==")
    assert not any(arg.startswith("pytest==") for arg in pyright_step)
    assert "PyYAML>=6.0" in pyright_step


def test_main_skips_pytest_without_tests_dir(tmp_path: Path) -> None:
    """The tests flag without a tests/ directory runs static gates only."""
    skill = _skill_dir(tmp_path)
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill), "--tests"], _fake_runner(seen)) == 0
    assert "pytest" not in [step[1] for step, _ in seen]


def test_main_skips_static_gates_without_python(tmp_path: Path) -> None:
    """A skill without Python files runs no static steps."""
    skill = _skill_dir(tmp_path, with_python=False)
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill)], _fake_runner(seen)) == 0
    assert seen == []


def test_main_rejects_unknown_flag(tmp_path: Path) -> None:
    """An unknown flag prints usage, runs nothing, and returns two."""
    skill = _skill_dir(tmp_path)
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill), "--bogus"], _fake_runner(seen)) == EXIT_USAGE
    assert seen == []


def test_main_requires_skill_directory() -> None:
    """Missing or nonexistent skill directory returns two."""
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([], _fake_runner(seen)) == EXIT_USAGE
    assert main(["/nonexistent-skill-dir"], _fake_runner(seen)) == EXIT_USAGE
    assert seen == []


def test_main_propagates_gate_failure_code(tmp_path: Path) -> None:
    """A failing static step surfaces its exit code from main."""
    skill = _skill_dir(tmp_path)
    seen: list[tuple[Sequence[str], Path]] = []
    assert main([str(skill)], _fake_runner(seen, fail_on="uvx")) == _FAIL_CODE
    assert len(seen) == 1


def test_pep723_deps_without_block_returns_empty(tmp_path: Path) -> None:
    """A cli.py without a PEP 723 block contributes no dependencies."""
    skill = _skill_dir(tmp_path, with_python=False)
    _ = (skill / "scripts" / "cli.py").write_text(
        '"""Plain script."""\n', encoding="utf-8"
    )
    assert pep723_deps(skill) == []


def test_pep723_deps_missing_cli_returns_empty(tmp_path: Path) -> None:
    """A skill without scripts/cli.py contributes no dependencies."""
    skill = tmp_path / "bare-skill"
    skill.mkdir()
    assert pep723_deps(skill) == []


def test_pytest_gate_blocks_external_sockets_and_preserves_loopback(
    tmp_path: Path,
) -> None:
    """Exercise the real test process, including its offline socket policy."""
    skill = _skill_dir(tmp_path)
    tests = skill / "tests"
    tests.mkdir()
    _ = (tests / "test_network.py").write_text(
        dedent("""
            import socket
            import pytest
            from pytest_socket import SocketConnectBlockedError

            def test_external_connection_is_rejected():
                with socket.socket() as connection:
                    with pytest.raises(SocketConnectBlockedError):
                        connection.connect(("192.0.2.1", 443))

            def test_local_fixture_still_works():
                with socket.socket() as listener:
                    listener.bind(("127.0.0.1", 0))
                    listener.listen(1)
                    address = listener.getsockname()
                    client = socket.create_connection(address, timeout=1)
                    with client:
                        server, _ = listener.accept()
                        with server:
                            server.sendall(b"fixture")
                            assert client.recv(7) == b"fixture"
            """),
        encoding="utf-8",
    )

    def run_test_step(step: Sequence[str], cwd: Path) -> int:
        if step[-1] != "tests":
            return 0
        return subprocess.run(list(step), cwd=cwd, check=False).returncode

    assert main([str(skill), "--tests"], run_test_step) == 0


def test_missing_gate_executable_returns_127_without_a_traceback(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """A missing uvx/bun executable maps to the documented exit code."""
    missing = "definitely-missing-gate-executable"

    code = run_gates([(missing,)], tmp_path)

    captured = capsys.readouterr()
    assert code == EXIT_MISSING_EXECUTABLE
    assert captured.err == f"gates: missing executable: {missing}\n"
    assert "Traceback" not in captured.out
    assert "Traceback" not in captured.err
