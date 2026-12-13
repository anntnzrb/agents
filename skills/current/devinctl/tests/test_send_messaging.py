# Copyright (c) 2026
"""Verify prompt delivery, effort controls, and worker messaging."""

from tests.conftest import (
    EXIT_SUCCESS,
    EXPECTED_WORKER_COUNT,
    Harness,
    read_message_envelopes,
    str_field,
    wait_for_file_state,
    wait_for_status_field,
    wait_for_turn_count,
)


def test_send_after_idle_queues_and_keeps_session(harness: Harness) -> None:
    """Verify an idle follow-up queues in the same session."""
    worker_id = harness.start("first task")
    first_wait = harness.invoke("wait", worker_id, "--timeout", "5")
    assert first_wait.returncode == EXIT_SUCCESS, first_wait.stderr
    first_status = harness.status(worker_id)
    first_session = str_field(first_status, "session_id")

    sent = harness.invoke("send", worker_id, "--prompt", "second task")
    assert sent.returncode == EXIT_SUCCESS, sent.stderr
    sent_rows = sent.json_lines()
    assert sent_rows
    assert str_field(sent_rows[0], "outcome") == "woken"

    _ = wait_for_turn_count(harness, worker_id, 2, timeout=5.0)
    second_wait = harness.invoke("wait", worker_id, "--timeout", "5")
    assert second_wait.returncode == EXIT_SUCCESS, second_wait.stderr
    second_status = harness.status(worker_id)
    assert str_field(second_status, "session_id") == first_session
    result = harness.invoke("result", worker_id)
    assert "ECHO: second task" in result.stdout


def test_send_during_running_turn_is_steered(harness: Harness) -> None:
    """Verify a mid-turn prompt is steered into the final reply."""
    worker_id = harness.start("SLEEP 1 base work")
    _ = wait_for_file_state(harness, worker_id, {"running"}, timeout=5.0)

    sent = harness.invoke("send", worker_id, "--prompt", "extra instruction")
    assert sent.returncode == EXIT_SUCCESS, sent.stderr
    rows = sent.json_lines()
    assert rows
    assert str_field(rows[0], "outcome") == "injected"

    waited = harness.invoke("wait", worker_id, "--timeout", "6")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    result = harness.invoke("result", worker_id)
    assert "STEER: extra instruction" in result.stdout


def test_send_two_ids_and_all_workers(harness: Harness) -> None:
    """Verify send handles explicit id lists and --all."""
    first = harness.start("first recipient")
    second = harness.start("second recipient")
    for worker_id in (first, second):
        waited = harness.invoke("wait", worker_id, "--timeout", "5")
        assert waited.returncode == EXIT_SUCCESS, waited.stderr

    sent = harness.invoke("send", first, second, "--prompt", "two targets")
    assert sent.returncode == EXIT_SUCCESS, sent.stderr
    rows = sent.json_lines()
    assert [str_field(row, "id") for row in rows] == [first, second]
    assert {str_field(row, "outcome") for row in rows} == {"woken"}

    for worker_id in (first, second):
        _ = wait_for_turn_count(harness, worker_id, 2, timeout=5.0)
    sent_all = harness.invoke("send", "--all", "--prompt", "broadcast work")
    assert sent_all.returncode == EXIT_SUCCESS, sent_all.stderr
    all_rows = sent_all.json_lines()
    assert {str_field(row, "id") for row in all_rows} == {first, second}
    assert {str_field(row, "outcome") for row in all_rows} == {"woken"}


def test_set_effort_while_idle_changes_future_turn(harness: Harness) -> None:
    """Verify an idle effort change affects the next turn."""
    worker_id = harness.start("initial effort")
    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr

    changed = harness.invoke("set", worker_id, "--effort", "low")
    assert changed.returncode == EXIT_SUCCESS, changed.stderr
    rows = changed.json_lines()
    assert str_field(rows[0], "requested") == "effort"
    _ = wait_for_status_field(harness, worker_id, "effort", "low", timeout=5.0)

    sent = harness.invoke("send", worker_id, "--prompt", "echo new effort")
    assert sent.returncode == EXIT_SUCCESS, sent.stderr
    _ = wait_for_turn_count(harness, worker_id, 2, timeout=5.0)
    result = harness.invoke("result", worker_id)
    assert "effort=low" in result.stdout


def test_set_effort_during_turn_applies_after_turn(harness: Harness) -> None:
    """Verify a mid-turn effort change applies after the turn."""
    worker_id = harness.start("SLEEP 1 effort timing")
    _ = wait_for_file_state(harness, worker_id, {"running"}, timeout=5.0)
    changed = harness.invoke("set", worker_id, "--effort", "max")
    assert changed.returncode == EXIT_SUCCESS, changed.stderr

    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    result = harness.invoke("result", worker_id)
    assert "effort=xhigh" in result.stdout
    _ = wait_for_status_field(harness, worker_id, "effort", "max", timeout=5.0)

    sent = harness.invoke("send", worker_id, "--prompt", "echo max effort")
    assert sent.returncode == EXIT_SUCCESS, sent.stderr
    _ = wait_for_turn_count(harness, worker_id, 2, timeout=5.0)
    second = harness.invoke("result", worker_id)
    assert "effort=max" in second.stdout


