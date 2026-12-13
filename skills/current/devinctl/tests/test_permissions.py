# Copyright (c) 2026
"""Verify permission handling, access modes, talk policies, and spawn guards."""

from tests.conftest import (
    EXIT_SUCCESS,
    EXIT_USAGE,
    Harness,
    is_json_object,
    str_field,
)


def test_permission_request_auto_approves_allow_always(harness: Harness) -> None:
    """Verify a permission request receives allow_always."""
    worker_id = harness.start("PERMISSION use the tool")
    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    result = harness.invoke("result", worker_id)
    assert "PERMISSION: allow_always" in result.stdout


def test_read_access_uses_plan_and_write_fails(harness: Harness) -> None:
    """Verify read access selects plan mode and blocks writes."""
    started = harness.invoke(
        "run",
        "--access",
        "read",
        "--timeout",
        "8",
        "--idle-timeout",
        "2",
        "--prompt",
        "WRITE a file",
    )
    assert started.returncode == EXIT_SUCCESS, started.stderr
    worker_id = str_field(started.json_lines()[0], "id")
    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    status = harness.status(worker_id)
    assert str_field(status, "access") == "read"
    assert str_field(status, "state") == "failed"
    assert "plan mode" in str_field(status, "error")
    methods = harness.events(worker_id)
    set_mode_events: list[object] = []
    for event in methods:
        message = event.get("msg")
        if not is_json_object(message):
            continue
        if message.get("method") != "session/set_mode":
            continue
        params = message.get("params")
        if is_json_object(params):
            set_mode_events.append(params.get("modeId"))
    assert "plan" in set_mode_events


def test_talk_none_and_parent_policies_are_enforced(harness: Harness) -> None:
    """Verify none and parent talk policies are enforced."""
    silent = harness.start("silent worker", "--talk", "none")
    waited = harness.invoke("wait", silent, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    denied = harness.invoke(
        "send", silent, "--prompt", "no talking", env={"DEVINCTL_WORKER_ID": silent}
    )
    assert denied.returncode == EXIT_USAGE
    assert str_field(denied.json_lines()[-1], "code") == "forbidden"

    parent_only = harness.start("parent-only worker", "--talk", "parent")
    waited = harness.invoke("wait", parent_only, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    peer_denied = harness.invoke(
        "send",
        parent_only,
        "--prompt",
        "no peer",
        env={"DEVINCTL_WORKER_ID": parent_only},
    )
    assert peer_denied.returncode == EXIT_USAGE
    assert str_field(peer_denied.json_lines()[-1], "code") == "forbidden"
    parent_allowed = harness.invoke(
        "send",
        "parent",
        "--prompt",
        "parent hello",
        env={"DEVINCTL_WORKER_ID": parent_only},
    )
    assert parent_allowed.returncode == EXIT_SUCCESS, parent_allowed.stderr


def test_worker_spawn_recursion_guard_and_rm_forbidden(harness: Harness) -> None:
    """Verify workers cannot spawn or mutate workers without permission."""
    normal = harness.start("normal worker")
    waited = harness.invoke("wait", normal, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    denied = harness.invoke(
        "run",
        "--prompt",
        "nested",
        env={"DEVINCTL_WORKER_ID": normal},
    )
    assert denied.returncode == EXIT_USAGE
    assert str_field(denied.json_lines()[-1], "code") == "forbidden"

    spawner = harness.start("spawner worker", "--allow-spawn")
    waited = harness.invoke("wait", spawner, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    allowed = harness.invoke(
        "run",
        "--name",
        "child-worker",
        "--timeout",
        "8",
        "--idle-timeout",
        "2",
        "--prompt",
        "nested child",
        env={"DEVINCTL_WORKER_ID": spawner},
    )
    assert allowed.returncode == EXIT_SUCCESS, allowed.stderr
    assert str_field(allowed.json_lines()[0], "id") == "child-worker"
    rm_denied = harness.invoke("rm", spawner, env={"DEVINCTL_WORKER_ID": spawner})
    assert rm_denied.returncode == EXIT_USAGE
    assert str_field(rm_denied.json_lines()[-1], "code") == "forbidden"
