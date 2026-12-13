# Copyright (c) 2026
"""ACP boundary models, event projections, and model-gate helpers."""

from collections.abc import Mapping
from typing import cast

import msgspec

from devinctl.constants import ALLOWED_MODEL_PATTERN
from devinctl.records import EventRecord, JsonScalar, ModelConfig, Unset


class RpcError(msgspec.Struct, kw_only=True):
    """JSON-RPC error object returned by the agent."""

    code: int | None = None
    message: str | None = None


class AcpMessage(msgspec.Struct, kw_only=True):
    """One JSON-RPC message exchanged with the Devin ACP agent."""

    jsonrpc: Unset[str] = msgspec.UNSET
    id: Unset[int | str | None] = msgspec.UNSET
    method: Unset[str] = msgspec.UNSET
    params: Unset[object] = msgspec.UNSET
    result: Unset[object] = msgspec.UNSET
    error: Unset[RpcError | None] = msgspec.UNSET


class EventLogEntry(msgspec.Struct, kw_only=True):
    """One typed JSON-lines entry in events.jsonl."""

    ts: float
    direction: str = msgspec.field(name="dir")
    message: AcpMessage = msgspec.field(name="msg")


class TextContent(msgspec.Struct, kw_only=True):
    """Text content chunk in a session update."""

    content_type: str | None = msgspec.field(name="type", default=None)
    text: str | None = None


class SubagentContext(msgspec.Struct, kw_only=True):
    """Subagent parentage metadata."""

    parent_agent_id: str | None = msgspec.field(name="parentAgentId", default=None)


class SubagentStarted(msgspec.Struct, kw_only=True):
    """Subagent start metadata."""

    agent_id: str | None = msgspec.field(name="agentId", default=None)
    title: str | None = None
    model: str | None = None
    task: str | None = None


class SubagentCompleted(msgspec.Struct, kw_only=True):
    """Subagent completion metadata."""

    agent_id: str | None = msgspec.field(name="agentId", default=None)
    success: bool | None = None
    summary: str | None = None


class UpdateMeta(msgspec.Struct, kw_only=True):
    """Devin-specific session update metadata."""

    streaming_message_id: str | None = msgspec.field(
        name="cognition.ai/streamingMessageId", default=None
    )
    inference_tool_name: str | None = msgspec.field(
        name="cognition.ai/inferenceToolName", default=None
    )
    subagent_context: SubagentContext | None = msgspec.field(
        name="cognition.ai/subagent_context", default=None
    )
    subagent_started: SubagentStarted | None = msgspec.field(
        name="cognition.ai/subagent_started", default=None
    )
    subagent_completed: SubagentCompleted | None = msgspec.field(
        name="cognition.ai/subagent_completed", default=None
    )


class ConfigOptionChoice(msgspec.Struct, kw_only=True):
    """One allowed value of a session configuration option."""

    value: str | None = None
    name: str | None = None


class SessionConfigOption(msgspec.Struct, kw_only=True):
    """Current value and allowed values of one session configuration option."""

    id: str | None = None
    current_value: str | None = msgspec.field(name="currentValue", default=None)
    options: list[ConfigOptionChoice] = msgspec.field(default_factory=list)


class SessionUpdate(msgspec.Struct, kw_only=True):
    """Session update payload decoded once at the ACP boundary."""

    session_update: str | None = msgspec.field(name="sessionUpdate", default=None)
    tool_call_id: str | None = msgspec.field(name="toolCallId", default=None)
    title: str | None = None
    kind: str | None = None
    status: str | None = None
    content: TextContent | None = None
    config_options: list[SessionConfigOption] | None = msgspec.field(
        name="configOptions", default=None
    )
    usage: dict[str, JsonScalar] | None = None
    meta: UpdateMeta | None = msgspec.field(name="_meta", default=None)


class SessionUpdateParams(msgspec.Struct, kw_only=True):
    """Parameters of a session/update notification."""

    session_id: str | None = msgspec.field(name="sessionId", default=None)
    update: SessionUpdate | None = None


class PermissionOption(msgspec.Struct, kw_only=True):
    """One permission outcome option offered by the agent."""

    option_id: str | None = msgspec.field(name="optionId", default=None)
    kind: str | None = None
    name: str | None = None


class PermissionParams(msgspec.Struct, kw_only=True):
    """Parameters of a session/request_permission request."""

    session_id: str | None = msgspec.field(name="sessionId", default=None)
    options: list[PermissionOption] = msgspec.field(default_factory=list)


class PromptPart(msgspec.Struct, kw_only=True):
    """One text part in a session prompt request."""

    content_type: str | None = msgspec.field(name="type", default=None)
    text: str | None = None


class PromptParams(msgspec.Struct, kw_only=True):
    """Parameters of a session/prompt request."""

    session_id: str | None = msgspec.field(name="sessionId", default=None)
    prompt: list[PromptPart] = msgspec.field(default_factory=list)


class SessionResult(msgspec.Struct, kw_only=True):
    """Session handshake or configuration result payload."""

    session_id: str | None = msgspec.field(name="sessionId", default=None)
    config_options: list[SessionConfigOption] | None = msgspec.field(
        name="configOptions", default=None
    )


class PromptResult(msgspec.Struct, kw_only=True):
    """Session prompt result payload."""

    stop_reason: str | None = msgspec.field(name="stopReason", default=None)
    usage: dict[str, JsonScalar] | None = None


