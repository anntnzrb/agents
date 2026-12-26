# /// script
# requires-python = ">=3.14"
# dependencies = []
# ///
"""Inspect the installed Blood compiler and run Blood code through its full checks.

The skill never copies language documentation. It routes to the documentation
bundled with the installed compiler and checks its own recipes against it.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import cast

SKILL_DIR = Path(__file__).resolve().parent.parent
COOKBOOK = SKILL_DIR / "cookbook"
STEP_TIMEOUT_SECONDS = 900
OUTPUT_LINES = 25
SCRIPT_MANIFEST = 'Package {\n    name: "script"\n    entry: "script.main"\n}\n'

EXIT_OK = 0
EXIT_FAILED = 1
EXIT_USAGE = 2
EXIT_TIMEOUT = 124
EXIT_MISSING = 127


class ToolError(Exception):
    """A failure that ends the command with a specific exit code."""

    def __init__(self, message: str, code: int) -> None:
        """Store the message for stderr and the process exit code."""
        super().__init__(message)
        self.code: int = code


@dataclass(frozen=True, slots=True)
class Step:
    """One compiler call and what it printed."""

    ok: bool
    output: str


def find_blood() -> Path:
    """Return the compiler on PATH, or in the official installer's directory."""
    found = shutil.which("blood")
    if found is not None:
        return Path(found)
    installed = Path.home() / ".blood" / "bin" / "blood"
    if installed.is_file():
        return installed
    raise ToolError("blood is not on PATH and not in ~/.blood/bin", EXIT_MISSING)


