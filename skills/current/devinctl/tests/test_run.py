# Copyright (c) 2026
"""Verify worker launch, effort mapping, model gates, and process isolation."""

from tests.conftest import (
    EXIT_DEVIN_MISSING,
    EXIT_SUCCESS,
    EXIT_USAGE,
    EXPECTED_FANOUT_COUNT,
    Harness,
    event_methods,
    is_json_object,
    list_field,
    str_field,
)


def test_run_wait_result_happy_path(harness: Harness) -> None:
    """Verify a prompt reaches idle and returns the fake reply."""
    worker_id = harness.start("say hello")
    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    waited_rows = waited.json_lines()
    assert waited_rows
    assert str_field(waited_rows[0], "state") == "idle"

    result = harness.invoke("result", worker_id)
    assert result.returncode == EXIT_SUCCESS, result.stderr
    assert "ECHO: say hello" in result.stdout
    assert "model=swe-2-1-xhigh" in result.stdout


def test_effort_model_mapping(harness: Harness) -> None:
    """Verify each effort maps to its quota-free model."""
    cases = [
        ("low", "swe-2-1-low"),
        ("medium", "swe-2-1-medium"),
        ("high", "swe-2-1-high"),
        ("xhigh", "swe-2-1-xhigh"),
        ("max", "swe-2-1-max"),
    ]
    for effort, model in cases:
        result = harness.invoke(
            "run",
            "--timeout",
            "8",
            "--idle-timeout",
            "2",
            "--effort",
            effort,
            "--prompt",
            "mapping check",
        )
        assert result.returncode == EXIT_SUCCESS, result.stderr
        rows = result.json_lines()
        assert rows
        assert str_field(rows[0], "model") == model
        worker_id = str_field(rows[0], "id")
        waited = harness.invoke("wait", worker_id, "--timeout", "5")
        assert waited.returncode == EXIT_SUCCESS, waited.stderr


def test_unknown_effort_is_usage_error(harness: Harness) -> None:
    """Verify an unknown effort exits with usage status."""
    result = harness.invoke("run", "--effort", "paid", "--prompt", "nope")
    assert result.returncode == EXIT_USAGE


def test_multiple_efforts_fan_out_and_wait_all(harness: Harness) -> None:
    """Verify repeated efforts fan out and wait --all joins them."""
    result = harness.invoke(
        "run",
        "--name",
        "fan",
        "--timeout",
        "8",
        "--idle-timeout",
        "2",
        "--effort",
        "low",
        "--effort",
        "max",
        "--prompt",
        "fan-out work",
    )
    assert result.returncode == EXIT_SUCCESS, result.stderr
    rows = result.json_lines()
    assert len(rows) == EXPECTED_FANOUT_COUNT
    ids = [str_field(row, "id") for row in rows]
    assert ids == ["fan-low", "fan-max"]
    assert {str_field(row, "effort") for row in rows} == {"low", "max"}
    assert {str_field(row, "model") for row in rows} == {
        "swe-2-1-low",
        "swe-2-1-max",
    }

    waited = harness.invoke("wait", *ids, "--all", "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    waited_rows = waited.json_lines()
    assert len(waited_rows) == EXPECTED_FANOUT_COUNT + 1
    assert {str_field(row, "state") for row in waited_rows[:-1]} == {"idle"}
    assert str_field(waited_rows[-1], "type") == "wait"


def test_missing_devin_binary_exits_127(harness: Harness) -> None:
    """Verify a missing Devin binary exits 127."""
    missing = harness.tmp_path / "missing-devin"
    result = harness.invoke(
        "run",
        "--prompt",
        "no binary",
        env={"DEVINCTL_DEVIN": str(missing)},
    )
    assert result.returncode == EXIT_DEVIN_MISSING


def test_initial_model_gate_failure_sends_no_prompt(harness: Harness) -> None:
    """Verify a paid initial model stops before the first prompt."""
    worker_id = harness.start(
        "never send this",
        env={"FAKE_DEVIN_MODEL": "claude-opus-5-5"},
    )
    waited = harness.invoke("wait", worker_id, "--timeout", "8")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    status = harness.status(worker_id)
    assert str_field(status, "state") == "failed"
    assert str_field(status, "error").startswith("model gate")
    assert "session/prompt" not in event_methods(harness.events(worker_id))


def test_mid_turn_paid_model_switch_fails_worker(harness: Harness) -> None:
    """Verify a mid-turn paid model switch trips the gate."""
    worker_id = harness.start("PAIDSWITCH during the turn")
    waited = harness.invoke("wait", worker_id, "--timeout", "8")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    status = harness.status(worker_id)
    assert str_field(status, "state") == "failed"
    error = str_field(status, "error")
    assert error.startswith("model gate")
    assert "claude-opus-5-5" in error


def test_subagent_text_filtering_and_status(harness: Harness) -> None:
    """Verify subagent output is filtered from result text."""
    worker_id = harness.start("SUBAGENT do the root work")
    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    result = harness.invoke("result", worker_id)
    assert result.returncode == EXIT_SUCCESS, result.stderr
    assert "ECHO: SUBAGENT" in result.stdout
    assert "m1 narration" not in result.stdout
    assert "subagent private text" not in result.stdout
    status = harness.status(worker_id)
    subagents_value = list_field(status, "subagents")
    assert subagents_value
    subagent = subagents_value[0]
    if not is_json_object(subagent):
        message = "subagent entry is not an object"
        raise AssertionError(message)
    assert str_field(subagent, "id") == "sub-1"
    assert str_field(subagent, "state") == "completed"


def test_paid_subagent_model_trips_gate(harness: Harness) -> None:
    """Verify a paid subagent model trips the gate."""
    worker_id = harness.start(
        "SUBAGENT paid worker",
        env={"FAKE_DEVIN_SUBAGENT_MODEL": "claude-opus-5-5"},
    )
    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    status = harness.status(worker_id)
    assert str_field(status, "state") == "failed"
    assert str_field(status, "error").startswith("model gate: subagent=")


def test_process_model_and_refusal_env_are_sanitized(harness: Harness) -> None:
    """Verify the ACP child uses an isolated process environment."""
    worker_id = harness.start(
        "ENVCHECK process lease", env={"DEVIN_REFUSAL_FALLBACK": "opus"}
    )
    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    result = harness.invoke("result", worker_id)
    assert "process_model=in-process" in result.stdout
    assert "refusal_fallback=unset" in result.stdout


def test_transient_error_retries_then_succeeds(harness: Harness) -> None:
    """Verify transient failures retry without a new prompt."""
    worker_id = harness.start(
        "FLAKY eventually succeeds",
        env={"DEVINCTL_TRANSIENT_DELAYS": "0.2,0.2,0.2"},
    )
    waited = harness.invoke("wait", worker_id, "--timeout", "8")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    status = harness.status(worker_id)
    assert str_field(status, "state") == "idle"
    result = harness.invoke("result", worker_id)
    assert "ECHO: Continue the task" in result.stdout
