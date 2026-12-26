"""Drive the CLI as a subprocess with a stand-in compiler."""

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

EXIT_USAGE = 2
EXIT_MISSING = 127
CLI = Path(__file__).resolve().parent.parent / "scripts" / "cli.py"

pytestmark = pytest.mark.skipif(
    sys.platform == "win32", reason="the stand-in compiler needs a shebang"
)

# Refuses any package whose source contains BROKEN, fails `test` on FAILING, reports
# no tests the way Blood does when the source has none, fails `build` on UNBUILDABLE,
# and logs the start of every call.
FAKE_BLOOD = """#!{python}
import pathlib, sys
args = sys.argv[1:]
log = pathlib.Path({log!r})
with log.open("a", encoding="utf-8") as out:
    out.write(" ".join(args[:2]) + "\\n")
if args == ["--version"]:
    print("blood {version} (#abc, store vintage #def)")
    sys.exit(0)
source = pathlib.Path("main.blood")
if source.is_file() and "BROKEN" in source.read_text(encoding="utf-8"):
    print("[check] rejected type_mismatch: BROKEN")
    sys.exit(1)
if args[:1] == ["build"]:
    if not source.is_file():
        source = pathlib.Path(args[1].partition(".")[0], "main.blood")
    if "UNBUILDABLE" in source.read_text(encoding="utf-8"):
        print("[lower] unsupported ownership: UseUninit")
        sys.exit(1)
if args == ["test"] and source.is_file():
    text = source.read_text(encoding="utf-8")
    counts = "listed=0 picked={{}} executed=0 passed=0 "
    counts += "failed={{}} skipped=0 refused={{}}"
    if "FAILING" in text:
        # A failing test can print the lines that mean "no tests".
        print("refused : no matching tests")
        print(counts.format(0, 0, 1))
        print(counts.format(1, 1, 0))
        sys.exit(1)
    if "REFUSED" in text:
        print("refused : too many tests")
        print(counts.format(0, 0, 1))
        sys.exit(2)
    if 'test "' not in text:
        print("refused : no matching tests")
        print(counts.format(0, 0, 1))
        sys.exit(2)
"""


@pytest.fixture
def toolchain(tmp_path: Path) -> Path:
    """Install a stand-in compiler with bundled docs."""
    home = tmp_path / "toolchain"
    docs = home / "share" / "skill"
    docs.mkdir(parents=True)
    _ = (docs / ".version").write_text("9.8.7\n", encoding="utf-8")
    blood = home / "blood"
    text = FAKE_BLOOD.format(
        python=sys.executable, log=str(home / "log"), version="9.8.7"
    )
    _ = blood.write_text(text, encoding="utf-8")
    blood.chmod(0o755)
    clang = home / "clang"
    _ = clang.write_text("", encoding="utf-8")
    clang.chmod(0o755)
    return home


def run(path: Path, home: Path, *args: str) -> subprocess.CompletedProcess[str]:
    """Run the CLI with a controlled PATH and home directory."""
    env = {key: value for key, value in os.environ.items() if key != "BLOOD_CC"}
    env |= {"PATH": str(path), "HOME": str(home)}
    return subprocess.run(
        [sys.executable, str(CLI), *args],
        env=env,
        capture_output=True,
        encoding="utf-8",
        check=False,
    )


def test_doctor_finds_docs_of_the_running_version(
    toolchain: Path, tmp_path: Path
) -> None:
    """The docs path belongs to the compiler that runs, not to the skill."""
    done = run(toolchain, tmp_path, "doctor")
    assert done.returncode == 0, done.stderr
    assert "blood: 9.8.7" in done.stdout
    assert f"docs: {toolchain / 'share' / 'skill'}" in done.stdout
    assert "run `verify` before copying one" in done.stdout


def test_doctor_finds_docs_in_the_windows_archive_layout(
    toolchain: Path, tmp_path: Path
) -> None:
    """The Windows archive keeps the docs in share/blood beside bin."""
    root = tmp_path / "windows"
    docs = root / "share" / "blood" / "skill"
    _ = shutil.copytree(toolchain, root / "bin")
    docs.parent.mkdir(parents=True)
    _ = (root / "bin" / "share" / "skill").rename(docs)
    done = run(root / "bin", tmp_path, "doctor")
    assert done.returncode == 0, done.stderr
    assert f"docs: {docs}" in done.stdout
    assert f"{docs.parent / 'migrations' / 'UPGRADE.md'}" in done.stdout


