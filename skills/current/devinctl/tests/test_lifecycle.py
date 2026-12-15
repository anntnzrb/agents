# Copyright (c) 2026
"""Verify worker state transitions, suspension, cleanup, and recovery."""

import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest
from devinctl import commands
from devinctl.arguments import Args

from tests.conftest import (
    CLI_PATH,
    EXIT_SUCCESS,
    EXIT_USAGE,
    EXIT_WAIT_TIMEOUT,
    EXPECTED_SESSION_NEW_COUNT,
    HARNESS_HOMES,
    Harness,
    decode_json_object,
    event_methods,
    int_field,
    object_field,
    str_field,
    wait_for_file_state,
    wait_for_pid_death,
    wait_for_turn_count,
)


def test_status_fields_model_config_and_computed_dead_state(
    harness: Harness,
) -> None:
    """Verify status exposes contract fields and detects a dead runner."""
    worker_id = harness.start("SLEEP 5 status probe")
    running = wait_for_file_state(harness, worker_id, {"running"}, timeout=5.0)
    runner_pid = int_field(running, "runner_pid")

    status = harness.status(worker_id)
    required = {
        "id",
        "state",
        "session_id",
        "runner_pid",
        "turns",
        "last_event_at",
        "last_tool",
        "tokens",
        "stop_reason",
        "error",
        "park_until",
        "updated_at",
        "effort",
        "cwd",
        "age",
        "idle_for",
        "model_config",
    }
    assert required.issubset(status.keys())
    tokens = object_field(status, "tokens")
    assert "input" in tokens
    assert "output" in tokens
    model_config = object_field(status, "model_config")
    assert str_field(model_config, "model") == "swe-2-1-medium"
    assert str_field(model_config, "thought_level") == "xhigh"
    assert str_field(model_config, "speed") == "standard"

    os.kill(runner_pid, signal.SIGTERM)
    wait_for_pid_death(runner_pid, timeout=3.0)
    dead = harness.status(worker_id)
    assert str_field(dead, "state") == "suspended"


def test_cancel_mid_sleep_resolves_cancelled(harness: Harness) -> None:
    """Verify cancelling a sleeping turn records a cancelled stop reason."""
    worker_id = harness.start("SLEEP 5 cancel me")
    _ = wait_for_file_state(harness, worker_id, {"running"}, timeout=5.0)

    cancelled = harness.invoke("cancel", worker_id)
    assert cancelled.returncode == EXIT_SUCCESS, cancelled.stderr
    rows = cancelled.json_lines()
    assert rows
    assert str_field(rows[0], "requested") == "cancel"

    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    status = harness.status(worker_id)
    assert str_field(status, "stop_reason") == "cancelled"


def test_close_then_send_respawns_with_session_load(harness: Harness) -> None:
    """Verify sending to a closed worker revives its stored session."""
    worker_id = harness.start("before close")
    first_wait = harness.invoke("wait", worker_id, "--timeout", "5")
    assert first_wait.returncode == EXIT_SUCCESS, first_wait.stderr
    first_session = str_field(harness.status(worker_id), "session_id")

    closed = harness.invoke("close", worker_id)
    assert closed.returncode == EXIT_SUCCESS, closed.stderr
    close_wait = harness.invoke("wait", worker_id, "--timeout", "5")
    assert close_wait.returncode == EXIT_SUCCESS, close_wait.stderr
    closed_status = wait_for_file_state(harness, worker_id, {"closed"}, timeout=5.0)
    assert str_field(closed_status, "state") == "closed"

    sent = harness.invoke("send", worker_id, "--prompt", "after close")
    assert sent.returncode == EXIT_SUCCESS, sent.stderr
    rows = sent.json_lines()
    assert rows
    assert str_field(rows[0], "outcome") == "revived"
    _ = wait_for_turn_count(harness, worker_id, 2, timeout=5.0)
    second_wait = harness.invoke("wait", worker_id, "--timeout", "5")
    assert second_wait.returncode == EXIT_SUCCESS, second_wait.stderr
    assert str_field(harness.status(worker_id), "session_id") == first_session

    methods = event_methods(harness.events(worker_id))
    assert methods.count("session/new") == EXPECTED_SESSION_NEW_COUNT
    assert "session/load" in methods
    result = harness.invoke("result", worker_id)
    assert "ECHO: after close" in result.stdout


