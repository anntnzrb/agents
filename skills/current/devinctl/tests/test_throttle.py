# Copyright (c) 2026
"""Verify slot serialization and adaptive concurrency control."""

import time

from tests.conftest import (
    EXIT_SUCCESS,
    THROTTLE_TEST_CEILING,
    Harness,
    int_field,
    str_field,
    throttle_record,
    wait_for_file_state,
)


def test_max_active_one_serializes_workers(harness: Harness) -> None:
    """Verify a single active slot serializes workers."""
    harness.env["DEVINCTL_MAX_ACTIVE"] = "1"
    first = harness.start("SLEEP 1 slot holder")
    second = harness.start("waiting for slot")
    _ = wait_for_file_state(harness, first, {"running"}, timeout=5.0)

    second_status = harness.status_file(second)
    assert second_status is not None
    assert str_field(second_status, "state") == "pending"

    waited = harness.invoke(
        "wait", first, second, "--all", "--timeout", "8", timeout=10.0
    )
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    rows = waited.json_lines()
    assert {str_field(row, "state") for row in rows[:-1]} == {"idle"}


def test_adaptive_throttle_decreases_blocks_and_recovers(harness: Harness) -> None:
    """Verify AIMD decreases, blocks, and recovers slot capacity."""
    env = {
        "DEVINCTL_MAX_ACTIVE": "4",
        "DEVINCTL_THROTTLE_WINDOWS": "0.5,1",
    }
    rate_ids: list[str] = []
    for index in range(3):
        started = harness.invoke(
            "run",
            "--timeout",
            "8",
            "--idle-timeout",
            "2",
            "--prompt",
            f"RATELIMIT burst {index}",
            env=env,
        )
        assert started.returncode == EXIT_SUCCESS, started.stderr
        rate_ids.append(str_field(started.json_lines()[0], "id"))
    for worker_id in rate_ids:
        _ = wait_for_file_state(harness, worker_id, {"parked"}, timeout=5.0)
    status_result = harness.invoke("status", env=env)
    throttle = throttle_record(status_result)
    assert int_field(throttle, "limit") < THROTTLE_TEST_CEILING

    sleeper = harness.start("SLEEP 1 throttle holder", env=env)
    _ = wait_for_file_state(harness, sleeper, {"running"}, timeout=5.0)
    blocked = harness.start("blocked worker", env=env)
    time.sleep(0.3)
    blocked_status = harness.status_file(blocked)
    assert blocked_status is not None
    assert str_field(blocked_status, "state") == "pending"

    waited = harness.invoke(
        "wait", sleeper, blocked, "--all", "--timeout", "8", timeout=10.0, env=env
    )
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    deadline = time.monotonic() + 4.0
    recovered = 1
    while time.monotonic() < deadline:
        probe = harness.invoke("status", env=env)
        recovered = int_field(throttle_record(probe), "limit")
        if recovered > 1:
            break
        time.sleep(0.2)
    assert recovered > 1
