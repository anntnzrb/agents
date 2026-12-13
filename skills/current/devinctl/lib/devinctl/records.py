# Copyright (c) 2026
"""Typed boundary and state models for devinctl."""

from dataclasses import dataclass
from typing import TYPE_CHECKING, cast

if TYPE_CHECKING:
    from pathlib import Path


import msgspec

type Unset[T] = T | msgspec.UnsetType
type JsonScalar = str | int | float | bool | None
type JsonObject = dict[str, object]


class ModelConfig(msgspec.Struct, kw_only=True):
    """Verified Devin session model configuration."""

    model: str | None = None
    thought_level: str | None = None
    speed: str | None = None


class OwnerInfo(msgspec.Struct, kw_only=True):
    """Process identity of the harness that owns a worker."""

    pid: int
    start: str
    name: str


class DevinInfo(msgspec.Struct, kw_only=True):
    """Process identity of the Devin ACP child."""

    pid: int
    start: str


class SubagentInfo(msgspec.Struct, kw_only=True):
    """Observed Devin subagent lifecycle state."""

    id: str
    title: str
    model: str
    state: str


class TokenCounts(msgspec.Struct, kw_only=True):
    """Input and output token totals for a worker."""

    input_tokens: int = msgspec.field(name="input", default=0)
    output_tokens: int = msgspec.field(name="output", default=0)


class WorkerStatus(msgspec.Struct, kw_only=True):
    """Mutable worker state mirrored to status.json."""

    worker_id: str = msgspec.field(name="id")
    state: str = "pending"
    session_id: str | None = None
    runner_pid: int | None = None
    runner_start: str | None = None
    turns: int = 0
    last_event_at: float | None = None
    last_tool: str | None = None
    tokens: TokenCounts = msgspec.field(default_factory=TokenCounts)
    stop_reason: str | None = None
    error: str | None = None
    park_until: float | None = None
    model_config: ModelConfig = msgspec.field(default_factory=ModelConfig)
    updated_at: float = 0.0
    owner: OwnerInfo | None = None
    devin: DevinInfo | None = None
    resume_prompts: list[str] = msgspec.field(default_factory=list)
    subagents: list[SubagentInfo] = msgspec.field(default_factory=list)
    effort: str = "xhigh"
    access: str = "write"
    talk: str = "parent"
    group: str | None = None
    allow_spawn: bool = False
    depth: int = 0


class WorkerMeta(msgspec.Struct, kw_only=True):
    """Immutable launch facts for one worker."""

    worker_id: str = msgspec.field(name="id")
    effort: str
    model: str
    cwd: str
    created_at: float
    timeout: float
    idle_timeout: float


class ThrottleState(msgspec.Struct, frozen=True, kw_only=True):
    """Persistent adaptive concurrency state."""

    limit: int
    ceiling: int
    last_decrease_at: float
    last_increase_at: float


class ThrottleInfo(msgspec.Struct, kw_only=True):
    """Adaptive concurrency state."""

    limit: int
    ceiling: int
    active: int


class InboxItem(msgspec.Struct, kw_only=True):
    """Pending inbox item shown by inspect."""

    kind: str
    name: str
    preview: str


class ToolInfo(msgspec.Struct, kw_only=True):
    """Observed tool in the active turn."""

    title: str
    status: str


class ActiveTurnInfo(msgspec.Struct, kw_only=True):
    """Inspection view of the currently running turn."""

    started_at: float | None
    prompts: list[str]
    text_so_far: str
    tools: list[ToolInfo]


class EffortStats(msgspec.Struct, kw_only=True):
    """Usage aggregate for one effort level."""

    workers: int
    turns: int
    input_tokens: int
    output_tokens: int


class ConfigOptionInfo(msgspec.Struct, kw_only=True):
    """Current and allowed values of one Devin config option."""

    current: str | None
    values: list[str]


class GateInfo(msgspec.Struct, kw_only=True):
    """Model gate outcome reported by doctor."""

    ok: bool
    error: str | None


class TurnData(msgspec.Struct, kw_only=True):
    """Finished turn record stored in turns.jsonl."""

    turn: int
    prompt: str | list[str]
    text: str
    transcript: Unset[str] = msgspec.UNSET
    stop_reason: str | None
    error: str | None
    usage: dict[str, JsonScalar] | None
    started_at: float
    finished_at: float


