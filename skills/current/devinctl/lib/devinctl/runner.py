# Copyright (c) 2026
"""Devin ACP runner process, model gate, turn loop, and recovery handling."""

import os
import queue
import subprocess
import sys
import threading
import time
from contextlib import suppress
from typing import TYPE_CHECKING, Never, TextIO

import msgspec

from devinctl.acp import (
    AcpMessage,
    EventLogEntry,
    PromptResult,
    RpcError,
    SessionUpdate,
    config_options,
    decode_acp_message,
    is_subagent_update,
    permission_params,
    prompt_result,
    session_result,
    session_update_params,
    tool_title,
    validate_config_options,
)
from devinctl.constants import (
    CANCEL_TIMEOUT,
    CLOSE_TIMEOUT,
    DEFAULT_RATE_RESET_MINUTES,
    EFFORTS,
    HANDSHAKE_TIMEOUT,
    HEADLESS_PREFIX,
    IDLE_LINGER,
    INBOX_POLL,
    MAX_PARKS,
    NO_SUBAGENT_LINE,
    RATE_LIMIT_EXTRA_SECONDS,
    RATE_LIMIT_PATTERN,
    RATE_RESET_PATTERN,
    SLOT_POLL,
    STATUS_STREAM_INTERVAL,
    SUBAGENT_MODEL_PATTERN,
    TRANSIENT_PATTERN,
)
from devinctl.procs import (
    active_slot_count,
    cli_entrypoint,
    owner_alive,
    pid_alive,
    process_start,
    slot_pid,
)
from devinctl.records import (
    ActiveTurn,
    DevinInfo,
    JsonScalar,
    PendingPrompt,
    RpcOutcome,
    SubagentInfo,
    TurnData,
    WorkerMeta,
    WorkerStatus,
    encode_struct,
)
from devinctl.store import (
    devin_command,
    home,
    inbox_prompts,
    initial_status,
    owner_poll_interval,
    read_status,
    transient_delays,
    write_status,
)
from devinctl.throttle import (
    acquire_throttle_lock,
    decrease_throttle,
    increase_throttle,
    read_throttle,
    release_throttle_lock,
)

if TYPE_CHECKING:
    from pathlib import Path


def integer_rpc_id(message: AcpMessage) -> int | None:
    """Return an integer JSON-RPC id."""
    value = message.id
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return None


class RunnerExitError(Exception):
    """Exit the runner with a specific process status."""

    def __init__(self, code: int) -> None:
        """Store the process exit code."""
        super().__init__(code)
        self.code: int = code


class DevinWriteError(Exception):
    """Signal that writing to the Devin process failed."""


class EventLog:
    """Append typed ACP messages to events.jsonl."""

    def __init__(self, path: Path) -> None:
        """Open the event log for appending."""
        self._handle: TextIO = path.open("a", encoding="utf-8")

    def record(self, direction: str, message: AcpMessage) -> None:
        """Record one inbound or outbound ACP message."""
        event = EventLogEntry(ts=time.time(), direction=direction, message=message)
        _ = self._handle.write(encode_struct(event).decode("utf-8") + "\n")
        self._handle.flush()

    def close(self) -> None:
        """Close the event log."""
        self._handle.close()


