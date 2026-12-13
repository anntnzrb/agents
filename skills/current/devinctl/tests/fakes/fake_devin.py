# Copyright (c) 2026
"""Impersonate a Devin ACP agent for integration tests."""

import argparse
import itertools
import json
import os
import queue
import re
import sys
import tempfile
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import TypeIs, cast

type JsonObject = dict[str, object]
type RequestId = str | int

HEADLESS_PREAMBLE = (
    "Headless worker: no human will answer questions. Make reasonable assumptions, "
    "finish the task, and end with a short report of what you changed and how you "
    "verified it.\n\n"
)
RATE_LIMIT_MESSAGE = "Reached free model rate limit. Your limit will reset in 0 minutes"
THOUGHT_LEVELS = {"low", "medium", "high", "xhigh", "max"}
VALID_VALUES = {
    "model": {"swe-2-1-medium", "swe-2-1-priority"},
    "speed": {"standard", "ultrafast"},
    "thought_level": THOUGHT_LEVELS,
}


def _is_json_object(value: object) -> TypeIs[JsonObject]:
    """Return whether the value is a JSON object."""
    if not isinstance(value, dict):
        return False
    mapping = cast("dict[object, object]", value)
    return all(isinstance(key, str) for key in mapping)


def _decode_object(line: str) -> JsonObject | None:
    """Decode a line as a JSON object when possible."""
    try:
        value = cast("object", json.loads(line))
    except json.JSONDecodeError:
        return None
    if not _is_json_object(value):
        return None
    return value


def _as_object(value: object) -> JsonObject | None:
    """Return the value as an object when possible."""
    if _is_json_object(value):
        return value
    return None


def _as_list(value: object) -> list[object] | None:
    """Return the value as a list when possible."""
    if isinstance(value, list):
        return cast("list[object]", value)
    return None


def _as_string(value: object) -> str | None:
    """Return the value as a string when possible."""
    if isinstance(value, str):
        return value
    return None


def _as_request_id(value: object) -> RequestId | None:
    """Return the value as a request id when possible."""
    if isinstance(value, str | int) and not isinstance(value, bool):
        return value
    return None


def _send(message: JsonObject) -> None:
    """Send one JSON-RPC message."""
    line = json.dumps(message, separators=(",", ":"))
    _ = sys.stdout.write(f"{line}\n")
    _ = sys.stdout.flush()


def _result(request_id: RequestId, result: object) -> None:
    """Send one JSON-RPC result."""
    _send({"jsonrpc": "2.0", "id": request_id, "result": result})


def _error(request_id: RequestId, code: int, message: str) -> None:
    """Send one JSON-RPC error."""
    _send(
        {
            "jsonrpc": "2.0",
            "id": request_id,
            "error": {"code": code, "message": message},
        }
    )


def _usage() -> JsonObject:
    """Return deterministic fake token usage."""
    return {
        "totalTokens": 19,
        "inputTokens": 11,
        "outputTokens": 8,
        "cachedReadTokens": 0,
    }


def _clean_prompt(text: str) -> str:
    """Remove the harness preamble from a prompt."""
    marker = HEADLESS_PREAMBLE.rstrip("\n")
    if not text.startswith(marker):
        return text
    rest = text.removeprefix(marker)
    if rest.startswith("\nAccess:"):
        _prefix, separator, remainder = rest.partition("\n\n")
        if separator:
            return remainder
    return rest.lstrip("\n")


def _initial_thought_level(model: str) -> str:
    """Return the initial thought level for a model."""
    if model.startswith("swe-2-1-"):
        suffix = model.removeprefix("swe-2-1-")
        if suffix in THOUGHT_LEVELS:
            return suffix
    return "medium"


@dataclass(slots=True)
class _SessionState:
    """Model persisted state for one fake session."""

    session_id: str
    model: str
    thought_level: str
    speed: str
    rate_limited: bool
    flaky_pending: int
    mode: str
    history: list[str]

    def to_json(self) -> JsonObject:
        """Serialize the session state."""
        return {
            "session_id": self.session_id,
            "model": self.model,
            "thought_level": self.thought_level,
            "speed": self.speed,
            "rate_limited": self.rate_limited,
            "flaky_pending": self.flaky_pending,
            "mode": self.mode,
            "history": list(self.history),
        }


