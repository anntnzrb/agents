# Copyright (c) 2026
"""Provide shared fixtures and helpers for devinctl CLI tests."""

import json
import os
import shlex
import subprocess
import sys
import time
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, TypeIs, cast

import pytest

if TYPE_CHECKING:
    from collections.abc import Iterator, Mapping

type JsonObject = dict[str, object]

STDOUT_RECORDS: list[JsonObject] = []
HARNESS_HOMES: list[str] = []

ROOT = Path(__file__).resolve().parents[1]
LIB_PATH = ROOT / "lib"
if str(LIB_PATH) not in sys.path:
    sys.path.insert(0, str(LIB_PATH))
CLI_PATH = ROOT / "scripts" / "cli.py"
FAKE_DEVIN_PATH = Path(__file__).resolve().parent / "fakes" / "fake_devin.py"
EXIT_SUCCESS = 0
EXIT_USAGE = 2
EXIT_DEVIN_MISSING = 127
EXIT_WAIT_TIMEOUT = 124
EXPECTED_FANOUT_COUNT = 2
EXPECTED_SESSION_NEW_COUNT = 1
EXPECTED_WORKER_COUNT = 2
EXPECTED_INPUT_TOKENS = 22
EXPECTED_OUTPUT_TOKENS = 16
THROTTLE_TEST_CEILING = 4
POLL_INTERVAL = 0.05


def is_json_object(value: object) -> TypeIs[JsonObject]:
    """Return whether the value is a JSON object."""
    if not isinstance(value, dict):
        return False
    mapping = cast("dict[object, object]", value)
    return all(isinstance(key, str) for key in mapping)


def decode_json_object(text: str) -> JsonObject:
    """Decode one newline-delimited JSON object."""
    value = cast("object", json.loads(text))
    assert is_json_object(value), f"expected a JSON object: {text!r}"
    return value


def required_field(obj: JsonObject, key: str) -> object:
    """Return a required object field."""
    assert key in obj, f"missing key {key!r} in {obj!r}"
    return obj[key]


def str_field(obj: JsonObject, key: str) -> str:
    """Return a required string field."""
    value = required_field(obj, key)
    assert isinstance(value, str), f"expected {key} to be a string in {obj!r}"
    return value


def is_plain_int(value: object) -> TypeIs[int]:
    """Return whether the value is an integer but not a boolean."""
    return isinstance(value, int) and not isinstance(value, bool)


def int_field(obj: JsonObject, key: str) -> int:
    """Return a required integer field."""
    value = required_field(obj, key)
    assert is_plain_int(value), f"expected {key} to be an int in {obj!r}"
    return value


def object_field(obj: JsonObject, key: str) -> JsonObject:
    """Return a required object field."""
    value = required_field(obj, key)
    assert is_json_object(value), f"expected {key} to be an object in {obj!r}"
    return value


def list_field(obj: JsonObject, key: str) -> list[object]:
    """Return a required list field."""
    value = required_field(obj, key)
    assert isinstance(value, list), f"expected {key} to be a list in {obj!r}"
    return cast("list[object]", value)


@dataclass(frozen=True, slots=True)
class CliResult:
    """Represent one completed CLI invocation."""

    returncode: int
    stdout: str
    stderr: str

    def json_lines(self) -> list[JsonObject]:
        """Parse stdout as newline-delimited JSON objects."""
        return [
            decode_json_object(line)
            for line in self.stdout.splitlines()
            if line.strip()
        ]


