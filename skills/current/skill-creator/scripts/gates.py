# Copyright (c) 2026 agents-sync. SPDX-License-Identifier: AGPL-3.0-or-later
"""Skill code gates: Python (ruff, basedpyright, pytest) and Bun (package scripts).

Dispatched via ``scripts/cli.py gates <skill-dir> [--tests]``; never imported
by other skills. Tool versions are pinned here so local checks and CI use the
same toolchain.
Dependency truth is the PEP 723 block in the skill's ``scripts/cli.py``; the
basedpyright and pytest steps derive their ``--with`` environments and their
``--python`` interpreter from it.
A root ``package.json`` opts a skill into the Bun lane: ``bun.lock`` must be
committed, the package must define ``typecheck``, ``lint``, ``format:check``,
and ``test``, and the lane runs them through ``bun run``.
"""

import json
import shlex
import subprocess
import sys
import tomllib
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Final, TypeIs, cast

EXIT_OK: Final[int] = 0
EXIT_USAGE: Final[int] = 2
EXIT_MISSING_EXECUTABLE: Final[int] = 127

RUFF: Final[str] = "ruff==0.16.10"
BASEDPYRIGHT: Final[str] = "basedpyright==1.40.1"
PYTEST: Final[str] = "pytest==9.1.1"
PYTEST_SOCKET: Final[str] = "pytest-socket==0.7.0"

BUN_INSTALL: Final[tuple[str, ...]] = ("bun", "install", "--frozen-lockfile")
BUN_STATIC_SCRIPTS: Final[tuple[str, ...]] = ("typecheck", "lint", "format:check")
BUN_TEST_SCRIPT: Final[str] = "test"
BUN_REQUIRED_SCRIPTS: Final[tuple[str, ...]] = (
    *BUN_STATIC_SCRIPTS,
    BUN_TEST_SCRIPT,
)

type GateRunner = Callable[[Sequence[str], Path], int]

_USAGE: Final[str] = "usage: cli.py gates <skill-dir> [--tests]"


class _GatesError(Exception):
    """Raised when the skill directory or its PEP 723 block is unusable."""


def _run_step(step: Sequence[str], cwd: Path) -> int:
    """Run one gate step with inherited stdio in cwd; return its exit code."""
    print(f"+ {shlex.join(step)}")
    # Fixed argv, no shell: every step is a hardcoded command list below.
    try:
        completed = subprocess.run(list(step), check=False, shell=False, cwd=cwd)
    except FileNotFoundError:
        print(f"gates: missing executable: {step[0]}", file=sys.stderr)
        return EXIT_MISSING_EXECUTABLE
    return completed.returncode


def run_gates(
    steps: Sequence[Sequence[str]], cwd: Path, runner: GateRunner = _run_step
) -> int:
    """Run gate steps in order; stop at the first failure and return its code."""
    for step in steps:
        code = runner(step, cwd)
        if code != EXIT_OK:
            return code
    return EXIT_OK


def _has_python(skill_dir: Path) -> bool:
    """Return True when the skill directory contains any Python file."""
    return any(skill_dir.rglob("*.py"))


def _is_object_list(val: object) -> TypeIs[list[object]]:
    return isinstance(val, list)


def _is_str_list(val: object) -> TypeIs[list[str]]:
    return _is_object_list(val) and all(isinstance(x, str) for x in val)


def _load_toml(text: str) -> dict[str, object]:
    return tomllib.loads(text)


def _pep723_block(skill_dir: Path) -> dict[str, object]:
    """Parse the scripts/cli.py PEP 723 block; empty when absent."""
    cli = skill_dir / "scripts" / "cli.py"
    if not cli.is_file():
        return {}
    lines = cli.read_text(encoding="utf-8").splitlines()
    try:
        start = lines.index("# /// script")
    except ValueError:
        return {}
    try:
        end = lines.index("# ///", start + 1)
    except ValueError:
        msg = f"unclosed PEP 723 block in {cli}"
        raise _GatesError(msg) from None
    body = "\n".join(
        line[2:] if line.startswith("# ") else line[1:]
        for line in lines[start + 1 : end]
    )
    try:
        return _load_toml(body)
    except tomllib.TOMLDecodeError as exc:
        msg = f"malformed PEP 723 block in {cli}: {exc}"
        raise _GatesError(msg) from exc


def pep723_deps(skill_dir: Path) -> list[str]:
    """Read runtime dependencies from the scripts/cli.py PEP 723 block."""
    raw_deps = _pep723_block(skill_dir).get("dependencies", [])
    if not _is_str_list(raw_deps):
        cli = skill_dir / "scripts" / "cli.py"
        msg = f"PEP 723 dependencies in {cli} must be a list of strings"
        raise _GatesError(msg)
    return list(raw_deps)


def pep723_python(skill_dir: Path) -> str | None:
    """Read requires-python from the scripts/cli.py PEP 723 block."""
    requires = _pep723_block(skill_dir).get("requires-python")
    if requires is not None and not isinstance(requires, str):
        cli = skill_dir / "scripts" / "cli.py"
        msg = f"PEP 723 requires-python in {cli} must be a string"
        raise _GatesError(msg)
    return requires