@dataclass(slots=True)
class _PromptInTurn:
    """Record one prompt within an active turn."""

    request_id: RequestId
    text: str
    steered: bool


@dataclass(slots=True)
class _ActiveTurn:
    """Track the mutable state of an active fake turn."""

    session: _SessionState
    prompts: list[_PromptInTurn]
    finish_at: float | None
    awaiting_permission: bool
    permission_request_id: str | None
    permission_option: str | None
    hang: bool
    subagent: bool
    tool_call_id: str


class _SessionStore:
    """Persist fake sessions in a state directory."""

    def __init__(self, root: Path) -> None:
        """Create a session store rooted at a directory."""
        self.root: Path = root
        self.root.mkdir(parents=True, exist_ok=True)

    def create(self, launch_model: str, forced_model: str | None) -> _SessionState:
        """Create and persist a new fake session."""
        for number in itertools.count(1):
            session_id = f"fake-{number}"
            state = _SessionState(
                session_id=session_id,
                model=forced_model or "swe-2-1-medium",
                thought_level=_initial_thought_level(launch_model),
                speed="standard",
                rate_limited=False,
                flaky_pending=0,
                mode="bypass",
                history=[],
            )
            try:
                self._write_new(state)
            except FileExistsError:
                continue
            return state
        raise RuntimeError

    def load(self, session_id: str) -> _SessionState | None:
        """Load a persisted fake session."""
        if not re.fullmatch(r"fake-[0-9]+", session_id):
            return None
        path = self.root / f"{session_id}.json"
        try:
            raw = path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return None
        value = cast("object", json.loads(raw))
        if not _is_json_object(value):
            return None
        return self._decode_state(value)

    def save(self, state: _SessionState) -> None:
        """Atomically save a fake session."""
        payload = json.dumps(state.to_json(), separators=(",", ":"))
        fd, temp_name = tempfile.mkstemp(
            prefix=f".{state.session_id}-", suffix=".tmp", dir=self.root
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                _ = handle.write(payload)
            _ = Path(temp_name).replace(self.root / f"{state.session_id}.json")
        except Exception:
            Path(temp_name).unlink(missing_ok=True)
            raise

    def _write_new(self, state: _SessionState) -> None:
        """Write a session that does not yet exist."""
        path = self.root / f"{state.session_id}.json"
        with path.open("x", encoding="utf-8") as handle:
            _ = handle.write(json.dumps(state.to_json(), separators=(",", ":")))

    def _decode_state(self, value: JsonObject) -> _SessionState | None:
        """Decode persisted session state."""
        session_id = _as_string(value.get("session_id"))
        model = _as_string(value.get("model"))
        thought_level = _as_string(value.get("thought_level"))
        speed = _as_string(value.get("speed"))
        rate_limited = value.get("rate_limited")
        flaky_pending = value.get("flaky_pending")
        mode = _as_string(value.get("mode"))
        history_value = _as_list(value.get("history"))
        if (
            session_id is None
            or model is None
            or thought_level is None
            or speed is None
            or not isinstance(rate_limited, bool)
            or not isinstance(flaky_pending, int)
            or isinstance(flaky_pending, bool)
            or mode is None
            or history_value is None
        ):
            return None
        history = [item for item in history_value if isinstance(item, str)]
        return _SessionState(
            session_id=session_id,
            model=model,
            thought_level=thought_level,
            speed=speed,
            rate_limited=rate_limited,
            flaky_pending=flaky_pending,
            mode=mode,
            history=history,
        )


class _FakeAcpAgent:
    """Serve a deterministic subset of the Devin ACP protocol."""

    def __init__(self, launch_model: str, process_model: str, state_root: Path) -> None:
        """Create a fake ACP agent."""
        self.launch_model: str = launch_model
        self.process_model: str = process_model
        self.forced_model: str | None = os.environ.get("FAKE_DEVIN_MODEL")
        self.store: _SessionStore = _SessionStore(state_root)
        self.sessions: dict[str, _SessionState] = {}
        self.active_turn: _ActiveTurn | None = None
        self.turn_counter: int = 0
        self.permission_counter: int = 0

    def run(self) -> int:
        """Run the agent until input closes."""
        messages: queue.Queue[JsonObject | None] = queue.Queue()
        reader = threading.Thread(
            target=self._read_stdin, args=(messages,), daemon=True
        )
        reader.start()
        while True:
            self._finish_due_turn()
            try:
                message = messages.get(timeout=0.05)
            except queue.Empty:
                continue
            if message is None:
                return 0
            self._handle_message(message)

    def _read_stdin(self, messages: queue.Queue[JsonObject | None]) -> None:
        """Read JSON-RPC lines into the input queue."""
        for line in sys.stdin:
            message = _decode_object(line)
            if message is not None:
                messages.put(message)
        messages.put(None)

    def _handle_message(self, message: JsonObject) -> None:
        """Handle one decoded JSON-RPC message."""
        method = _as_string(message.get("method"))
        request_id = _as_request_id(message.get("id"))
        if method is not None and request_id is not None:
            self._handle_request(request_id, method, message.get("params"))
        elif method is not None:
            self._handle_notification(method, message.get("params"))
        elif request_id is not None:
            self._handle_client_response(request_id, message)

    def _handle_request(
        self, request_id: RequestId, method: str, params_value: object
    ) -> None:
        """Handle one JSON-RPC request."""
        params = _as_object(params_value) or {}
        match method:
            case "initialize":
                _result(
                    request_id,
                    {
                        "protocolVersion": 1,
                        "agentCapabilities": {"loadSession": True},
                    },
                )
            case "session/new":
                state = self.store.create(self.launch_model, self.forced_model)
                self.sessions[state.session_id] = state
                self._send_session_result(request_id, state)
            case "session/load":
                self._handle_load(request_id, params)
            case "session/set_mode":
                self._handle_set_mode(request_id, params)
            case "session/set_config_option":
                self._handle_set_config_option(request_id, params)
            case "session/prompt":
                self._handle_prompt(request_id, params)
            case _:
                _error(request_id, -32601, "unsupported")

    def _handle_notification(self, method: str, params_value: object) -> None:
        """Handle one JSON-RPC notification."""
        if method != "session/cancel":
            return
        params = _as_object(params_value) or {}
        session_id = _as_string(params.get("sessionId"))
        turn = self.active_turn
        if turn is None:
            return
        if session_id is not None and session_id != turn.session.session_id:
            return
        self._finish_turn(turn, "cancelled")

    def _handle_client_response(
        self, request_id: RequestId, message: JsonObject
    ) -> None:
        """Handle the client permission response."""
        turn = self.active_turn
        if turn is None or turn.permission_request_id != str(request_id):
            return
        result = _as_object(message.get("result"))
        outcome = _as_object(result.get("outcome")) if result is not None else None
        option = _as_string(outcome.get("optionId")) if outcome is not None else None
        turn.permission_option = option or "missing"
        turn.awaiting_permission = False
        turn.finish_at = time.monotonic() + 0.05

    def _handle_load(self, request_id: RequestId, params: JsonObject) -> None:
        """Handle a session load request."""
        session_id = _as_string(params.get("sessionId"))
        state = self.store.load(session_id) if session_id is not None else None
        if session_id is None or state is None:
            _error(request_id, -32004, "session not found")
            return
        self.sessions[session_id] = state
        self._send_update(
            session_id,
            {
                "sessionUpdate": "session_info_update",
                "title": "Replayed fake session",
            },
        )
        # Real Devin's session/load response has no sessionId (ACP LoadSessionResponse).
        _result(request_id, {"configOptions": self._config_options(state)})

    def _send_session_result(self, request_id: RequestId, state: _SessionState) -> None:
        """Send a session identifier response."""
        _result(
            request_id,
            {
                "sessionId": state.session_id,
                "configOptions": self._config_options(state),
            },
        )

    def _handle_set_mode(self, request_id: RequestId, params: JsonObject) -> None:
        """Handle a session mode update."""
        session_id = _as_string(params.get("sessionId"))
        mode = _as_string(params.get("modeId"))
        state = self.sessions.get(session_id) if session_id is not None else None
        if state is not None and mode in {"plan", "bypass", "ask"}:
            state.mode = mode
            self.store.save(state)
        _result(request_id, None)

    def _handle_set_config_option(
        self, request_id: RequestId, params: JsonObject
    ) -> None:
        """Handle a session configuration update."""
        session_id = _as_string(params.get("sessionId"))
        config_id = _as_string(params.get("configId"))
        value = _as_string(params.get("value"))
        state = self.sessions.get(session_id) if session_id is not None else None
        if state is None or config_id is None or value is None:
            _error(request_id, -32602, "invalid config option")
            return
        valid_values = VALID_VALUES.get(config_id)
        if valid_values is None or value not in valid_values:
            _error(request_id, -32602, "invalid config value")
            return
        self._apply_config(state, config_id, value)
        self.store.save(state)
        _result(request_id, {"configOptions": self._config_options(state)})

    def _apply_config(self, state: _SessionState, config_id: str, value: str) -> None:
        """Apply a validated configuration value."""
        if config_id == "model":
            if self.forced_model is None:
                state.model = value
            state.thought_level = "medium"
        elif config_id == "speed":
            state.speed = value
        elif config_id == "thought_level":
            state.thought_level = value

    def _handle_prompt(self, request_id: RequestId, params: JsonObject) -> None:
        """Handle a prompt request."""
        session_id = _as_string(params.get("sessionId"))
        text = self._prompt_text(params.get("prompt"))
        state = self.sessions.get(session_id) if session_id is not None else None
        if state is None or text is None:
            _error(request_id, -32602, "invalid prompt")
            return
        clean = _clean_prompt(text)
        upper = clean.upper()
        if "CRASH" in upper:
            raise SystemExit(3)
        if "WRITE" in upper and state.mode == "plan":
            _error(request_id, -32000, "write forbidden in plan mode")
            return
        if "RATELIMIT" in upper and not state.rate_limited:
            state.rate_limited = True
            state.flaky_pending = 0
            self.store.save(state)
            _error(request_id, -32000, RATE_LIMIT_MESSAGE)
            return
        if "FLAKY" in upper and state.flaky_pending == 0:
            state.flaky_pending = 2
        if state.flaky_pending > 0:
            state.flaky_pending -= 1
            self.store.save(state)
            _error(request_id, -32000, "Unavailable: connection reset")
            return
        turn = self.active_turn
        if turn is not None:
            turn.prompts.append(
                _PromptInTurn(request_id=request_id, text=clean, steered=True)
            )
            return
        self._start_turn(request_id, state, clean, upper)

    def _start_turn(
        self,
        request_id: RequestId,
        state: _SessionState,
        clean: str,
        upper: str,
    ) -> None:
        """Start a fake prompt turn."""
        self.turn_counter += 1
        turn = _ActiveTurn(
            session=state,
            prompts=[_PromptInTurn(request_id=request_id, text=clean, steered=False)],
            finish_at=self._finish_time(clean, upper),
            awaiting_permission="PERMISSION" in upper,
            permission_request_id=None,
            permission_option=None,
            hang="HANG" in upper,
            subagent="SUBAGENT" in upper,
            tool_call_id=f"tool-{self.turn_counter}",
        )
        self.active_turn = turn
        if turn.hang:
            return
        self._send_update(
            state.session_id,
            {
                "sessionUpdate": "tool_call",
                "toolCallId": turn.tool_call_id,
                "title": "fake tool",
                "kind": "execute",
            },
        )
        if turn.subagent:
            self._send_update(
                state.session_id,
                {
                    "sessionUpdate": "tool_call",
                    "toolCallId": f"subagent-{turn.tool_call_id}",
                    "title": "fake subagent",
                    "kind": "execute",
                    "_meta": {
                        "cognition.ai/subagent_started": {
                            "agentId": "sub-1",
                            "task": clean,
                            "title": "fake subagent",
                            "model": os.environ.get(
                                "FAKE_DEVIN_SUBAGENT_MODEL", "swe-2-1-medium"
                            ),
                        }
                    },
                },
            )
        if "PAIDSWITCH" in upper:
            state.model = "claude-opus-5-5"
            self.store.save(state)
            self._send_update(
                state.session_id,
                {
                    "sessionUpdate": "config_option_update",
                    "configOptions": self._config_options(state),
                },
            )
        if turn.awaiting_permission:
            self._send_permission_request(turn)

    def _finish_time(self, clean: str, upper: str) -> float | None:
        """Return when the fake turn should finish."""
        if "HANG" in upper or "PERMISSION" in upper:
            return None
        sleep_match = re.search(
            r"\bSLEEP\s+([0-9]+(?:\.[0-9]+)?)\b", clean, re.IGNORECASE
        )
        if sleep_match is not None:
            return time.monotonic() + float(sleep_match.group(1))
        if "PAIDSWITCH" in upper:
            return time.monotonic() + 0.8
        return time.monotonic() + 0.05

    def _send_permission_request(self, turn: _ActiveTurn) -> None:
        """Send a permission request for a fake tool call."""
        self.permission_counter += 1
        permission_id = f"permission-{self.permission_counter}"
        turn.permission_request_id = permission_id
        _send(
            {
                "jsonrpc": "2.0",
                "id": permission_id,
                "method": "session/request_permission",
                "params": {
                    "sessionId": turn.session.session_id,
                    "options": [
                        {
                            "optionId": "plan_bypass",
                            "name": "Plan bypass",
                            "kind": "allow_always",
                        },
                        {
                            "optionId": "allow_once",
                            "name": "Allow once",
                            "kind": "allow_once",
                        },
                        {
                            "optionId": "allow_always",
                            "name": "Allow always",
                            "kind": "allow_always",
                        },
                        {
                            "optionId": "reject_once",
                            "name": "Reject once",
                            "kind": "reject_once",
                        },
                    ],
                },
            }
        )

    def _finish_due_turn(self) -> None:
        """Finish the active turn when its delay expires."""
        turn = self.active_turn
        if turn is None or turn.finish_at is None or turn.awaiting_permission:
            return
        if time.monotonic() < turn.finish_at:
            return
        self._finish_turn(turn, "end_turn")

    def _finish_turn(self, turn: _ActiveTurn, stop_reason: str) -> None:
        """Finish the active turn."""
        if self.active_turn is not turn:
            return
        self.active_turn = None
        if stop_reason == "end_turn":
            self._emit_completion(turn)
        usage = _usage()
        for prompt in turn.prompts:
            _result(
                prompt.request_id,
                {"stopReason": stop_reason, "usage": dict(usage)},
            )
        turn.session.history.append(
            json.dumps(
                {
                    "prompts": [prompt.text for prompt in turn.prompts],
                    "stop_reason": stop_reason,
                },
                separators=(",", ":"),
            )
        )
        self.store.save(turn.session)

    def _emit_completion(self, turn: _ActiveTurn) -> None:
        """Emit the completion update and response."""
        session_id = turn.session.session_id
        self._send_update(
            session_id,
            {
                "sessionUpdate": "tool_call_update",
                "toolCallId": turn.tool_call_id,
                "status": "completed",
            },
        )
        self._send_update(
            session_id,
            {
                "sessionUpdate": "agent_thought_chunk",
                "content": {"type": "text", "text": "fake thought"},
            },
        )
        if turn.subagent:
            self._send_update(
                session_id,
                {
                    "sessionUpdate": "agent_message_chunk",
                    "content": {"type": "text", "text": "subagent private text"},
                    "_meta": {
                        "cognition.ai/subagent_context": {"parentAgentId": "sub-1"},
                        "cognition.ai/streamingMessageId": "subagent-message",
                    },
                },
            )
            self._send_update(
                session_id,
                {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": f"subagent-{turn.tool_call_id}",
                    "status": "completed",
                    "_meta": {
                        "cognition.ai/subagent_completed": {
                            "agentId": "sub-1",
                            "success": True,
                            "summary": "fake subagent completed",
                        }
                    },
                },
            )
        chunks = self._reply_chunks(turn)
        for chunk, message_id in chunks:
            update: JsonObject = {
                "sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": chunk},
            }
            if message_id is not None:
                update["_meta"] = {
                    "cognition.ai/streamingMessageId": message_id,
                    "cognition.ai/subagent_context": {"parentAgentId": "root"},
                }
            self._send_update(session_id, update)
        self._send_update(
            session_id,
            {"sessionUpdate": "usage_update", "usage": _usage()},
        )

    def _reply_chunks(self, turn: _ActiveTurn) -> list[tuple[str, str | None]]:
        """Return streaming reply chunks for a prompt."""
        first = turn.prompts[0]
        upper = "\n".join(prompt.text for prompt in turn.prompts).upper()
        echo_text = first.text if "ECHOALL" in upper else first.text[:40]
        chunks = [f"ECHO: {echo_text}", f"\nmodel={self.launch_model}"]
        steered = [prompt.text for prompt in turn.prompts if prompt.steered]
        chunks.extend(f"\nSTEER: {text[:40]}" for text in steered)
        chunks.append(f"\neffort={turn.session.thought_level}")
        chunks.append(f"\nmode={turn.session.mode}")
        if "ENVCHECK" in upper:
            refusal = "set" if os.environ.get("DEVIN_REFUSAL_FALLBACK") else "unset"
            chunks.append(f"\nprocess_model={self.process_model}")
            chunks.append(f"\nrefusal_fallback={refusal}")
        if turn.permission_option is not None:
            chunks.append(f"\nPERMISSION: {turn.permission_option}")
        if turn.subagent:
            return [("m1 narration", "m1"), ("".join(chunks), "m2")]
        return [(chunk, None) for chunk in chunks]

    def _prompt_text(self, prompt_value: object) -> str | None:
        """Return the visible text for a prompt."""
        parts_value = _as_list(prompt_value)
        if parts_value is None:
            return None
        parts: list[str] = []
        for part_value in parts_value:
            part = _as_object(part_value)
            if part is None or part.get("type") != "text":
                continue
            text = _as_string(part.get("text"))
            if text is not None:
                parts.append(text)
        if not parts:
            return None
        return "".join(parts)

    def _config_options(self, state: _SessionState) -> list[JsonObject]:
        """Return supported session configuration options."""
        return [
            {
                "id": "model",
                "currentValue": state.model,
                "options": [
                    {"value": "swe-2-1-medium", "name": "SWE 2.1"},
                    {"value": "swe-2-1-priority", "name": "SWE 2.1 Priority"},
                    {"value": "claude-opus-5-5-medium", "name": "Claude Opus 5.5"},
                ],
            },
            {
                "id": "thought_level",
                "currentValue": state.thought_level,
                "options": [
                    {"value": level, "name": level.title()}
                    for level in ["low", "medium", "high", "xhigh", "max"]
                ],
            },
            {
                "id": "speed",
                "currentValue": state.speed,
                "options": [
                    {"value": "standard", "name": "Standard"},
                    {"value": "ultrafast", "name": "Ultrafast"},
                ],
            },
        ]

    def _send_update(self, session_id: str, update: JsonObject) -> None:
        """Send a session update notification."""
        _send(
            {
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {"sessionId": session_id, "update": update},
            }
        )


def _parse_args(argv: list[str]) -> argparse.Namespace:
    """Parse the fake agent command line."""
    parser = argparse.ArgumentParser(
        description="Fake Devin agent that does not consume plan quota."
    )
    _ = parser.add_argument("command", choices=["acp"])
    _ = parser.add_argument("--model", required=True)
    _ = parser.add_argument("--process-model", default="daemon")
    return parser.parse_args(argv)


def main() -> int:
    """Run the fake Devin ACP agent."""
    argv = sys.argv[1:]
    if argv == ["--version"]:
        _ = sys.stdout.write("devin 3000.17.16\n")
        return 0
    if argv == ["auth", "status"]:
        _ = sys.stdout.write("authenticated\n")
        return 0
    args = _parse_args(argv)
    _ = sys.stderr.write("fake devin acp ready\n")
    _ = sys.stderr.flush()
    state_root = Path(os.environ.get("FAKE_DEVIN_STATE", ".fake-devin-state"))
    model = cast("str", args.model)
    process_model = cast("str", args.process_model)
    return _FakeAcpAgent(model, process_model, state_root).run()


if __name__ == "__main__":
    raise SystemExit(main())