class EventRecord(msgspec.Struct, tag="event", kw_only=True):
    """Stdout event record emitted by tail and watch."""

    ts: Unset[float] = msgspec.UNSET
    id: Unset[str] = msgspec.UNSET
    event: Unset[str] = msgspec.UNSET
    from_worker: Unset[str] = msgspec.field(name="from", default=msgspec.UNSET)
    to: Unset[str] = msgspec.UNSET
    title: Unset[str] = msgspec.UNSET
    stop_reason: Unset[str | None] = msgspec.UNSET
    error: Unset[str | None] = msgspec.UNSET
    tokens: Unset[dict[str, JsonScalar] | None] = msgspec.UNSET
    idle_for: Unset[float | None] = msgspec.UNSET
    preview: Unset[str] = msgspec.UNSET
    kind: Unset[str | None] = msgspec.UNSET
    text: Unset[str | None] = msgspec.UNSET


class WorkerRecord(msgspec.Struct, tag="worker", kw_only=True):
    """Stdout record for one launched worker."""

    id: str
    effort: str
    model: str
    directory: str = msgspec.field(name="dir")


class ThrottleRecord(ThrottleInfo, tag="throttle", kw_only=True):
    """Stdout record describing adaptive concurrency."""


class StatusRecord(msgspec.Struct, tag="status", kw_only=True):
    """Stdout record describing one worker."""

    id: str
    state: Unset[str] = msgspec.UNSET
    session_id: Unset[str | None] = msgspec.UNSET
    runner_pid: Unset[int | None] = msgspec.UNSET
    runner_start: Unset[str | None] = msgspec.UNSET
    turns: Unset[int] = msgspec.UNSET
    last_event_at: Unset[float | None] = msgspec.UNSET
    last_tool: Unset[str | None] = msgspec.UNSET
    tokens: Unset[TokenCounts] = msgspec.UNSET
    stop_reason: Unset[str | None] = msgspec.UNSET
    error: Unset[str | None] = msgspec.UNSET
    park_until: Unset[float | None] = msgspec.UNSET
    model_config: Unset[ModelConfig] = msgspec.UNSET
    effort: Unset[str] = msgspec.UNSET
    cwd: Unset[str] = msgspec.UNSET
    age: Unset[float] = msgspec.UNSET
    idle_for: Unset[float | None] = msgspec.UNSET
    updated_at: Unset[float] = msgspec.UNSET
    owner: Unset[OwnerInfo | None] = msgspec.UNSET
    devin: Unset[DevinInfo | None] = msgspec.UNSET
    pending_prompts: Unset[int] = msgspec.UNSET
    subagents: Unset[list[SubagentInfo]] = msgspec.UNSET
    access: Unset[str] = msgspec.UNSET
    talk: Unset[str] = msgspec.UNSET
    group: Unset[str | None] = msgspec.UNSET
    allow_spawn: Unset[bool] = msgspec.UNSET
    depth: Unset[int] = msgspec.UNSET


class InspectRecord(StatusRecord, tag="inspect", kw_only=True):
    """Stdout record for deep worker inspection."""

    meta: Unset[WorkerMeta] = msgspec.UNSET
    queued: Unset[list[InboxItem]] = msgspec.UNSET
    turn: Unset[ActiveTurnInfo | None] = msgspec.UNSET
    last_turn: Unset[TurnData | None] = msgspec.UNSET
    recent: Unset[list[EventRecord]] = msgspec.UNSET


class DeliveryRecord(msgspec.Struct, tag="delivery", kw_only=True):
    """Acknowledgement for a control or message command."""

    id: str
    outcome: Unset[str] = msgspec.UNSET
    requested: Unset[str] = msgspec.UNSET
    effort: Unset[str] = msgspec.UNSET


class RemovedRecord(msgspec.Struct, tag="removed", kw_only=True):
    """Acknowledgement for one removed worker state directory."""

    id: str


class WaitRecord(msgspec.Struct, tag="wait", kw_only=True):
    """Final stdout record for wait."""

    condition_met: bool
    timed_out: bool
    ids: list[str]


class TurnRecord(TurnData, tag="turn", kw_only=True):
    """Stdout record for result --json."""


class MessageEnvelope(msgspec.Struct, kw_only=True):
    """Persisted leg of one worker message."""

    id: str
    sender: str = msgspec.field(name="from")
    to: str
    body: str
    ts: float
    reply_to: str | None
    broadcast: bool
    outcome: str


class MessageRecord(MessageEnvelope, tag="message", kw_only=True):
    """Stdout record for one message envelope leg."""


class StatsRecord(msgspec.Struct, tag="stats", kw_only=True):
    """Stdout record for aggregate usage."""

    workers: int
    turns: int
    input_tokens: int
    output_tokens: int
    cached_tokens: int
    subagents: int
    by_effort: dict[str, EffortStats]
    by_state: dict[str, int]
    throttle: ThrottleInfo


class DoctorRecord(msgspec.Struct, tag="doctor", kw_only=True):
    """Stdout record describing the live Devin setup."""

    devin_version: str
    devin_path: str | None
    auth_ok: bool
    config_options: dict[str, ConfigOptionInfo]
    gate: GateInfo
    efforts: list[str]
    home: str
    max_active: int