def run_blood(blood: Path, args: list[str], cwd: Path | None = None) -> Step:
    """Run the compiler and capture its combined output."""
    try:
        done = subprocess.run(
            [str(blood), *args],
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            encoding="utf-8",
            errors="replace",
            timeout=STEP_TIMEOUT_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired as error:
        raise ToolError(f"blood {' '.join(args)} timed out", EXIT_TIMEOUT) from error
    return Step(done.returncode == 0, done.stdout)


def parse_version(text: str) -> str:
    """Extract the X.Y.Z version that the compiler prints."""
    match = re.search(r"(?<!\d)(\d+\.\d+\.\d+)(?!\d)", text)
    if match is None:
        raise ToolError(f"cannot read a version from {text!r}", EXIT_FAILED)
    return match.group(1)


def version_key(version: str) -> tuple[int, ...]:
    """Order X.Y.Z versions by number."""
    return tuple(int(part) for part in version.split("."))


def verified_version() -> str:
    """Return the release that the recipes were last verified with."""
    text = (SKILL_DIR / "UPSTREAM.json").read_text(encoding="utf-8")
    pin = cast("dict[str, object]", json.loads(text))
    return parse_version(str(pin.get("release")))


def find_docs(blood: Path, version: str) -> Path | None:
    """Return the documentation bundled with the running compiler version."""
    real = blood.resolve()
    homes = [
        real.parent,
        real.parent.parent,
        Path.home() / ".blood" / "toolchains" / version,
        Path.home() / ".blood" / "toolchains" / f"v{version}",
    ]
    for home in homes:
        # The Windows archive nests the docs one level deeper than the others.
        for share in (home / "share", home / "share" / "blood"):
            docs = share / "skill"
            stamp = docs / ".version"
            if stamp.is_file() and stamp.read_text(encoding="utf-8").strip() == version:
                return docs
    return None


def doctor(*, online: bool) -> int:
    """Report the compiler, its documentation, and the state of the recipes."""
    blood = find_blood()
    version = parse_version(run_blood(blood, ["--version"]).output)
    verified = verified_version()
    docs = find_docs(blood, version)
    clang = os.environ.get("BLOOD_CC") or shutil.which("clang")
    print(f"blood: {version} ({blood})")
    print(f"docs: {docs or 'not bundled; use `blood guide list`'}")
    if docs is not None:
        print(f"upgrade notes: {docs.parent / 'migrations' / 'UPGRADE.md'}")
    print(f"clang: {clang or 'missing; Blood needs Clang 16+ to build'}")
    if version == verified:
        print(f"recipes: verified with {verified}")
    elif version_key(version) > version_key(verified):
        print(
            f"recipes: verified with older {verified}; run `verify` before copying one"
        )
    else:
        print(
            f"recipes: verified with newer {verified}; run `verify` before copying one"
        )
    if online:
        print(run_blood(blood, ["update", "--check"]).output.strip())
    return EXIT_OK if clang else EXIT_MISSING


def stage_script(source: Path, target: Path) -> None:
    """Turn a single-file script into a package so that all its code is checked."""
    text = source.read_text(encoding="utf-8")
    if text.startswith("#!"):
        text = text.partition("\n")[2]
    target.mkdir(parents=True)
    _ = (target / "package.blood").write_text(SCRIPT_MANIFEST, encoding="utf-8")
    body = f"namespace script\n{text}"
    _ = (target / "main.blood").write_text(body, encoding="utf-8")


def found_no_tests(step: Step) -> bool:
    """Tell a script without tests from a failure, since Blood fails both.

    Only the compiler's closing lines count: a test can print anything before them.
    """
    return step.output.rstrip().splitlines()[-2:] == [
        "refused : no matching tests",
        "listed=0 picked=0 executed=0 passed=0 failed=0 skipped=0 refused=1",
    ]


def check_script(blood: Path, source: Path) -> Step:
    """Check and lint every definition in one script, run its tests, and build it."""
    with tempfile.TemporaryDirectory(prefix="blood-script-") as temp:
        package = Path(temp) / "script"
        stage_script(source, package)
        # Blood refuses some programs only when it builds them.
        build = ["build", "script.main", "-o", str(Path(temp) / "program")]
        for command in (["check"], ["lint"], ["test"], build):
            step = run_blood(blood, command, package)
            if not step.ok and not (command == ["test"] and found_no_tests(step)):
                return step
    return Step(ok=True, output="")


def report(name: str, step: Step) -> bool:
    """Print one result and the end of the output when it failed."""
    print(f"{'ok  ' if step.ok else 'FAIL'} {name}", flush=True)
    if not step.ok:
        for line in step.output.strip().splitlines()[-OUTPUT_LINES:]:
            print(f"     {line}")
    return step.ok


def expected_refusal(source: Path) -> str:
    """Read the diagnostic that an anti-pattern must produce."""
    first = source.read_text(encoding="utf-8").partition("\n")[0]
    prefix = "// expect: "
    if not first.startswith(prefix):
        raise ToolError(f"{source}: first line must be `{prefix}CODE`", EXIT_USAGE)
    return first.removeprefix(prefix).strip()


def check_refused(blood: Path, source: Path) -> Step:
    """Confirm that the compiler still refuses an anti-pattern for its reason."""
    expected = expected_refusal(source)
    step = check_script(blood, source)
    if step.ok:
        return Step(ok=False, output=f"now accepted; expected {expected}")
    if expected not in step.output:
        return Step(ok=False, output=f"expected {expected}, got:\n{step.output}")
    return Step(ok=True, output="")


def verify() -> int:
    """Run every recipe and anti-pattern against the installed compiler."""
    blood = find_blood()
    version = parse_version(run_blood(blood, ["--version"]).output)
    print(f"blood {version}, recipes last verified with {verified_version()}")
    results: list[bool] = []
    with tempfile.TemporaryDirectory(prefix="blood-cookbook-") as temp:
        work = Path(temp) / "cookbook"
        ignored = shutil.ignore_patterns("scripts", "refused")
        _ = shutil.copytree(COOKBOOK, work, ignore=ignored)
        locked = run_blood(blood, ["pkg", "lock"], work)
        results.append(report("packages: pkg lock", locked))
        if locked.ok:
            packages = sorted(path.parent.name for path in work.glob("*/package.blood"))
            for package in packages:
                for command in ("check", "test"):
                    step = run_blood(blood, [command, package], work)
                    results.append(report(f"{package}: {command}", step))
                program = str(Path(temp) / package)
                step = run_blood(
                    blood, ["build", f"{package}.main", "-o", program], work
                )
                results.append(report(f"{package}: build", step))
            results.append(report("packages: lint", run_blood(blood, ["lint"], work)))
    for source in sorted((COOKBOOK / "scripts").glob("*.blood")):
        results.append(report(f"scripts/{source.name}", check_script(blood, source)))
    for source in sorted((COOKBOOK / "refused").glob("*.blood")):
        results.append(report(f"refused/{source.name}", check_refused(blood, source)))
    failed = results.count(False)
    print(f"{len(results) - failed} passed, {failed} failed")
    return EXIT_FAILED if failed else EXIT_OK


def check_scripts(sources: list[Path]) -> int:
    """Fully check the given single-file scripts."""
    for source in sources:
        if not source.is_file():
            raise ToolError(f"{source}: not a file", EXIT_USAGE)
    blood = find_blood()
    passed = [report(str(source), check_script(blood, source)) for source in sources]
    return EXIT_OK if all(passed) else EXIT_FAILED


class Options(argparse.Namespace):
    """Typed command-line options."""

    command: str = ""
    online: bool = False
    files: list[Path] = []  # noqa: RUF012


def build_parser() -> argparse.ArgumentParser:
    """Build the command-line parser."""
    parser = argparse.ArgumentParser(prog="blood-skill", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    doctor_parser = commands.add_parser(
        "doctor", help="show the compiler, its bundled docs, Clang, and recipe state"
    )
    _ = doctor_parser.add_argument(
        "--online", action="store_true", help="also ask whether a newer release exists"
    )
    script_parser = commands.add_parser(
        "check-script",
        help="check and lint every definition in scripts, run tests, and build",
    )
    _ = script_parser.add_argument("files", nargs="+", type=Path)
    _ = commands.add_parser(
        "verify", help="run all recipes and anti-patterns on the installed compiler"
    )
    return parser


def main() -> int:
    """Run one command and turn known failures into exit codes."""
    options = build_parser().parse_args(namespace=Options())
    try:
        if options.command == "doctor":
            return doctor(online=options.online)
        if options.command == "check-script":
            return check_scripts(options.files)
        return verify()
    except ToolError as error:
        print(f"error: {error}", file=sys.stderr)
        return error.code


if __name__ == "__main__":
    sys.exit(main())
