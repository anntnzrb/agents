# Copyright (c) 2026
"""Verify inspection, streaming, logs, statistics, and compact output."""

import os
import signal
import subprocess
import sys
import time

from tests.conftest import (
    CLI_PATH,
    EXIT_SUCCESS,
    EXPECTED_INPUT_TOKENS,
    EXPECTED_OUTPUT_TOKENS,
    EXPECTED_WORKER_COUNT,
    POLL_INTERVAL,
    Harness,
    decode_json_object,
    int_field,
    is_json_object,
    list_field,
    object_field,
    required_field,
    str_field,
    wait_for_file_state,
)


def test_tail_projection_skips_thought_chunks(harness: Harness) -> None:
    """Verify tail projection omits thought chunks."""
    worker_id = harness.start("tail me")
    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr

    raw = harness.invoke("tail", worker_id, "--raw")
    assert raw.returncode == EXIT_SUCCESS, raw.stderr
    assert "agent_thought_chunk" in raw.stdout

    projected = harness.invoke("tail", worker_id)
    assert projected.returncode == EXIT_SUCCESS, projected.stderr
    rows = projected.json_lines()
    assert rows
    kinds = [str_field(row, "kind") for row in rows]
    assert "agent_thought_chunk" not in kinds
    message_texts = [
        str_field(row, "text")
        for row in rows
        if str_field(row, "kind") == "agent_message_chunk"
    ]
    assert any("ECHO: tail me" in text for text in message_texts)


