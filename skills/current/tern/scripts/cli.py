# /// script
# requires-python = ">=3.14"
# dependencies = []
# ///
# Copyright (c) 2026
"""Probe the installed Tern for the behaviors the tern skill documents."""

from __future__ import annotations

import argparse
import json
import os
import secrets
import shlex
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, cast

if TYPE_CHECKING:
    from collections.abc import Sequence

EXIT_CODE = 3
MARKER = "tern-probe-marker"
# Raw OSC 133 prompts, and what the skill documents for `wait --until prompt` on
# each: Tern 0.9.54 misses a prompt whose 133;A and 133;B marks sit on two lines.
OSC_PROMPTS = {
    "one_line": (r"\033]133;A\007$ \033]133;B\007", "works"),
    "two_line": (r"\033]133;A\007top\n$ \033]133;B\007", "timeout"),
}
HIDDEN_SIZE = (80, 24)
TIMEOUT_STATUS = 124

type Json = dict[str, object]


class ProbeError(Exception):
    """Tern failed in a way that stops the probe."""


@dataclass
class Check:
    """One observed behavior and what the skill documents for it."""

    observed: object
    documented: object

    def as_json(self) -> Json:
        """Return the check with its verdict."""
        return {
            "observed": self.observed,
            "documented": self.documented,
            "matches": self.documented is None or self.observed == self.documented,
        }


@dataclass
class Probe:
    """A Tern command line and the session the probe owns."""

    tern: list[str]
    timeout: int
    session: str = field(default_factory=lambda: f"tern-probe-{secrets.token_hex(4)}")

    def run(self, *args: str) -> subprocess.CompletedProcess[str]:
        """Run Tern with a hard limit beyond the probe's own waits."""
        try:
            return subprocess.run(
                [*self.tern, *args],
                capture_output=True,
                text=True,
                check=False,
                timeout=self.timeout + 15,
            )
        except subprocess.TimeoutExpired as error:
            raise ProbeError(f"tern {shlex.join(args)} hung") from error

    def json(self, *args: str) -> Json:
        """Run a Tern command that prints JSON, failing on any error."""
        result = self.run(*args)
        if result.returncode != 0:
            detail = (result.stderr or result.stdout).strip()
            raise ProbeError(f"tern {shlex.join(args)}: {detail}")
        try:
            data = cast("object", json.loads(result.stdout))
        except json.JSONDecodeError as error:
            raise ProbeError(f"tern {shlex.join(args)} printed no JSON") from error
        if not isinstance(data, dict):
            raise ProbeError(f"tern {shlex.join(args)} printed no JSON object")
        return cast("Json", data)

    def block(self, created: Json) -> str:
        """Return the `SESSION/BLOCK` selector for a created block."""
        return f"{self.session}/{created['block']}"

    def wait(self, block: str, until: str) -> int:
        """Wait on a block and return Tern's exit status."""
        return self.run(
            "wait", block, "--until", until, "--timeout", str(self.timeout)
        ).returncode


def resolve_tern() -> list[str] | None:
    """Return the Tern command: `TERN_CLI`, then `TERN_EXE`, then `PATH`."""
    if configured := os.environ.get("TERN_CLI"):
        return shlex.split(configured)
    if (exe := os.environ.get("TERN_EXE")) and shutil.which(exe):
        return [exe]
    found = shutil.which("tern")
    return [found] if found else None


def find_session(listing: Json, name: str) -> Json | None:
    """Return the session called `name` from `tern ls --json`."""
    sessions = cast("list[Json]", listing.get("sessions", []))
    return next((s for s in sessions if s.get("name") == name), None)


def find_pane(inspection: Json, pane: object) -> Json | None:
    """Return one pane from `tern inspect --json`."""
    panes = cast("list[Json]", inspection.get("panes", []))
    return next((p for p in panes if p.get("pane") == pane), None)


def prompt_verdict(status: int) -> str:
    """Name the outcome of `wait --until prompt`."""
    if status == 0:
        return "works"
    if status == TIMEOUT_STATUS:
        return "timeout"
    return f"status {status}"


def check_exit(probe: Probe, checks: dict[str, Check]) -> None:
    """Exit status propagation and capture of an exited block."""
    script = f"echo {MARKER}; exit {EXIT_CODE}"
    created = probe.json(
        "new", "tab", probe.session, "--keep-open", "--json", "--", "sh", "-c", script
    )
    block = probe.block(created)
    checks["wait_exit_status"] = Check(probe.wait(block, "exit"), EXIT_CODE)
    captured = probe.json("capture", block, "--json")
    checks["capture_text"] = Check(
        observed=MARKER in str(captured.get("text", "")), documented=True
    )