def decode_acp_message(line: bytes | str) -> AcpMessage | None:
    """Decode one ACP JSON-RPC line at the process boundary."""
    try:
        return msgspec.json.decode(line, type=AcpMessage)
    except msgspec.DecodeError:
        return None


def decode_event_log_entry(line: bytes | str) -> EventLogEntry | None:
    """Decode one typed event-log JSON line."""
    try:
        return msgspec.json.decode(line, type=EventLogEntry)
    except msgspec.DecodeError:
        return None


def session_update_params(value: object) -> SessionUpdateParams | None:
    """Convert decoded session/update params into their typed shape."""
    try:
        return msgspec.convert(value, type=SessionUpdateParams)
    except msgspec.DecodeError:
        return None


def permission_params(value: object) -> PermissionParams | None:
    """Convert decoded permission params into their typed shape."""
    try:
        return msgspec.convert(value, type=PermissionParams)
    except msgspec.DecodeError:
        return None


def prompt_params(value: object) -> PromptParams | None:
    """Convert decoded session/prompt params into their typed shape."""
    try:
        return msgspec.convert(value, type=PromptParams)
    except msgspec.DecodeError:
        return None


def session_result(value: object) -> SessionResult | None:
    """Convert a decoded session result into its typed shape."""
    try:
        return msgspec.convert(value, type=SessionResult)
    except msgspec.DecodeError:
        return None


def prompt_result(value: object) -> PromptResult | None:
    """Convert a decoded prompt result into its typed shape."""
    try:
        return msgspec.convert(value, type=PromptResult)
    except msgspec.DecodeError:
        return None


def meta_value(update: SessionUpdate) -> UpdateMeta | None:
    """Return Devin-specific metadata from a session update."""
    return update.meta


def subagent_parent(update: SessionUpdate) -> str | None:
    """Return the parent agent id recorded in subagent context metadata."""
    meta = meta_value(update)
    if meta is None or meta.subagent_context is None:
        return None
    return meta.subagent_context.parent_agent_id


def is_subagent_update(update: SessionUpdate) -> bool:
    """Return whether an update belongs to a nested subagent transcript."""
    parent = subagent_parent(update)
    return parent is not None and parent != "root"


def tool_title(update: SessionUpdate) -> str | None:
    """Return the display title for a tool call update."""
    title = update.title
    if title is not None and title != "Tool":
        return title
    meta = meta_value(update)
    inferred = None if meta is None else meta.inference_tool_name
    return inferred or title


def update_projection(message: AcpMessage) -> tuple[str | None, str | None]:
    """Project a session update into a compact event kind and text."""
    params = session_update_params(
        None if message.params is msgspec.UNSET else message.params
    )
    update = None if params is None else params.update
    if update is None:
        return None, None
    kind = update.session_update
    if kind == "agent_message_chunk":
        return kind, None if update.content is None else update.content.text
    if kind == "tool_call":
        return kind, tool_title(update)
    return kind, None


def response_projection(message: AcpMessage) -> tuple[str | None, str | None]:
    """Project a JSON-RPC response into a compact event kind and text."""
    if message.result is not msgspec.UNSET:
        result = prompt_result(message.result)
        if result is not None and result.stop_reason is not None:
            return "session/prompt", result.stop_reason
    if message.error is not msgspec.UNSET and message.error is not None:
        return "error", message.error.message
    return "response", None


def projection(line: str) -> EventRecord | None:
    """Project one typed raw event-log line into a compact stdout event."""
    entry = decode_event_log_entry(line)
    if entry is None:
        return None
    message = entry.message
    if message.method is not msgspec.UNSET and message.method == "session/update":
        kind, text = update_projection(message)
    elif message.method is msgspec.UNSET:
        kind, text = response_projection(message)
    else:
        kind, text = message.method, None
    if kind in {"agent_thought_chunk", "usage_update"}:
        return None
    return EventRecord(ts=entry.ts, kind=kind, text=text)


def usage_int(usage: object, key: str) -> int:
    """Read one integer token counter from a usage mapping."""
    if not isinstance(usage, Mapping):
        return 0
    value = cast("Mapping[str, object]", usage).get(key)
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return 0


def text_config_value(options: list[SessionConfigOption], config_id: str) -> str | None:
    """Read one current session configuration value."""
    for option in options:
        if option.id == config_id and option.current_value is not None:
            return option.current_value
    return None


def config_options(value: object) -> list[SessionConfigOption] | None:
    """Convert a session result's configOptions array once at the boundary."""
    result = session_result(value)
    return None if result is None else result.config_options


def validate_config_options(
    options: list[SessionConfigOption], effort: str
) -> tuple[ModelConfig, str | None]:
    """Verify the session model, speed, and thought level against the gate."""
    values = ModelConfig(
        model=text_config_value(options, "model"),
        thought_level=text_config_value(options, "thought_level"),
        speed=text_config_value(options, "speed"),
    )
    model = values.model
    if model is None or ALLOWED_MODEL_PATTERN.fullmatch(model) is None:
        return values, f"model gate: model={model or 'missing'}"
    if values.speed != "standard":
        return values, f"model gate: speed={values.speed or 'missing'}"
    if values.thought_level != effort:
        return (
            values,
            f"model gate: thought_level={values.thought_level or 'missing'}",
        )
    return values, None