def test_rate_limit_parks_then_resumes(harness: Harness) -> None:
    """Verify a zero-minute rate limit parks and resumes the worker."""
    started = harness.invoke(
        "run",
        "--timeout",
        "30",
        "--idle-timeout",
        "2",
        "--prompt",
        "RATELIMIT finish later",
        env={"DEVINCTL_RATE_LIMIT_EXTRA": "1"},
    )
    assert started.returncode == EXIT_SUCCESS, started.stderr
    rows = started.json_lines()
    assert rows
    worker_id = str_field(rows[0], "id")
    parked = wait_for_file_state(harness, worker_id, {"parked"}, timeout=5.0)
    assert str_field(parked, "state") == "parked"
    assert parked.get("park_until") is not None

    # A zero-minute reset parks only for the configured extra margin.
    waited = harness.invoke("wait", worker_id, "--timeout", "10", timeout=12.0)
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    assert str_field(harness.status(worker_id), "state") == "idle"
    result = harness.invoke("result", worker_id)
    assert "ECHO: Continue the task" in result.stdout


def test_hang_fails_as_stalled(harness: Harness) -> None:
    """Verify a silent agent fails as stalled."""
    worker_id = harness.start("HANG forever")
    waited = harness.invoke("wait", worker_id, "--timeout", "15", timeout=17.0)
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    status = harness.status(worker_id)
    assert str_field(status, "state") == "failed"
    assert "stalled" in str_field(status, "error")


def test_crash_fails_with_devin_exited(harness: Harness) -> None:
    """Verify a child process exit fails the worker."""
    worker_id = harness.start("CRASH immediately")
    waited = harness.invoke("wait", worker_id, "--timeout", "8")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    status = harness.status(worker_id)
    assert str_field(status, "state") == "failed"
    assert "devin exited" in str_field(status, "error")