def check_osc_prompts(probe: Probe, checks: dict[str, Check]) -> None:
    """Prompt detection from raw OSC 133 marks on one line and on two."""
    for name, (prompt, documented) in OSC_PROMPTS.items():
        script = f"sleep 1; printf '{prompt}'; sleep 60"
        created = probe.json(
            "new",
            "tab",
            probe.session,
            "--keep-open",
            "--json",
            "--",
            "sh",
            "-c",
            script,
        )
        status = probe.wait(probe.block(created), "prompt")
        checks[f"wait_prompt_osc133_{name}"] = Check(prompt_verdict(status), documented)


def check_shell(probe: Probe, shell_block: str, checks: dict[str, Check]) -> None:
    """Prompt waits and interrupts in the default shell."""
    _ = probe.wait(shell_block, "idle=1500")
    process = probe.json("process", shell_block, "--json")
    child = cast("Json", process.get("child", {}))
    shell = str(child.get("name", ""))
    _ = probe.run("run", shell_block, "true")
    status = probe.wait(shell_block, "prompt")
    # The outcome depends on the user's prompt, not on the shell, so the skill
    # documents no expectation; `prompt_wait_usable` reports it.
    checks["wait_prompt_shell"] = Check(
        {"shell": shell, "result": prompt_verdict(status)}, None
    )
    _ = probe.run("run", shell_block, "sleep 60")
    _ = probe.wait(shell_block, "idle=800")
    sent = probe.run("send", shell_block, "keys", "ctrl+c")
    _ = probe.wait(shell_block, "idle=800")
    after = probe.json("process", shell_block, "--json")
    foreground = cast("Json", after.get("foreground", {}))
    checks["send_ctrl_c"] = Check(
        observed=sent.returncode == 0 and foreground.get("pid") == child.get("pid"),
        documented=True,
    )


def probe_tern(probe: Probe) -> dict[str, Check]:
    """Create a hidden session, observe Tern, and remove the session."""
    checks: dict[str, Check] = {}
    created = probe.json("new", "session", probe.session, "--keep-open", "--json")
    try:
        session = find_session(probe.json("ls", "--json"), probe.session)
        checks["new_session_hidden"] = Check(
            observed=session is not None and session.get("shown") is False,
            documented=True,
        )
        pane = find_pane(probe.json("inspect", "--json"), created["block"])
        size = (pane.get("cols"), pane.get("rows")) if pane else None
        checks["hidden_pane_size"] = Check(
            list(size) if size else None, list(HIDDEN_SIZE)
        )
        check_exit(probe, checks)
        check_osc_prompts(probe, checks)
        check_shell(probe, probe.block(created), checks)
    finally:
        _ = probe.run("kill", "session", probe.session)
    return checks


def command_probe(args: argparse.Namespace) -> int:
    """Run the probe and print its report."""
    if sys.platform == "win32":
        print("tern probe: supports macOS and Linux only", file=sys.stderr)
        return 2
    tern = resolve_tern()
    if tern is None:
        print("tern probe: no tern on PATH; set TERN_CLI", file=sys.stderr)
        return 127
    probe = Probe(tern, cast("int", args.timeout))
    try:
        version = probe.run("--version")
        if version.returncode != 0:
            raise ProbeError("tern --version failed")
        _ = probe.json("ls", "--json")
        checks = probe_tern(probe)
    except OSError as error:
        print(f"tern probe: cannot run tern: {error}", file=sys.stderr)
        return 127
    except ProbeError as error:
        print(f"tern probe: {error}", file=sys.stderr)
        return 1
    report = {name: check.as_json() for name, check in checks.items()}
    drift = [name for name, check in report.items() if not check["matches"]]
    shell_prompt = cast("dict[str, str]", checks["wait_prompt_shell"].observed)
    output = {
        "tern": version.stdout.strip(),
        "prompt_wait_usable": shell_prompt["result"] == "works",
        "checks": report,
        "drift": drift,
    }
    print(json.dumps(output, indent=2))
    return 1 if drift else 0


def main(argv: Sequence[str] | None = None) -> int:
    """Parse arguments and dispatch."""
    parser = argparse.ArgumentParser(prog="cli.py", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    probe = commands.add_parser(
        "probe",
        help="check documented Tern behaviors in a hidden session",
        description=(
            "Create a hidden Tern session, observe the behaviors the skill "
            "documents, kill the session, and print JSON. Exits 0 when every "
            "observation matches, 1 on drift or a Tern failure."
        ),
    )
    _ = probe.add_argument(
        "--timeout", type=int, default=5, help="seconds per wait (default: 5)"
    )
    args = parser.parse_args(argv)
    return command_probe(args)


if __name__ == "__main__":
    raise SystemExit(main())
