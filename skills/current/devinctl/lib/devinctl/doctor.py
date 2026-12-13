# Copyright (c) 2026
"""Live Devin probe client and model-gate diagnostics."""

import os
import queue
import subprocess
import tempfile
import threading
import time
from contextlib import suppress
from typing import TextIO

import msgspec

from devinctl.acp import (
    AcpMessage,
    SessionConfigOption,
    config_options,
    decode_acp_message,
    session_result,
    validate_config_options,
)
from devinctl.constants import (
    ALLOWED_MODEL_PATTERN,
    CLOSE_TIMEOUT,
    HANDSHAKE_TIMEOUT,
    INBOX_POLL,
)
from devinctl.records import ConfigOptionInfo, GateInfo, encode_struct


class DoctorClient:
    """Speak synchronous JSON-RPC to a short-lived Devin ACP probe."""

    def __init__(self, process: subprocess.Popen[str]) -> None:
        """Start reading probe stdout on a daemon thread."""
        self.process: subprocess.Popen[str] = process
        self.messages: queue.Queue[AcpMessage | None] = queue.Queue()
        self.next_id: int = 1
        stdout = process.stdout
        if stdout is not None:
            thread = threading.Thread(
                target=self._read_stdout, args=(stdout,), daemon=True
            )
            thread.start()

    def _read_stdout(self, stdout: TextIO) -> None:
        """Read typed ACP messages into the synchronous queue."""
        while True:
            try:
                line = stdout.readline()
            except OSError, ValueError:
                self.messages.put(None)
                return
            if line == "":
                self.messages.put(None)
                return
            message = decode_acp_message(line)
            if message is not None:
                self.messages.put(message)

    def call(self, method: str, params: dict[str, object]) -> AcpMessage | None:
        """Send one request and wait for its matching response."""
        process = self.process
        if process.stdin is None:
            return None
        request_id = self.next_id
        self.next_id += 1
        message = AcpMessage(
            jsonrpc="2.0",
            id=request_id,
            method=method,
            params=params,
        )
        try:
            _ = process.stdin.write(encode_struct(message).decode("utf-8") + "\n")
            process.stdin.flush()
        except BrokenPipeError, OSError, ValueError:
            return None
        deadline = time.monotonic() + HANDSHAKE_TIMEOUT
        while time.monotonic() < deadline:
            try:
                item = self.messages.get(timeout=INBOX_POLL)
            except queue.Empty:
                continue
            if item is None:
                return None
            if item.id is not msgspec.UNSET and item.id == request_id:
                return item
        return None

    def close(self) -> None:
        """Close the probe process, killing it when it does not exit."""
        process = self.process
        if process.stdin is not None:
            with suppress(OSError, ValueError):
                process.stdin.close()
        with suppress(subprocess.TimeoutExpired):
            _ = process.wait(timeout=CLOSE_TIMEOUT)
        if process.poll() is None:
            with suppress(OSError):
                process.kill()


def doctor_environment() -> dict[str, str]:
    """Return a probe environment without inherited model overrides."""
    environment = dict(os.environ)
    for key in ("DEVIN_MODEL", "DEVIN_REFUSAL_FALLBACK", "DEVIN_PROCESS_MODEL"):
        _ = environment.pop(key, None)
    return environment


def run_probe_command(command: list[str]) -> subprocess.CompletedProcess[str] | None:
    """Run a short Devin probe command."""
    try:
        return subprocess.run(
            command,
            check=False,
            capture_output=True,
            text=True,
            timeout=10,
            env=doctor_environment(),
        )
    except OSError, subprocess.TimeoutExpired:
        return None


def option_values(option: SessionConfigOption) -> list[str]:
    """List string values offered by one session configuration option."""
    return [choice.value for choice in option.options if choice.value is not None]


def doctor_config_summary(
    options: list[SessionConfigOption],
) -> dict[str, ConfigOptionInfo]:
    """Project typed ACP configuration options into doctor output."""
    return {
        option.id: ConfigOptionInfo(
            current=option.current_value,
            values=option_values(option),
        )
        for option in options
        if option.id is not None
    }


def swe_model_summary(
    options: dict[str, ConfigOptionInfo],
) -> dict[str, ConfigOptionInfo]:
    """Filter the exposed model catalog to the values the model gate allows."""
    summary = dict(options)
    model = summary.get("model")
    if model is not None:
        summary["model"] = ConfigOptionInfo(
            current=model.current,
            values=[
                value
                for value in model.values
                if ALLOWED_MODEL_PATTERN.fullmatch(value) is not None
            ],
        )
    return summary


def probe_acp(
    command: list[str], effort: str
) -> tuple[dict[str, ConfigOptionInfo], GateInfo]:
    """Probe the live ACP setup and evaluate the model gate."""
    with tempfile.TemporaryDirectory(prefix="devinctl-doctor-") as temporary:
        acp_command = [
            *command,
            "acp",
            "--model",
            f"swe-2-1-{effort}",
            "--process-model",
            "in-process",
        ]
        try:
            process = subprocess.Popen(
                acp_command,
                cwd=temporary,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                encoding="utf-8",
                env=doctor_environment(),
            )
        except OSError as exc:
            return {}, GateInfo(ok=False, error=f"cannot start devin: {exc}")
        client = DoctorClient(process)
        gate_error: str | None = None
        options: list[SessionConfigOption] = []
        try:
            initialize = client.call(
                "initialize",
                {
                    "protocolVersion": 1,
                    "clientCapabilities": {
                        "fs": {"readTextFile": False, "writeTextFile": False},
                        "terminal": False,
                    },
                },
            )
            if initialize is None or (
                initialize.error is not msgspec.UNSET and initialize.error is not None
            ):
                gate_error = "initialize failed"
            else:
                session = client.call(
                    "session/new", {"cwd": temporary, "mcpServers": []}
                )
                raw_result = (
                    None
                    if session is None or session.result is msgspec.UNSET
                    else session.result
                )
                result = session_result(raw_result)
                session_id = None if result is None else result.session_id
                if session_id is None:
                    gate_error = "session handshake missing sessionId"
                else:
                    initial_options = config_options(raw_result)
                    if initial_options is not None:
                        options = initial_options
                    last_result: object | None = None
                    for config_id, value in (
                        ("model", "swe-2-1-medium"),
                        ("speed", "standard"),
                        ("thought_level", effort),
                    ):
                        outcome = client.call(
                            "session/set_config_option",
                            {
                                "sessionId": session_id,
                                "configId": config_id,
                                "value": value,
                            },
                        )
                        if outcome is None or (
                            outcome.error is not msgspec.UNSET
                            and outcome.error is not None
                        ):
                            gate_error = f"model gate: {config_id}=error"
                            break
                        last_result = (
                            None if outcome.result is msgspec.UNSET else outcome.result
                        )
                    final_options = config_options(last_result)
                    if final_options is not None:
                        options = final_options
                    if gate_error is None:
                        _verified, validation_error = validate_config_options(
                            options, effort
                        )
                        gate_error = validation_error
        finally:
            client.close()
        return doctor_config_summary(options), GateInfo(
            ok=gate_error is None,
            error=gate_error,
        )