class ErrorRecord(msgspec.Struct, tag="error", kw_only=True):
    """Machine-readable terminal error record."""

    code: str
    message: str
    id: Unset[str] = msgspec.UNSET


class SchemaRecord(msgspec.Struct, tag="schema", kw_only=True):
    """Stdout record containing JSON Schemas for output records."""

    version: int
    records: dict[str, msgspec.Raw]


@dataclass(slots=True, frozen=True)
class WorkerPolicy:
    """Access, messaging, and spawn policy for one worker."""

    access: str
    talk: str
    group: str | None
    allow_spawn: bool
    depth: int


@dataclass(slots=True, frozen=True)
class MessageOptions:
    """Optional routing metadata for one message envelope."""

    reply_to: str | None
    broadcast: bool
    outcome: str
    message_id: str | None = None


@dataclass(slots=True)
class ActiveTurn:
    """One in-flight turn and all prompts steered into it."""

    number: int
    prompts: list[str]
    in_flight: dict[int, str]
    transcript_parts: list[str]
    message_parts: dict[str, list[str]]
    message_order: list[str]
    started_at: float
    usage: dict[str, JsonScalar] | None = None
    stop_reason: str | None = None
    error: str | None = None


@dataclass(frozen=True, slots=True)
class PendingPrompt:
    """A prompt waiting for a concurrency slot."""

    text: str
    inbox_path: Path | None


@dataclass(frozen=True, slots=True)
class RpcOutcome:
    """Result or error from a synchronous JSON-RPC request."""

    result: object | None
    error: str | None


def encode_struct(record: msgspec.Struct) -> bytes:
    """Encode one typed record as compact JSON."""
    return msgspec.json.encode(record)


def decode_json_object(data: bytes | str) -> JsonObject:
    """Decode one JSON object at an output boundary."""
    return msgspec.json.decode(data, type=dict[str, object])


def record_object(record: msgspec.Struct) -> JsonObject:
    """Convert one typed record to a plain JSON object for filtering."""
    return decode_json_object(encode_struct(record))


def decode_worker_status(data: bytes | str, worker_id: str) -> WorkerStatus:
    """Decode status.json, falling back to the same default as a missing file."""
    try:
        return msgspec.json.decode(data, type=WorkerStatus)
    except msgspec.DecodeError:
        return WorkerStatus(worker_id=worker_id)


def decode_worker_meta(data: bytes | str) -> WorkerMeta | None:
    """Decode meta.json or return None for an unreadable shape."""
    try:
        return msgspec.json.decode(data, type=WorkerMeta)
    except msgspec.DecodeError:
        return None


def decode_turn(data: bytes | str) -> TurnData | None:
    """Decode one finished-turn JSON line."""
    try:
        return msgspec.json.decode(data, type=TurnData)
    except msgspec.DecodeError:
        return None


def decode_message_envelope(data: bytes | str) -> MessageEnvelope | None:
    """Decode one persisted message envelope line."""
    try:
        return msgspec.json.decode(data, type=MessageEnvelope)
    except msgspec.DecodeError:
        return None


def decode_throttle_state(data: bytes | str) -> ThrottleState | None:
    """Decode throttle.json."""
    try:
        return msgspec.json.decode(data, type=ThrottleState)
    except msgspec.DecodeError:
        return None


def inline_schema_refs(value: object, definitions: dict[str, object]) -> object:
    """Inline msgspec schema references recursively."""
    if isinstance(value, dict):
        mapping = cast("dict[str, object]", value)
        reference = mapping.get("$ref")
        if isinstance(reference, str) and reference.startswith("#/$defs/"):
            target = definitions.get(reference.removeprefix("#/$defs/"))
            if target is not None:
                return inline_schema_refs(target, definitions)
        output: dict[str, object] = {}
        for key, item in mapping.items():
            if key in {"title", "$defs"}:
                continue
            output[key] = inline_schema_refs(item, definitions)
        enum = output.get("enum")
        if (
            "type" not in output
            and isinstance(enum, list)
            and all(isinstance(item, str) for item in cast("list[object]", enum))
        ):
            output["type"] = "string"
        return output
    if isinstance(value, list):
        return [
            inline_schema_refs(item, definitions)
            for item in cast("list[object]", value)
        ]
    return value


def schema_for(record_type: type[msgspec.Struct]) -> JsonObject:
    """Generate an inline JSON Schema for one output record type."""
    generated = cast("JsonObject", msgspec.json.schema(record_type))
    definitions = cast("JsonObject", generated.get("$defs", {}))
    inlined = inline_schema_refs(generated, definitions)
    if not isinstance(inlined, dict):
        return {}
    return cast("JsonObject", inlined)