def _with_prefix(deps: Sequence[str], python: str | None) -> tuple[str, ...]:
    """Build the uvx prefix carrying the skill's interpreter and dependency env."""
    prefix: list[str] = ["uvx"]
    if python is not None:
        prefix.extend(["--python", python])
    for dep in deps:
        prefix.extend(["--with", dep])
    return tuple(prefix)


def _static_steps(
    deps: Sequence[str], python: str | None, *, has_tests: bool
) -> list[tuple[str, ...]]:
    """Return the static gate steps; only basedpyright needs the skill env."""
    # Tests legitimately import pytest; it must be resolvable when the
    # basedpyright step type-checks a tests/ directory.
    pyright_deps = [PYTEST, *deps] if has_tests else list(deps)
    return [
        ("uvx", RUFF, "format", "--check", "."),
        ("uvx", RUFF, "check", "."),
        (*_with_prefix(pyright_deps, python), BASEDPYRIGHT),
    ]


def _pytest_step(deps: Sequence[str], python: str | None) -> tuple[str, ...]:
    """Return the pytest step with pytest plus the skill env added."""
    return (
        *_with_prefix([PYTEST_SOCKET, *deps], python),
        PYTEST,
        "--disable-socket",
        "--allow-hosts=127.0.0.1,::1,localhost",
        "--allow-unix-socket",
        "tests",
    )


def _is_object_dict(val: object) -> TypeIs[dict[str, object]]:
    return isinstance(val, dict)


def _load_json(text: str) -> object:
    return cast("object", json.loads(text))


def _package_scripts(skill_dir: Path) -> dict[str, object]:
    """Read the scripts table from the skill's root package.json."""
    package = skill_dir / "package.json"
    try:
        data = _load_json(package.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        msg = f"malformed package.json in {skill_dir}: {exc}"
        raise _GatesError(msg) from exc
    if not _is_object_dict(data):
        msg = f"{package} must contain a JSON object"
        raise _GatesError(msg)
    scripts = data.get("scripts", {})
    if not _is_object_dict(scripts):
        msg = f"'scripts' in {package} must be a JSON object"
        raise _GatesError(msg)
    return scripts


def _bun_static_steps(skill_dir: Path) -> list[tuple[str, ...]]:
    """Validate the Bun lane contract; return the frozen install and static scripts."""
    lock = skill_dir / "bun.lock"
    if not lock.is_file():
        msg = f"{lock} is required; commit the Bun lockfile"
        raise _GatesError(msg)
    scripts = _package_scripts(skill_dir)
    missing = [
        name for name in BUN_REQUIRED_SCRIPTS if not isinstance(scripts.get(name), str)
    ]
    if missing:
        msg = (
            f"{skill_dir / 'package.json'} must define script(s): {', '.join(missing)}"
        )
        raise _GatesError(msg)
    steps: list[tuple[str, ...]] = [BUN_INSTALL]
    steps.extend(("bun", "run", name) for name in BUN_STATIC_SCRIPTS)
    return steps


def _bun_test_step() -> tuple[str, ...]:
    """Return the package test script step for the Bun lane."""
    return ("bun", "run", BUN_TEST_SCRIPT)


def _plan_steps(skill_dir: Path, *, with_tests: bool) -> list[tuple[str, ...]]:
    """Return every gate step for the skill; validate both contracts before any runs."""
    has_tests = (skill_dir / "tests").is_dir()
    python_skill = _has_python(skill_dir)
    bun_skill = (skill_dir / "package.json").is_file()
    deps = pep723_deps(skill_dir)
    python = pep723_python(skill_dir)
    bun_static = _bun_static_steps(skill_dir) if bun_skill else []
    steps: list[tuple[str, ...]] = []
    if python_skill:
        steps.extend(_static_steps(deps, python, has_tests=has_tests))
    elif not bun_skill:
        print("(no Python files, skipping static gates)")
    steps.extend(bun_static)
    if with_tests:
        if python_skill and has_tests:
            steps.append(_pytest_step(deps, python))
        elif python_skill:
            print("(no tests/ directory, skipping pytest)")
        if bun_skill:
            steps.append(_bun_test_step())
    return steps


def main(argv: Sequence[str] | None = None, runner: GateRunner = _run_step) -> int:
    """Run the skill gates; return the process exit code (never raises)."""
    raw_args: list[str] = list(sys.argv[1:] if argv is None else argv)
    skill_dir: Path | None = None
    with_tests = False
    for arg in raw_args:
        if arg == "--tests":
            with_tests = True
        elif arg in {"-h", "--help"}:
            print(_USAGE)
            return EXIT_OK
        elif skill_dir is None and not arg.startswith("-"):
            skill_dir = Path(arg)
        else:
            print(_USAGE, file=sys.stderr)
            return EXIT_USAGE
    if skill_dir is None or not skill_dir.is_dir():
        print(_USAGE, file=sys.stderr)
        return EXIT_USAGE
    try:
        steps = _plan_steps(skill_dir, with_tests=with_tests)
    except _GatesError as exc:
        print(f"gates: {exc}", file=sys.stderr)
        return EXIT_USAGE
    return run_gates(steps, skill_dir, runner)


if __name__ == "__main__":  # pragma: no cover - dispatched via cli.py
    raise SystemExit(main())