def test_doctor_rejects_docs_of_another_version(
    toolchain: Path, tmp_path: Path
) -> None:
    """Docs whose version differs would teach the wrong syntax."""
    stamp = toolchain / "share" / "skill" / ".version"
    _ = stamp.write_text("1.0.0\n", encoding="utf-8")
    done = run(toolchain, tmp_path, "doctor")
    assert "docs: not bundled" in done.stdout


def test_missing_compiler_exits_127(tmp_path: Path) -> None:
    """A missing compiler is reported, not worked around."""
    done = run(tmp_path, tmp_path, "doctor")
    assert done.returncode == EXIT_MISSING
    assert "blood is not on PATH" in done.stderr


def test_missing_clang_exits_127(toolchain: Path, tmp_path: Path) -> None:
    """Blood without Clang cannot build anything."""
    (toolchain / "clang").unlink()
    done = run(toolchain, tmp_path, "doctor")
    assert done.returncode == EXIT_MISSING
    assert "clang: missing" in done.stdout


def test_check_script_reports_each_file(toolchain: Path, tmp_path: Path) -> None:
    """One bad script fails the command without hiding the good one."""
    good = tmp_path / "good.blood"
    bad = tmp_path / "bad.blood"
    text = '#!/usr/bin/env blood\npub fn main() {}\n\ntest "x" { assert true }\n'
    _ = good.write_text(text, encoding="utf-8")
    _ = bad.write_text("pub fn main() { BROKEN }\n", encoding="utf-8")
    done = run(toolchain, tmp_path, "check-script", str(good), str(bad))
    assert done.returncode == 1
    assert f"ok   {good}" in done.stdout
    assert f"FAIL {bad}" in done.stdout
    assert "type_mismatch" in done.stdout
    calls = (toolchain / "log").read_text(encoding="utf-8").splitlines()
    assert calls == ["check", "lint", "test", "build script.main", "check"]


@pytest.mark.parametrize(
    "tests",
    [
        '    test "indented" { FAILING }\n',
        'test  "two spaces" { FAILING }\n',
        'test "refused" { REFUSED }\n',
    ],
)
def test_check_script_leaves_test_discovery_to_the_compiler(
    toolchain: Path, tmp_path: Path, tests: str
) -> None:
    """A failing test counts however it is laid out."""
    script = tmp_path / "script.blood"
    _ = script.write_text(f"pub fn main() {{}}\n{tests}", encoding="utf-8")
    done = run(toolchain, tmp_path, "check-script", str(script))
    assert done.returncode == 1
    assert f"FAIL {script}" in done.stdout


def test_check_script_accepts_a_script_without_tests(
    toolchain: Path, tmp_path: Path
) -> None:
    """Tests are optional in a script, although `blood test` refuses to find none."""
    script = tmp_path / "script.blood"
    _ = script.write_text("pub fn main() {}\n", encoding="utf-8")
    done = run(toolchain, tmp_path, "check-script", str(script))
    assert done.returncode == 0, done.stdout


def test_check_script_builds_the_program(toolchain: Path, tmp_path: Path) -> None:
    """Blood can refuse to build a program that passes every other check."""
    script = tmp_path / "script.blood"
    _ = script.write_text("pub fn main() { UNBUILDABLE }\n", encoding="utf-8")
    done = run(toolchain, tmp_path, "check-script", str(script))
    assert done.returncode == 1
    assert "UseUninit" in done.stdout


def test_verify_fails_when_an_anti_pattern_compiles(
    toolchain: Path, tmp_path: Path
) -> None:
    """A stand-in that accepts everything must make every anti-pattern fail."""
    done = run(toolchain, tmp_path, "verify")
    assert done.returncode == 1
    assert "ok   report: build" in done.stdout
    assert "FAIL refused/let_mut.blood" in done.stdout
    assert "now accepted; expected old_syntax" in done.stdout


def test_missing_script_is_a_usage_error(toolchain: Path, tmp_path: Path) -> None:
    """A wrong path is a usage error."""
    done = run(toolchain, tmp_path, "check-script", str(tmp_path / "none.blood"))
    assert done.returncode == EXIT_USAGE