def wait_for_inspected_tool(harness: Harness, worker_id: str, timeout: float) -> None:
    """Wait until the worker's event log holds a tool call of its running turn."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        inspected = harness.invoke("inspect", worker_id, "--events", "5")
        rows = inspected.json_lines() if inspected.returncode == EXIT_SUCCESS else []
        turn = rows[0].get("turn") if rows else None
        if is_json_object(turn) and turn.get("tools"):
            return
        time.sleep(POLL_INTERVAL)
    message = f"{worker_id} recorded no tool call within {timeout}s"
    raise AssertionError(message)


def test_inspect_running_turn_shows_tools_and_queue(harness: Harness) -> None:
    """Verify inspect exposes tools and queued prompts."""
    worker_id = harness.start("SLEEP 5 inspect me")
    running = wait_for_file_state(harness, worker_id, {"running"}, timeout=5.0)
    runner_pid = int_field(running, "runner_pid")
    # The runner records the fake's tool call after it reports `running`; stop it
    # only once that event is logged, or a loaded machine inspects an empty turn.
    wait_for_inspected_tool(harness, worker_id, timeout=5.0)
    os.kill(runner_pid, signal.SIGSTOP)
    try:
        sent = harness.invoke("send", worker_id, "--prompt", "queued steer")
        assert sent.returncode == EXIT_SUCCESS, sent.stderr

        inspected = harness.invoke("inspect", worker_id, "--events", "5")
    finally:
        os.kill(runner_pid, signal.SIGCONT)
    assert inspected.returncode == EXIT_SUCCESS, inspected.stderr
    rows = inspected.json_lines()
    assert rows
    row = rows[0]
    assert str_field(row, "type") == "inspect"
    turn = object_field(row, "turn")
    tools_value = list_field(turn, "tools")
    assert tools_value
    first_tool = tools_value[0]
    if not is_json_object(first_tool):
        message = f"tool is not an object: {first_tool!r}"
        raise AssertionError(message)
    assert str_field(first_tool, "title") == "fake tool"
    queued_value = list_field(row, "queued")
    previews = [
        str_field(item, "preview") for item in queued_value if is_json_object(item)
    ]
    assert any("queued steer" in preview for preview in previews)
    recent = required_field(row, "recent")
    assert isinstance(recent, list)


def test_watch_until_done_emits_state_and_turn_events(harness: Harness) -> None:
    """Verify watch emits state and turn events until completion."""
    command = [
        sys.executable,
        str(CLI_PATH),
        "watch",
        "--interval",
        "0.1",
        "--until-done",
    ]
    process = subprocess.Popen(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=harness.env,
    )
    worker_id = harness.start("SLEEP 2 watch me")
    try:
        stdout, stderr = process.communicate(timeout=8.0)
    except subprocess.TimeoutExpired:
        process.kill()
        _ = process.communicate()
        message = "watch --until-done did not exit"
        raise AssertionError(message) from None
    assert process.returncode == EXIT_SUCCESS, stderr
    rows = [decode_json_object(line) for line in stdout.splitlines() if line.strip()]
    events = [str_field(row, "event") for row in rows if row.get("type") == "event"]
    assert "state" in events, rows
    assert "turn" in events, rows
    assert any(row.get("id") == worker_id for row in rows)


def test_stats_totals_match_fake_usage(harness: Harness) -> None:
    """Verify stats sum fake usage by effort and state."""
    first = harness.start("stats one")
    second = harness.start("stats two")
    for worker_id in (first, second):
        waited = harness.invoke("wait", worker_id, "--timeout", "5")
        assert waited.returncode == EXIT_SUCCESS, waited.stderr

    stats = harness.invoke("stats")
    assert stats.returncode == EXIT_SUCCESS, stats.stderr
    rows = stats.json_lines()
    assert rows
    row = rows[0]
    assert int_field(row, "workers") == EXPECTED_WORKER_COUNT
    assert int_field(row, "turns") == EXPECTED_WORKER_COUNT
    assert int_field(row, "input_tokens") == EXPECTED_INPUT_TOKENS
    assert int_field(row, "output_tokens") == EXPECTED_OUTPUT_TOKENS
    assert int_field(row, "cached_tokens") == 0
    by_effort = object_field(row, "by_effort")
    xhigh = object_field(by_effort, "xhigh")
    assert int_field(xhigh, "turns") == EXPECTED_WORKER_COUNT
    throttle = object_field(row, "throttle")
    assert "limit" in throttle


def test_logs_print_runner_output(harness: Harness) -> None:
    """Verify logs include runner and fake-agent stderr."""
    worker_id = harness.start("logs please")
    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    logs = harness.invoke("logs", worker_id, "--lines", "20")
    assert logs.returncode == EXIT_SUCCESS, logs.stderr
    assert "fake devin acp ready" in logs.stdout


def test_doctor_reports_gate_and_thought_levels(harness: Harness) -> None:
    """Verify doctor reports gate and thought-level configuration."""
    doctor = harness.invoke("doctor")
    assert doctor.returncode == EXIT_SUCCESS, doctor.stderr
    rows = doctor.json_lines()
    assert rows
    row = rows[0]
    assert str_field(row, "type") == "doctor"
    gate = object_field(row, "gate")
    assert gate.get("ok") is True
    options = object_field(row, "config_options")
    thought = object_field(options, "thought_level")
    values = list_field(thought, "values")
    assert set(values) == {"low", "medium", "high", "xhigh", "max"}
    assert "devin 3000.17.16" in str_field(row, "devin_version")


def test_doctor_lists_only_gate_allowed_models_unless_full(harness: Harness) -> None:
    """Verify doctor hides models outside the gate unless --full is passed."""
    compact = harness.invoke("doctor")
    assert compact.returncode == EXIT_SUCCESS, compact.stderr
    model = object_field(
        object_field(compact.json_lines()[0], "config_options"), "model"
    )
    assert list_field(model, "values") == ["swe-2-1-medium"]
    full = harness.invoke("doctor", "--full")
    assert full.returncode == EXIT_SUCCESS, full.stderr
    options = object_field(full.json_lines()[0], "config_options")
    model = object_field(options, "model")
    assert set(list_field(model, "values")) == {
        "swe-2-1-medium",
        "swe-2-1-priority",
        "claude-opus-5-5-medium",
    }


def test_doctor_paid_model_exits_one(harness: Harness) -> None:
    """Verify doctor exits nonzero for a paid initial model."""
    doctor = harness.invoke("doctor", env={"FAKE_DEVIN_MODEL": "claude-opus-5-5"})
    assert doctor.returncode == 1
    rows = doctor.json_lines()
    assert rows
    assert str_field(rows[-1], "type") == "error"
    assert str_field(rows[-1], "code") == "gate"


def test_status_fields_and_tsv_output(harness: Harness) -> None:
    """Verify field filtering and TSV status output shapes."""
    worker_id = harness.start("status shape")
    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    filtered = harness.invoke("status", worker_id, "--fields", "state,effort")
    assert filtered.returncode == EXIT_SUCCESS, filtered.stderr
    row = filtered.json_lines()[0]
    assert set(row) == {"type", "id", "state", "effort"}

    tsv = harness.invoke("status", worker_id, "--format", "tsv")
    assert tsv.returncode == EXIT_SUCCESS, tsv.stderr
    lines = tsv.stdout.splitlines()
    assert lines[0] == "id\tstate\teffort\tturns\tidle_for\tlast_tool\terror"
    assert lines[1].split("\t")[0] == worker_id


def test_result_json_has_turn_type(harness: Harness) -> None:
    """Verify JSON results emit typed turn records."""
    worker_id = harness.start("json result")
    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    result = harness.invoke("result", worker_id, "--json")
    assert result.returncode == EXIT_SUCCESS, result.stderr
    row = result.json_lines()[0]
    assert str_field(row, "type") == "turn"
    assert "ECHO: json result" in str_field(row, "text")