class Runner:
    """Run one Devin ACP child and persist worker state."""

    def __init__(self, run_dir: Path, meta: WorkerMeta) -> None:
        """Initialize runner state from persisted worker metadata."""
        self.run_dir: Path = run_dir
        self.inbox: Path = run_dir / "inbox"
        self.meta: WorkerMeta = meta
        self.status: WorkerStatus = read_status(
            run_dir, meta.worker_id
        ) or initial_status(meta.worker_id)
        self.status.runner_pid = os.getpid()
        self.status.runner_start = process_start(os.getpid())
        self.status.state = "pending"
        self.events: EventLog = EventLog(run_dir / "events.jsonl")
        self.messages: queue.Queue[AcpMessage | None] = queue.Queue()
        self.process: subprocess.Popen[str] | None = None
        self.next_request_id: int = 1
        self.pending_methods: dict[int, str] = {}
        self.rpc_results: dict[int, AcpMessage] = {}
        self.active: ActiveTurn | None = None
        self.pending_prompt: PendingPrompt | None = None
        self.slot_path: Path | None = None
        self.next_slot_try: float = 0.0
        self.cancel_requested_at: float | None = None
        self.forced_error: str | None = None
        self.eof: bool = False
        self.closing: bool = False
        self.no_input_since: float = time.monotonic()
        self.parks_in_row: int = 0
        self.transients_in_row: int = 0
        self.resume_at: float | None = None
        self.last_status_write: float = 0.0
        self.model_gate_armed: bool = False
        self.next_owner_check: float = 0.0
        self.owner_poll: float = owner_poll_interval()

    def run(self) -> int:
        """Run the worker lifecycle."""
        try:
            self.write_status(force=True)
            self._start_devin()
            self._handshake()
            self._loop()
        except RunnerExitError as exc:
            return exc.code
        else:
            return 0
        finally:
            self._release_slot()
            self.events.close()

    def _child_environment(self) -> dict[str, str]:
        """Child environment."""
        environment = dict(os.environ)
        for key in ("DEVIN_MODEL", "DEVIN_REFUSAL_FALLBACK", "DEVIN_PROCESS_MODEL"):
            _ = environment.pop(key, None)
        environment["DEVINCTL_WORKER_ID"] = self.meta.worker_id
        environment["DEVINCTL_HOME"] = str(home())
        environment["DEVINCTL_CLI"] = str(cli_entrypoint())
        environment["DEVINCTL_DEPTH"] = str(self.status.depth)
        return environment

    def _start_devin(self) -> None:
        """Start devin."""
        command = devin_command()
        if command is None:
            raise RunnerExitError(127)
        command = [
            *command,
            "acp",
            "--model",
            self.meta.model,
            "--process-model",
            "in-process",
        ]
        try:
            with (self.run_dir / "runner.log").open("ab") as log:
                process = subprocess.Popen(
                    command,
                    cwd=self.meta.cwd,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=log,
                    text=True,
                    encoding="utf-8",
                    bufsize=1,
                    env=self._child_environment(),
                )
        except OSError as exc:
            self._fail_startup(f"cannot start devin: {exc}")
        self.process = process
        self.status.devin = DevinInfo(
            pid=process.pid,
            start=process_start(process.pid),
        )
        self.write_status(force=True)
        if process.stdout is None:
            self._fail_startup("cannot start devin: stdout pipe unavailable")
        stdout = process.stdout
        thread = threading.Thread(
            target=self.read_messages, args=(stdout,), daemon=True
        )
        thread.start()

    def read_messages(self, stdout: TextIO) -> None:
        """Read ACP messages from Devin stdout."""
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
            if message is None:
                _ = sys.stderr.write(
                    f"devinctl runner: skipped non-JSON line: {line.rstrip()}\n"
                )
                continue
            self.messages.put(message)

    def _handshake(self) -> None:
        """Handshake ."""
        initialize = self._rpc_call(
            "initialize",
            {
                "protocolVersion": 1,
                "clientCapabilities": {
                    "fs": {"readTextFile": False, "writeTextFile": False},
                    "terminal": False,
                },
            },
        )
        if initialize.error is not None:
            self._fail_startup(initialize.error)
        loaded_id = self.status.session_id
        if loaded_id is not None:
            session = self._rpc_call(
                "session/load",
                {
                    "sessionId": self.status.session_id,
                    "cwd": self.meta.cwd,
                    "mcpServers": [],
                },
            )
        else:
            session = self._rpc_call(
                "session/new", {"cwd": self.meta.cwd, "mcpServers": []}
            )
        if session.error is not None:
            self._fail_startup(session.error)
        result = session_result(session.result)
        # ACP's session/load response carries no sessionId; keep the one we loaded.
        session_id = loaded_id if result is None else result.session_id or loaded_id
        if session_id is None:
            self._fail_startup("session handshake missing sessionId")
        self.status.session_id = session_id
        self._enforce_model_gate()
        mode_id = "plan" if self.status.access == "read" else "bypass"
        mode = self._rpc_call(
            "session/set_mode", {"sessionId": session_id, "modeId": mode_id}
        )
        if mode.error is not None:
            self._fail_startup(mode.error)
        self.write_status(force=True)

    def _enforce_model_gate(self) -> None:
        """Enforce model gate."""
        session_id = self.status.session_id
        if session_id is None:
            self._fail_startup("model gate: session=missing")
        settings = (
            ("model", "swe-2-1-medium"),
            ("speed", "standard"),
            ("thought_level", self.status.effort),
        )
        last_result: object | None = None
        for config_id, value in settings:
            outcome = self._rpc_call(
                "session/set_config_option",
                {"sessionId": session_id, "configId": config_id, "value": value},
            )
            if outcome.error is not None:
                self._fail_model_gate(config_id, f"error:{outcome.error}")
            last_result = outcome.result
        options = config_options(last_result)
        if options is None:
            self._fail_model_gate("configOptions", "missing")
        verified, error = validate_config_options(options, self.status.effort)
        self.status.model_config = verified
        if error is not None:
            self._fail_startup(error)
        self.model_gate_armed = True
        self.write_status(force=True)

    def _fail_model_gate(self, config_id: str, value: object) -> Never:
        """Fail model gate."""
        self._fail_startup(f"model gate: {config_id}={value}")

    def _fail_startup(self, error: str) -> Never:
        """Fail startup."""
        self.status.state = "failed"
        self.status.error = error
        with suppress(OSError):
            self.write_status(force=True)
        self._shutdown_devin(CLOSE_TIMEOUT)
        raise RunnerExitError(1)

    def _loop(self) -> None:
        """Drain queued messages immediately before handling the initial inbox."""
        timeout = 0.0
        while True:
            self._drain_messages(timeout)
            timeout = INBOX_POLL
            self._process_inbox()
            self._resume_parked_turn()
            self._start_pending_prompt()
            self._check_turn_limits()
            self._check_cancel_timeout()
            self._check_devin_exit()
            self._check_owner()
            self._check_idle_linger()

    def _drain_messages(self, timeout: float) -> None:
        """Drain messages."""
        try:
            first = self.messages.get(timeout=timeout)
        except queue.Empty:
            return
        self._process_message_item(first)
        while True:
            try:
                item = self.messages.get_nowait()
            except queue.Empty:
                return
            self._process_message_item(item)

    def _process_message_item(self, item: AcpMessage | None) -> None:
        """Process message item."""
        if item is None:
            self.eof = True
            return
        self.events.record("in", item)
        self.status.last_event_at = time.time()
        self._handle_message(item)
        self.write_status()

    def _handle_message(self, message: AcpMessage) -> None:
        """Handle message."""
        has_method = message.method is not msgspec.UNSET
        has_id = message.id is not msgspec.UNSET
        if has_method and has_id:
            self._handle_agent_request(message)
        elif has_method:
            self._handle_notification(message)
        elif has_id:
            self._handle_response(message)

    def _send_message(self, message: AcpMessage) -> None:
        """Send message."""
        process = self.process
        if process is None or process.stdin is None:
            raise DevinWriteError
        data = encode_struct(message).decode("utf-8") + "\n"
        try:
            _ = process.stdin.write(data)
            process.stdin.flush()
        except (BrokenPipeError, OSError, ValueError) as exc:
            raise DevinWriteError from exc
        self.events.record("out", message)

    def _send_request(self, method: str, params: dict[str, object]) -> int:
        """Send request."""
        request_id = self.next_request_id
        self.next_request_id += 1
        self.pending_methods[request_id] = method
        self._send_message(
            AcpMessage(
                jsonrpc="2.0",
                id=request_id,
                method=method,
                params=params,
            )
        )
        return request_id

    def _send_notification(self, method: str, params: dict[str, object]) -> None:
        """Send notification."""
        self._send_message(AcpMessage(jsonrpc="2.0", method=method, params=params))

    def _rpc_call(self, method: str, params: dict[str, object]) -> RpcOutcome:
        """Perform RPC for call."""
        request_id = self._send_request(method, params)
        deadline = time.monotonic() + HANDSHAKE_TIMEOUT
        while True:
            if request_id in self.rpc_results:
                response = self.rpc_results.pop(request_id)
                return self._response_outcome(response)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return RpcOutcome(result=None, error=f"{method} timeout")
            try:
                item = self.messages.get(timeout=min(INBOX_POLL, remaining))
            except queue.Empty:
                continue
            self._process_message_item(item)
            if self.eof:
                return RpcOutcome(result=None, error="devin exited")

    def _response_outcome(self, response: AcpMessage) -> RpcOutcome:
        """Response outcome."""
        if response.error is not msgspec.UNSET and response.error is not None:
            return RpcOutcome(
                result=None, error=response.error.message or "JSON-RPC error"
            )
        result = None if response.result is msgspec.UNSET else response.result
        return RpcOutcome(result=result, error=None)

    def _handle_agent_request(self, message: AcpMessage) -> None:
        """Handle agent request."""
        request_id = None if message.id is msgspec.UNSET else message.id
        if message.method == "session/request_permission":
            outcome = self._permission_outcome(message)
            if outcome is not None:
                self._send_message(
                    AcpMessage(jsonrpc="2.0", id=request_id, result=outcome)
                )
                return
        self._send_message(
            AcpMessage(
                jsonrpc="2.0",
                id=request_id,
                error=RpcError(code=-32601, message="unsupported"),
            )
        )

    def _permission_outcome(self, message: AcpMessage) -> dict[str, object] | None:
        """Permission outcome."""
        if message.params is msgspec.UNSET:
            return None
        params = permission_params(message.params)
        if params is None:
            return None
        options = [
            option for option in params.options if option.option_id != "plan_bypass"
        ]
        if not options:
            return None
        selected = options[0]
        for wanted in ("allow_always", "allow_once"):
            matched = next(
                (option for option in options if option.kind == wanted), None
            )
            if matched is not None:
                selected = matched
                break
        if selected.option_id is None:
            return None
        return {"outcome": {"outcome": "selected", "optionId": selected.option_id}}

    def _handle_notification(self, message: AcpMessage) -> None:
        """Handle notification."""
        if message.method != "session/update" or message.params is msgspec.UNSET:
            return
        params = session_update_params(message.params)
        update = None if params is None else params.update
        if update is None:
            return
        kind = update.session_update
        if kind in {"tool_call", "tool_call_update"}:
            self._handle_subagent_update(update)
        if kind == "agent_message_chunk":
            self._record_message_chunk(update)
        elif kind == "tool_call":
            if not is_subagent_update(update):
                title = tool_title(update)
                if title is not None:
                    self.status.last_tool = title
        elif kind == "config_option_update":
            self._check_config_update(update)

    def _record_message_chunk(self, update: SessionUpdate) -> None:
        """Record message chunk."""
        active = self.active
        if active is None or is_subagent_update(update) or update.content is None:
            return
        text = update.content.text
        if text is None:
            return
        active.transcript_parts.append(text)
        meta = update.meta
        message_id = None if meta is None else meta.streaming_message_id
        if message_id:
            if message_id not in active.message_parts:
                active.message_parts[message_id] = []
                active.message_order.append(message_id)
            active.message_parts[message_id].append(text)

    def _check_config_update(self, update: SessionUpdate) -> None:
        """Check config update."""
        if not self.model_gate_armed or update.config_options is None:
            return
        verified, error = validate_config_options(
            update.config_options, self.status.effort
        )
        self.status.model_config = verified
        if error is None:
            return
        self._fail_runtime_gate(error)

    def _fail_runtime_gate(self, error: str) -> Never:
        """Fail runtime gate."""
        if self.active is not None:
            with suppress(DevinWriteError):
                self._send_cancel()
        self._finish_active_turn(error=error, stop_reason=None)
        self._release_slot()
        self.status.state = "failed"
        self.status.error = error
        self.write_status(force=True)
        self._shutdown_devin(CLOSE_TIMEOUT)
        raise RunnerExitError(1)

    def _subagent_model_allowed(self, model: str) -> bool:
        """Subagent model allowed."""
        lowered = model.lower()
        return (
            SUBAGENT_MODEL_PATTERN.fullmatch(model) is not None
            and "priority" not in lowered
            and "lightning" not in lowered
        )

    def _handle_subagent_update(self, update: SessionUpdate) -> None:
        """Handle subagent update."""
        meta = update.meta
        if meta is None:
            return
        started = meta.subagent_started
        if started is not None:
            agent_id = started.agent_id or ""
            title = started.title or ""
            model = started.model or ""
            if agent_id:
                self._upsert_subagent(agent_id, title, model, "started")
            if model and not self._subagent_model_allowed(model):
                self._fail_runtime_gate(f"model gate: subagent={model}")
        completed = meta.subagent_completed
        if completed is not None:
            agent_id = completed.agent_id or ""
            success = completed.success is True
            if agent_id:
                self._upsert_subagent(
                    agent_id, "", "", "completed" if success else "failed"
                )

    def _upsert_subagent(
        self, agent_id: str, title: str, model: str, state: str
    ) -> None:
        """Upsert subagent."""
        for item in self.status.subagents:
            if item.id != agent_id:
                continue
            if title:
                item.title = title
            if model:
                item.model = model
            item.state = state
            return
        self.status.subagents.append(
            SubagentInfo(id=agent_id, title=title, model=model, state=state)
        )

    def _handle_response(self, message: AcpMessage) -> None:
        """Handle response."""
        raw_id = integer_rpc_id(message)
        if raw_id is None:
            return
        method = self.pending_methods.pop(raw_id, None)
        if method == "session/prompt":
            self._handle_prompt_response(message)
        else:
            self.rpc_results[raw_id] = message

    def _apply_prompt_usage(self, usage: dict[str, JsonScalar]) -> None:
        """Apply token usage from one prompt response."""
        input_tokens = usage.get("inputTokens")
        output_tokens = usage.get("outputTokens")
        if isinstance(input_tokens, int) and not isinstance(input_tokens, bool):
            self.status.tokens.input_tokens = input_tokens
        if isinstance(output_tokens, int) and not isinstance(output_tokens, bool):
            self.status.tokens.output_tokens = output_tokens

    def _apply_prompt_result(
        self,
        active: ActiveTurn,
        result: PromptResult | None,
    ) -> None:
        """Apply a successful prompt result to the active turn."""
        if result is None:
            return
        if result.stop_reason:
            active.stop_reason = result.stop_reason
        if result.usage is not None:
            active.usage = result.usage
            self._apply_prompt_usage(result.usage)

    def _apply_prompt_message(self, active: ActiveTurn, message: AcpMessage) -> None:
        """Apply one completed prompt response."""
        if message.error is not msgspec.UNSET and message.error is not None:
            active.error = message.error.message or "prompt failed"
            return
        if message.result is msgspec.UNSET:
            return
        self._apply_prompt_result(active, prompt_result(message.result))

    def _handle_prompt_response(self, message: AcpMessage) -> None:
        """Handle prompt response."""
        active = self.active
        if active is None:
            return
        raw_id = integer_rpc_id(message)
        if raw_id is None or raw_id not in active.in_flight:
            return
        _ = active.in_flight.pop(raw_id)
        self._apply_prompt_message(active, message)
        if not active.in_flight:
            self._complete_turn()

    def _active_text(self, active: ActiveTurn) -> str:
        """Build active text."""
        if active.message_order:
            last_id = active.message_order[-1]
            return "".join(active.message_parts.get(last_id, []))
        return "".join(active.transcript_parts)

    def _complete_turn(self) -> None:
        """Complete turn."""
        active = self.active
        if active is None:
            return
        error = self.forced_error or active.error
        stop_reason = active.stop_reason
        is_rate_limit = (
            error is not None and RATE_LIMIT_PATTERN.search(error) is not None
        )
        is_transient = (
            error is not None
            and not is_rate_limit
            and TRANSIENT_PATTERN.search(error) is not None
        )
        if is_rate_limit:
            decrease_throttle()
        self._finish_active_turn(error=error, stop_reason=stop_reason)
        self._release_slot()
        self.cancel_requested_at = None
        self.forced_error = None
        if is_rate_limit:
            self._park_for_rate_limit(error or "rate limit")
            return
        if is_transient:
            self._park_for_transient(error or "transient error")
            return
        self.parks_in_row = 0
        self.transients_in_row = 0
        if error is not None:
            self.status.state = "failed"
            self.status.error = error
        else:
            increase_throttle()
            self.status.state = "idle"
            self.status.error = None
        self.status.park_until = None
        self.write_status(force=True)

    def _finish_active_turn(self, error: str | None, stop_reason: str | None) -> None:
        """Finish active turn."""
        active = self.active
        if active is None:
            return
        finished_at = time.time()
        transcript = "".join(active.transcript_parts)
        record = TurnData(
            turn=active.number,
            prompt=active.prompts[0] if len(active.prompts) == 1 else active.prompts,
            text=self._active_text(active),
            transcript=transcript,
            stop_reason=stop_reason,
            error=error,
            usage=active.usage,
            started_at=active.started_at,
            finished_at=finished_at,
        )
        with (
            suppress(OSError),
            (self.run_dir / "turns.jsonl").open("a", encoding="utf-8") as handle,
        ):
            _ = handle.write(encode_struct(record).decode("utf-8") + "\n")
        self.status.turns += 1
        self.status.stop_reason = stop_reason
        self.status.error = error
        self.active = None
        self.no_input_since = time.monotonic()

    def _park_for_rate_limit(self, error: str) -> None:
        """Park for rate limit."""
        self.parks_in_row += 1
        self.transients_in_row = 0
        if self.parks_in_row >= MAX_PARKS:
            self.status.state = "failed"
            self.status.error = "rate limited"
            self.status.park_until = None
            self.resume_at = None
            self.write_status(force=True)
            return
        minutes = DEFAULT_RATE_RESET_MINUTES
        if match := RATE_RESET_PATTERN.search(error):
            minutes = int(match.group(1))
        park_until = time.time() + minutes * 60 + RATE_LIMIT_EXTRA_SECONDS
        self.status.state = "parked"
        self.status.error = error
        self.status.park_until = park_until
        self.resume_at = park_until
        self.write_status(force=True)

    def _park_for_transient(self, error: str) -> None:
        """Park for transient."""
        self.transients_in_row += 1
        self.parks_in_row = 0
        delays = transient_delays()
        if self.transients_in_row > len(delays):
            self.status.state = "failed"
            self.status.error = error
            self.status.park_until = None
            self.resume_at = None
            self.write_status(force=True)
            return
        delay = delays[self.transients_in_row - 1]
        park_until = time.time() + delay
        self.status.state = "parked"
        self.status.error = error
        self.status.park_until = park_until
        self.resume_at = park_until
        self.write_status(force=True)

    def _process_inbox(self) -> None:
        """Process inbox."""
        try:
            files = sorted(path for path in self.inbox.iterdir() if path.is_file())
        except OSError:
            return
        for path in files:
            if path.name.endswith("-close.ctl"):
                self._handle_close_control(path)
            elif path.name.endswith("-cancel.ctl"):
                self._handle_cancel_control(path)
            elif path.name.endswith("-effort.ctl"):
                self._handle_effort_control(path)
            elif path.name.endswith("-prompt.md"):
                self._handle_prompt_file(path)
        if files:
            self.no_input_since = time.monotonic()

    def _has_active_turn(self) -> bool:
        """Has active turn."""
        return self.active is not None

    def _handle_close_control(self, path: Path) -> None:
        """Handle close control."""
        with suppress(OSError):
            path.unlink()
        self.closing = True
        if self.active is not None:
            with suppress(DevinWriteError):
                self._send_cancel()
            deadline = time.monotonic() + CANCEL_TIMEOUT
            while self._has_active_turn() and time.monotonic() < deadline:
                try:
                    item = self.messages.get(timeout=INBOX_POLL)
                except queue.Empty:
                    continue
                self._process_message_item(item)
        self._shutdown_devin(CLOSE_TIMEOUT)
        self.status.state = "closed"
        self.status.error = None
        self.write_status(force=True)
        raise RunnerExitError(0)

    def _handle_cancel_control(self, path: Path) -> None:
        """Handle cancel control."""
        with suppress(OSError):
            path.unlink()
        if self.active is None or self.cancel_requested_at is not None:
            return
        try:
            self._send_cancel()
        except DevinWriteError:
            self._fail_devin_write()
        self.cancel_requested_at = time.monotonic()

    def _handle_effort_control(self, path: Path) -> None:
        """Handle effort control."""
        if self.active is not None:
            return
        try:
            effort = path.read_text(encoding="utf-8").strip()
        except OSError, UnicodeError:
            effort = ""
        with suppress(OSError):
            path.unlink()
        if effort not in EFFORTS:
            return
        session_id = self.status.session_id
        if session_id is None:
            return
        outcome = self._rpc_call(
            "session/set_config_option",
            {"sessionId": session_id, "configId": "thought_level", "value": effort},
        )
        if outcome.error is not None:
            self._fail_runtime_gate(f"model gate: thought_level=error:{outcome.error}")
        options = config_options(outcome.result)
        if options is None:
            self._fail_runtime_gate("model gate: configOptions=missing")
        verified, error = validate_config_options(options, effort)
        self.status.model_config = verified
        if error is not None:
            self._fail_runtime_gate(error)
        self.status.effort = effort
        self.write_status(force=True)

    def _handle_prompt_file(self, path: Path) -> None:
        """Handle prompt file."""
        if self.active is not None:
            text = self._read_prompt_file(path)
            if text is None:
                return
            with suppress(OSError):
                path.unlink()
            self._steer_prompt(text)
            return
        if self.pending_prompt is not None or self.status.state == "parked":
            return
        text = self._read_prompt_file(path)
        if text is None:
            return
        self.pending_prompt = PendingPrompt(text=text, inbox_path=path)
        if self.status.state != "pending":
            self.status.state = "pending"
            self.write_status(force=True)

    def _read_prompt_file(self, path: Path) -> str | None:
        """Read prompt file."""
        try:
            return path.read_text(encoding="utf-8")
        except OSError, UnicodeError:
            with suppress(OSError):
                path.unlink()
            return None

    def _resume_parked_turn(self) -> None:
        """Resume parked turn."""
        if self.resume_at is None or time.time() < self.resume_at:
            return
        self.resume_at = None
        self.status.park_until = None
        self.pending_prompt = PendingPrompt(
            text="Continue the task from where you stopped.", inbox_path=None
        )
        self.status.state = "pending"
        self.write_status(force=True)

    def _start_pending_prompt(self) -> None:
        """Start pending prompt."""
        pending = self.pending_prompt
        if pending is None or self.active is not None:
            return
        now = time.monotonic()
        if self.slot_path is None:
            if now < self.next_slot_try:
                return
            self.next_slot_try = now + SLOT_POLL
            self.slot_path = self._try_acquire_slot()
            if self.slot_path is None:
                if self.status.state != "pending":
                    self.status.state = "pending"
                    self.write_status(force=True)
                return
        self._start_turn(pending.text)
        if pending.inbox_path is not None:
            with suppress(OSError):
                pending.inbox_path.unlink()
        self.pending_prompt = None

    def _try_acquire_slot(self) -> Path | None:
        """Try acquire slot."""
        lock = acquire_throttle_lock()
        if lock is None:
            return None
        try:
            throttle = read_throttle()
            if active_slot_count() >= throttle.limit:
                return None
            slots = home() / "slots"
            slots.mkdir(parents=True, exist_ok=True)
            for number in range(throttle.ceiling):
                path = slots / f"{number}.lock"
                while True:
                    try:
                        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                    except FileExistsError:
                        if not self._remove_stale_slot(path):
                            break
                        continue
                    except OSError:
                        break
                    with os.fdopen(fd, "w", encoding="utf-8") as handle:
                        _ = handle.write(f"{os.getpid()} {self.meta.worker_id}")
                    return path
            return None
        finally:
            release_throttle_lock(lock)

    def _remove_stale_slot(self, path: Path) -> bool:
        """Remove stale slot."""
        pid = slot_pid(path)
        if pid is not None and pid_alive(pid):
            return False
        try:
            path.unlink()
        except OSError:
            return False
        return True

    def _release_slot(self) -> None:
        """Release slot."""
        path = self.slot_path
        if path is None:
            return
        expected = f"{os.getpid()} {self.meta.worker_id}"
        try:
            owned = path.read_text(encoding="utf-8") == expected
        except OSError, UnicodeError:
            owned = False
        if owned:
            with suppress(OSError):
                path.unlink()
        self.slot_path = None

    def _turn_prefix(self) -> str:
        """Build turn prefix."""
        return (
            f"{HEADLESS_PREFIX}\n"
            f"Access: {self.status.access}. Talk policy: {self.status.talk}. "
            f"{NO_SUBAGENT_LINE}\n\n"
        )

    def _start_turn(self, prompt: str) -> None:
        """Start turn."""
        first_prompt = f"{self._turn_prefix()}{prompt}"
        number = self.status.turns + 1
        active = ActiveTurn(
            number=number,
            prompts=[prompt],
            in_flight={},
            transcript_parts=[],
            message_parts={},
            message_order=[],
            started_at=time.time(),
        )
        self.active = active
        try:
            request_id = self._send_prompt(first_prompt)
        except DevinWriteError:
            self.active = None
            self._fail_devin_write()
        active.in_flight[request_id] = prompt
        self.cancel_requested_at = None
        self.forced_error = None
        self.status.state = "running"
        self.status.error = None
        self.status.stop_reason = None
        self.status.park_until = None
        self.no_input_since = time.monotonic()
        self.write_status(force=True)

    def _steer_prompt(self, prompt: str) -> None:
        """Steer prompt."""
        active = self.active
        if active is None:
            return
        try:
            request_id = self._send_prompt(prompt)
        except DevinWriteError:
            self._fail_devin_write()
        active.in_flight[request_id] = prompt
        active.prompts.append(prompt)

    def _send_prompt(self, text: str) -> int:
        """Send prompt."""
        session_id = self.status.session_id
        if session_id is None:
            raise DevinWriteError
        return self._send_request(
            "session/prompt",
            {"sessionId": session_id, "prompt": [{"type": "text", "text": text}]},
        )

    def _send_cancel(self) -> None:
        """Send cancel."""
        session_id = self.status.session_id
        if session_id is None:
            raise DevinWriteError
        self._send_notification("session/cancel", {"sessionId": session_id})

    def _check_turn_limits(self) -> None:
        """Check turn limits."""
        active = self.active
        if active is None or self.cancel_requested_at is not None:
            return
        now = time.time()
        failure: str | None = None
        if now - active.started_at > self.meta.timeout:
            failure = "timeout"
        else:
            last_event = self.status.last_event_at
            silence_start = max(active.started_at, last_event or active.started_at)
            if now - silence_start > self.meta.idle_timeout:
                failure = "stalled"
        if failure is None:
            return
        self.forced_error = failure
        try:
            self._send_cancel()
        except DevinWriteError:
            self._fail_devin_write()
        self.cancel_requested_at = time.monotonic()

    def _check_cancel_timeout(self) -> None:
        """Check cancel timeout."""
        if self.cancel_requested_at is None or self.active is None:
            return
        if time.monotonic() - self.cancel_requested_at < CANCEL_TIMEOUT:
            return
        error = self.forced_error or "cancel timeout"
        self._finish_active_turn(error=error, stop_reason=None)
        self._release_slot()
        self.status.state = "failed"
        self.status.error = error
        self.write_status(force=True)
        self._kill_devin()
        raise RunnerExitError(1)

    def _check_devin_exit(self) -> None:
        """Check devin exit."""
        process = self.process
        if process is None or self.closing:
            return
        code = process.poll()
        if code is None and not self.eof:
            return
        if code is None:
            code = -1
        error = f"devin exited ({code})"
        if self.active is not None:
            self._finish_active_turn(error=error, stop_reason=None)
        self.status.state = "failed"
        self.status.error = error
        self.write_status(force=True)
        raise RunnerExitError(1)

    def _refresh_owner_binding(self) -> None:
        """Refresh owner binding."""
        status = read_status(self.run_dir, self.meta.worker_id)
        if status is not None and status.owner is not None:
            self.status.owner = status.owner

    def _check_owner(self) -> None:
        """Check owner."""
        now = time.monotonic()
        if now < self.next_owner_check:
            return
        self.next_owner_check = now + self.owner_poll
        self._refresh_owner_binding()
        if owner_alive(self.status.owner):
            return
        resume_prompts: list[str] = []
        if self.active is not None:
            resume_prompts.extend(self.active.prompts)
            with suppress(DevinWriteError):
                self._send_cancel()
            deadline = time.monotonic() + CANCEL_TIMEOUT
            while self._has_active_turn() and time.monotonic() < deadline:
                try:
                    item = self.messages.get(timeout=INBOX_POLL)
                except queue.Empty:
                    continue
                self._process_message_item(item)
        resume_prompts.extend(inbox_prompts(self.run_dir, remove=True))
        self.status.resume_prompts = resume_prompts
        self.status.state = "suspended"
        self.status.error = "owner exited"
        self._shutdown_devin(CLOSE_TIMEOUT)
        self.write_status(force=True)
        raise RunnerExitError(0)

    def _check_idle_linger(self) -> None:
        """Check idle linger."""
        if (
            self.active is not None
            or self.pending_prompt is not None
            or self.resume_at is not None
        ):
            return
        if any(self.inbox.iterdir()):
            return
        if time.monotonic() - self.no_input_since < IDLE_LINGER:
            return
        self.closing = True
        self._shutdown_devin(CLOSE_TIMEOUT)
        raise RunnerExitError(0)

    def _shutdown_devin(self, timeout: float) -> None:
        """Shut down devin."""
        self.closing = True
        process = self.process
        if process is None:
            return
        if process.stdin is not None:
            with suppress(OSError, ValueError):
                process.stdin.close()
        try:
            _ = process.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            self._kill_devin()

    def _kill_devin(self) -> None:
        """Kill devin."""
        process = self.process
        if process is None or process.poll() is not None:
            return
        with suppress(OSError):
            process.kill()
        with suppress(subprocess.TimeoutExpired):
            _ = process.wait(timeout=CLOSE_TIMEOUT)

    def _fail_devin_write(self) -> Never:
        """Fail devin write."""
        self.status.state = "failed"
        self.status.error = "devin write failed"
        with suppress(OSError):
            self.write_status(force=True)
        self._shutdown_devin(CLOSE_TIMEOUT)
        raise RunnerExitError(1)

    def write_status(self, *, force: bool = False) -> None:
        """Persist runner status when due."""
        now = time.monotonic()
        if not force and now - self.last_status_write < STATUS_STREAM_INTERVAL:
            return
        self.last_status_write = now
        self._refresh_owner_binding()
        write_status(self.run_dir, self.status)