def test_cancel_all_cancels_every_running_worker(harness: Harness) -> None:
    """Verify cancel --all cancels every running worker."""
    first = harness.start("SLEEP 4 cancel one")
    second = harness.start("SLEEP 4 cancel two")
    for worker_id in (first, second):
        _ = wait_for_file_state(harness, worker_id, {"running"}, timeout=5.0)

    cancelled = harness.invoke("cancel", "--all")
    assert cancelled.returncode == EXIT_SUCCESS, cancelled.stderr
    rows = cancelled.json_lines()
    assert {str_field(row, "id") for row in rows} == {first, second}
    waited = harness.invoke("wait", first, second, "--all", "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    for worker_id in (first, second):
        assert str_field(harness.status(worker_id), "stop_reason") == "cancelled"


def test_mesh_preamble_lists_sibling_ids(harness: Harness) -> None:
    """Verify mesh preambles list sibling ids and broadcast rules."""
    started = harness.invoke(
        "run",
        "--name",
        "meshy",
        "--mesh",
        "--timeout",
        "8",
        "--idle-timeout",
        "2",
        "--effort",
        "low",
        "--effort",
        "high",
        "--prompt",
        "ECHOALL mesh preamble",
    )
    assert started.returncode == EXIT_SUCCESS, started.stderr
    ids = [str_field(row, "id") for row in started.json_lines()]
    assert ids == ["meshy-low", "meshy-high"]
    for worker_id in ids:
        waited = harness.invoke("wait", worker_id, "--timeout", "5")
        assert waited.returncode == EXIT_SUCCESS, waited.stderr
    low_result = harness.invoke("result", "meshy-low")
    high_result = harness.invoke("result", "meshy-high")
    assert "meshy-high" in low_result.stdout
    assert "meshy-low" in high_result.stdout
    assert "never to broadcasts" in low_result.stdout


def test_worker_to_worker_send_is_framed(harness: Harness) -> None:
    """Verify direct worker messages carry sender framing."""
    started = harness.invoke(
        "run",
        "--name",
        "peer",
        "--mesh",
        "--timeout",
        "8",
        "--idle-timeout",
        "2",
        "--effort",
        "low",
        "--effort",
        "high",
        "--prompt",
        "peer setup",
    )
    assert started.returncode == EXIT_SUCCESS, started.stderr
    for worker_id in ("peer-low", "peer-high"):
        waited = harness.invoke("wait", worker_id, "--timeout", "5")
        assert waited.returncode == EXIT_SUCCESS, waited.stderr

    sent = harness.invoke(
        "send",
        "peer-high",
        "--prompt",
        "ECHOALL hello peer",
        env={"DEVINCTL_WORKER_ID": "peer-low"},
    )
    assert sent.returncode == EXIT_SUCCESS, sent.stderr
    assert str_field(sent.json_lines()[0], "outcome") == "woken"
    _ = wait_for_turn_count(harness, "peer-high", 2, timeout=5.0)
    result = harness.invoke("result", "peer-high")
    assert "[message m-" in result.stdout
    assert "from peer-low" in result.stdout


def test_worker_broadcast_all_marks_only_mesh_group(harness: Harness) -> None:
    """Verify mesh broadcasts reach only group peers."""
    started = harness.invoke(
        "run",
        "--name",
        "wide",
        "--mesh",
        "--timeout",
        "8",
        "--idle-timeout",
        "2",
        "--effort",
        "low",
        "--effort",
        "high",
        "--prompt",
        "broadcast setup",
    )
    assert started.returncode == EXIT_SUCCESS, started.stderr
    for worker_id in ("wide-low", "wide-high"):
        waited = harness.invoke("wait", worker_id, "--timeout", "5")
        assert waited.returncode == EXIT_SUCCESS, waited.stderr

    sent = harness.invoke(
        "send",
        "--all",
        "--prompt",
        "group broadcast",
        env={"DEVINCTL_WORKER_ID": "wide-low"},
    )
    assert sent.returncode == EXIT_SUCCESS, sent.stderr
    rows = sent.json_lines()
    assert {str_field(row, "id") for row in rows} == {"wide-low", "wide-high"}
    envelopes = [
        row
        for row in read_message_envelopes(harness)
        if row.get("from") == "wide-low" and row.get("body") == "group broadcast"
    ]
    assert len(envelopes) == EXPECTED_WORKER_COUNT
    assert all(row.get("broadcast") is True for row in envelopes)


def test_send_parent_logs_and_messages_reads_it(harness: Harness) -> None:
    """Verify parent messages are logged and readable."""
    sent = harness.invoke("send", "parent", "--prompt", "parent note")
    assert sent.returncode == EXIT_SUCCESS, sent.stderr
    assert str_field(sent.json_lines()[0], "outcome") == "injected"

    messages = harness.invoke("messages", "--to", "parent")
    assert messages.returncode == EXIT_SUCCESS, messages.stderr
    rows = messages.json_lines()
    assert rows
    assert str_field(rows[0], "type") == "message"
    assert str_field(rows[0], "body") == "parent note"
    assert str_field(rows[0], "outcome") == "injected"