def test_wait_respects_subsecond_deadline(
    harness: Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A short wait must not sleep past its deadline between status reads."""
    worker_id = harness.start("SLEEP 5 short wait")
    _ = wait_for_file_state(harness, worker_id, {"running"}, timeout=5.0)
    monkeypatch.setenv("DEVINCTL_HOME", str(harness.home))
    args = Args()
    args.ids = [worker_id]
    args.timeout = 0.125
    elapsed = 0.0

    def advance(seconds: float) -> None:
        nonlocal elapsed
        elapsed += seconds

    monkeypatch.setattr(time, "monotonic", lambda: elapsed)
    monkeypatch.setattr(time, "sleep", advance)
    assert commands.command_wait(args) == EXIT_WAIT_TIMEOUT
    assert elapsed == args.timeout


def test_wait_timeout_exits_124(harness: Harness) -> None:
    """Verify wait exits 124 after its timeout."""
    worker_id = harness.start("SLEEP 5 wait timeout")
    _ = wait_for_file_state(harness, worker_id, {"running"}, timeout=5.0)
    waited = harness.invoke("wait", worker_id, "--timeout", "0.2", timeout=3.0)
    assert waited.returncode == EXIT_WAIT_TIMEOUT
    assert waited.json_lines()


def test_unknown_id_exits_2(harness: Harness) -> None:
    """Verify unknown worker ids exit with usage status."""
    for args in (
        ("status", "missing-worker"),
        ("wait", "missing-worker"),
        ("result", "missing-worker"),
    ):
        result = harness.invoke(*args)
        assert result.returncode == EXIT_USAGE


def test_rm_refuses_live_runner_and_force_removes(harness: Harness) -> None:
    """Verify rm protects live runners and force removes them."""
    worker_id = harness.start("remove me")
    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    run_dir = harness.home / "runs" / worker_id
    assert run_dir.is_dir()

    refused = harness.invoke("rm", worker_id)
    assert refused.returncode == 1
    assert run_dir.is_dir()

    removed = harness.invoke("rm", worker_id, "--force", timeout=17.0)
    assert removed.returncode == EXIT_SUCCESS, removed.stderr
    assert not run_dir.exists()


def test_rm_removes_several_workers_with_removed_records(harness: Harness) -> None:
    """Verify rm accepts several ids and emits one removed record per worker."""
    first = harness.start("remove first")
    second = harness.start("remove second")
    waited = harness.invoke("wait", first, second, "--all", "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    removed = harness.invoke("rm", first, second, "--force", timeout=17.0)
    assert removed.returncode == EXIT_SUCCESS, removed.stderr
    rows = removed.json_lines()
    assert [(str_field(row, "type"), str_field(row, "id")) for row in rows] == [
        ("removed", first),
        ("removed", second),
    ]
    assert not (harness.home / "runs" / first).exists()
    assert not (harness.home / "runs" / second).exists()


def test_retry_after_stall_requeues_last_turn(harness: Harness) -> None:
    """Verify retry requeues prompts from a failed turn."""
    started = harness.invoke(
        "run",
        "--timeout",
        "8",
        "--idle-timeout",
        "0.5",
        "--prompt",
        "HANG retry me",
    )
    assert started.returncode == EXIT_SUCCESS, started.stderr
    worker_id = str_field(started.json_lines()[0], "id")
    waited = harness.invoke("wait", worker_id, "--timeout", "8")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    assert str_field(harness.status(worker_id), "state") == "failed"

    retried = harness.invoke("retry", worker_id)
    assert retried.returncode == EXIT_SUCCESS, retried.stderr
    rows = retried.json_lines()
    assert str_field(rows[0], "outcome") == "woken"
    _ = wait_for_file_state(harness, worker_id, {"running"}, timeout=5.0)


@pytest.mark.skipif(
    not sys.platform.startswith("linux"),
    reason="ps reports a symlinked interpreter by its own name only on Linux",
)
def test_owner_skips_nix_wrapped_launcher(harness: Harness) -> None:
    """Verify owner detection skips Nix wrapper launchers."""
    bin_dir = harness.tmp_path / "bin"
    bin_dir.mkdir()
    wrapper = bin_dir / ".uv-wrapped"
    wrapper.symlink_to(sys.executable)
    owner_bin = bin_dir / "fakeharness"
    owner_bin.symlink_to(sys.executable)
    out = harness.tmp_path / "run.out"
    launch = [
        str(wrapper),
        "-c",
        "import subprocess, sys; sys.exit(subprocess.call(sys.argv[1:]))",
        sys.executable,
        str(CLI_PATH),
        "run",
        "--timeout",
        "8",
        "--prompt",
        "SLEEP 2 ECHOALL wrapped launcher",
    ]
    hold = (
        "import subprocess, sys, time; "
        "out = open(sys.argv[1], 'w'); "
        "subprocess.call(sys.argv[2:], stdout=out); out.close(); time.sleep(30)"
    )
    owner = subprocess.Popen(
        [str(owner_bin), "-c", hold, str(out), *launch],
        env={**harness.env, "DEVINCTL_OWNER_POLL": "0.2"},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline and not (
            out.exists() and out.read_text(encoding="utf-8").strip()
        ):
            time.sleep(0.1)
        worker_id = str_field(decode_json_object(out.read_text("utf-8")), "id")
        status = wait_for_file_state(harness, worker_id, {"idle"}, timeout=10.0)
        assert str_field(object_field(status, "owner"), "name") == "fakeharness"
        owner.kill()
        _ = owner.wait(timeout=3)
        _ = wait_for_file_state(harness, worker_id, {"suspended"}, timeout=10.0)
        wait_for_pid_death(int_field(status, "runner_pid"), timeout=5.0)
    finally:
        if owner.poll() is None:
            owner.kill()
            _ = owner.wait(timeout=3)


def test_owner_death_suspends_and_resume_completes(harness: Harness) -> None:
    """Verify owner death suspends work and resume completes it."""
    owner = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(60)"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        worker_id = harness.start(
            "SLEEP 0.5 ECHOALL owner death",
            env={
                "DEVINCTL_OWNER_PID": str(owner.pid),
                "DEVINCTL_OWNER_POLL": "0.2",
            },
        )
        running = wait_for_file_state(harness, worker_id, {"running"}, timeout=5.0)
        runner_pid = int_field(running, "runner_pid")
        devin = object_field(running, "devin")
        devin_pid = int_field(devin, "pid")
        owner.kill()
        _ = owner.wait(timeout=3)
        suspended = wait_for_file_state(harness, worker_id, {"suspended"}, timeout=10.0)
        assert str_field(suspended, "error") == "owner exited"
        wait_for_pid_death(runner_pid, timeout=3.0)
        wait_for_pid_death(devin_pid, timeout=3.0)

        resumed = harness.invoke("resume", worker_id)
        assert resumed.returncode == EXIT_SUCCESS, resumed.stderr
        assert str_field(resumed.json_lines()[0], "outcome") == "revived"
        waited = harness.invoke("wait", worker_id, "--timeout", "8")
        assert waited.returncode == EXIT_SUCCESS, waited.stderr
        result = harness.invoke("result", worker_id)
        assert "interrupted" in result.stdout
    finally:
        if owner.poll() is None:
            owner.kill()
            _ = owner.wait(timeout=3)


def test_reaper_kills_orphaned_fake_and_resume_works(harness: Harness) -> None:
    """Verify reaping orphans the fake and resume recovers."""
    worker_id = harness.start("SLEEP 0.5 ECHOALL reap me")
    running = wait_for_file_state(harness, worker_id, {"running"}, timeout=5.0)
    runner_pid = int_field(running, "runner_pid")
    devin = object_field(running, "devin")
    devin_pid = int_field(devin, "pid")
    os.kill(runner_pid, signal.SIGKILL)
    wait_for_pid_death(runner_pid, timeout=3.0)

    status = harness.status(worker_id)
    assert str_field(status, "state") == "suspended"
    assert str_field(status, "error") == "runner exited"
    wait_for_pid_death(devin_pid, timeout=3.0)

    resumed = harness.invoke("resume", worker_id)
    assert resumed.returncode == EXIT_SUCCESS, resumed.stderr
    waited = harness.invoke("wait", worker_id, "--timeout", "8")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    result = harness.invoke("result", worker_id)
    assert "interrupted" in result.stdout


def test_no_fake_or_runner_processes_leak(harness: Harness) -> None:
    """Verify closing workers leaves no fake or runner process."""
    worker_id = harness.start("leak check")
    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    harness.close_all()
    homes = set(HARNESS_HOMES)
    leaks: list[str] = []
    proc = Path("/proc")
    if proc.is_dir():
        for entry in proc.iterdir():
            if not entry.name.isdigit():
                continue
            try:
                cmdline = (entry / "cmdline").read_bytes().split(b"\0")
                environ = (entry / "environ").read_bytes().split(b"\0")
            except OSError, PermissionError:
                continue
            command_text = b" ".join(cmdline)
            if b"fake_devin.py" not in command_text and b"_runner" not in command_text:
                continue
            environment_text = b"\n".join(environ)
            if any(home.encode() in environment_text for home in homes):
                leaks.append(f"{entry.name}: {command_text!r}")
    assert leaks == []