class Harness:
    """Drive an isolated devinctl home through the CLI."""

    def __init__(self, tmp_path: Path) -> None:
        """Create an isolated harness environment."""
        self.tmp_path: Path = tmp_path
        self.home: Path = tmp_path / "devinctl-home"
        self.fake_state: Path = tmp_path / "fake-devin-state"
        self.env: dict[str, str] = dict(os.environ)
        for key in (
            "DEVINCTL_MAX_ACTIVE",
            "FAKE_DEVIN_MODEL",
            "FAKE_DEVIN_SUBAGENT_MODEL",
            "DEVINCTL_OWNER_PID",
            "DEVINCTL_OWNER_POLL",
            "DEVINCTL_RATE_LIMIT_EXTRA",
            "DEVINCTL_TRANSIENT_DELAYS",
            "DEVINCTL_THROTTLE_WINDOWS",
            "DEVINCTL_WORKER_ID",
            "DEVINCTL_DEPTH",
            "DEVIN_REFUSAL_FALLBACK",
            "DEVIN_MODEL",
            "DEVIN_PROCESS_MODEL",
        ):
            _ = self.env.pop(key, None)
        HARNESS_HOMES.append(str(self.home))
        self.env.update(
            {
                "DEVINCTL_HOME": str(self.home),
                "FAKE_DEVIN_STATE": str(self.fake_state),
                "DEVINCTL_DEVIN": shlex.join([sys.executable, str(FAKE_DEVIN_PATH)]),
            }
        )

    def invoke(
        self,
        *args: str,
        input_text: str | None = None,
        timeout: float = 10.0,
        env: Mapping[str, str] | None = None,
    ) -> CliResult:
        """Invoke the CLI and capture its output."""
        command = [sys.executable, str(CLI_PATH), *args]
        environment = dict(self.env)
        if env is not None:
            environment.update(env)
        completed = subprocess.run(
            command,
            input=input_text,
            capture_output=True,
            text=True,
            timeout=timeout,
            env=environment,
            check=False,
        )
        result = CliResult(
            returncode=completed.returncode,
            stdout=completed.stdout,
            stderr=completed.stderr,
        )
        for line in result.stdout.splitlines():
            try:
                row = decode_json_object(line)
            except AssertionError, json.JSONDecodeError:
                continue
            if "type" in row:
                STDOUT_RECORDS.append(row)
        return result

    def start(
        self,
        prompt: str,
        *extra_args: str,
        env: Mapping[str, str] | None = None,
    ) -> str:
        """Start a worker with fast test timeouts."""
        result = self.invoke(
            "run",
            "--timeout",
            "8",
            "--idle-timeout",
            "2",
            *extra_args,
            "--prompt",
            prompt,
            env=env,
        )
        assert result.returncode == EXIT_SUCCESS, result.stderr
        rows = result.json_lines()
        assert rows
        return str_field(rows[0], "id")

    def wait_all(self, *worker_ids: str) -> None:
        """Join every named worker and check the CLI returned each status."""
        waited = self.invoke("wait", *worker_ids, "--all", "--timeout", "5")
        assert waited.returncode == EXIT_SUCCESS, waited.stderr
        assert [str_field(row, "id") for row in waited.json_lines()[:-1]] == list(
            worker_ids
        )

    def status(self, worker_id: str) -> JsonObject:
        """Return one worker status record."""
        result = self.invoke("status", worker_id)
        assert result.returncode == EXIT_SUCCESS, result.stderr
        rows = result.json_lines()
        assert rows
        return rows[0]

    def status_file(self, worker_id: str) -> JsonObject | None:
        """Return the persisted status when present."""
        path = self.home / "runs" / worker_id / "status.json"
        try:
            return decode_json_object(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None

    def events(self, worker_id: str) -> list[JsonObject]:
        """Return persisted event records for a worker."""
        path = self.home / "runs" / worker_id / "events.jsonl"
        try:
            raw = path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return []
        return [decode_json_object(line) for line in raw.splitlines() if line.strip()]

    def worker_ids(self) -> list[str]:
        """Return known worker ids."""
        runs = self.home / "runs"
        if not runs.exists():
            return []
        return sorted(path.name for path in runs.iterdir() if path.is_dir())

    def close_all(self) -> None:
        """Close every worker owned by the harness."""
        worker_ids = self.worker_ids()
        runner_pids = [self.runner_pid(worker_id) for worker_id in worker_ids]
        if worker_ids:
            with suppress(subprocess.TimeoutExpired):
                _ = self.invoke("close", *worker_ids, timeout=5.0)
        for worker_id in worker_ids:
            with suppress(AssertionError):
                _ = wait_for_file_state(self, worker_id, {"closed"}, timeout=2.0)
        # The runner writes "closed" just before it exits; wait for the exit itself.
        for pid in runner_pids:
            if pid is not None:
                wait_for_pid_death(pid, timeout=5.0)

    def runner_pid(self, worker_id: str) -> int | None:
        """Return the runner pid recorded in a worker's status file."""
        status = self.status_file(worker_id)
        value = None if status is None else status.get("runner_pid")
        return value if isinstance(value, int) and not isinstance(value, bool) else None


def read_message_envelopes(harness: Harness) -> list[JsonObject]:
    """Read persisted message envelopes."""
    path = harness.home / "messages.jsonl"
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return []
    return [decode_json_object(line) for line in lines if line.strip()]


def wait_for_status_field(
    harness: Harness, worker_id: str, key: str, wanted: object, timeout: float
) -> JsonObject:
    """Wait until a status field reaches a value."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        status = harness.status_file(worker_id)
        if status is not None and status.get(key) == wanted:
            return status
        time.sleep(POLL_INTERVAL)
    message = f"{worker_id} field {key} did not become {wanted!r}"
    raise AssertionError(message)


def throttle_record(result: CliResult) -> JsonObject:
    """Return the final throttle record."""
    rows = result.json_lines()
    assert rows
    row = rows[-1]
    assert str_field(row, "type") == "throttle"
    return row


def wait_for_file_state(
    harness: Harness,
    worker_id: str,
    wanted: set[str],
    timeout: float,
) -> JsonObject:
    """Wait until a persisted worker enters a wanted state."""
    deadline = time.monotonic() + timeout
    last_state = "missing"
    while time.monotonic() < deadline:
        status = harness.status_file(worker_id)
        if status is not None:
            state = str_field(status, "state")
            last_state = state
            if state in wanted:
                return status
        time.sleep(POLL_INTERVAL)
    message = f"{worker_id} state {last_state}; wanted {sorted(wanted)}"
    raise AssertionError(message)


def pid_alive(pid: int) -> bool:
    """Return whether a process id is alive."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def wait_for_pid_death(pid: int, timeout: float) -> None:
    """Wait until a process exits."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not pid_alive(pid):
            return
        time.sleep(POLL_INTERVAL)
    message = f"process {pid} did not exit"
    raise AssertionError(message)


def wait_for_turn_count(
    harness: Harness, worker_id: str, count: int, timeout: float
) -> JsonObject:
    """Wait until a worker finishes a turn count."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        status = harness.status_file(worker_id)
        if status is not None and int_field(status, "turns") >= count:
            return status
        time.sleep(POLL_INTERVAL)
    message = f"{worker_id} did not finish turn {count}"
    raise AssertionError(message)


def event_methods(events: list[JsonObject]) -> list[str]:
    """Return ACP methods from event records."""
    methods: list[str] = []
    for event in events:
        message_value = event.get("msg")
        if not is_json_object(message_value):
            continue
        method = message_value.get("method")
        if isinstance(method, str):
            methods.append(method)
    return methods


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    """Keep process-leak and schema-accumulation checks at the suite end."""
    order = {
        "test_no_fake_or_runner_processes_leak": 1,
        "test_stdout_records_match_schema": 2,
    }
    items.sort(key=lambda item: order.get(item.name, 0))


@pytest.fixture
def harness(tmp_path: Path) -> Iterator[Harness]:
    """Create and clean up an isolated CLI harness."""
    control = Harness(tmp_path)
    try:
        yield control
    finally:
        control.close_all()
