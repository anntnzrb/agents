# Copyright (c) 2026
"""Command handlers for the public devinctl CLI."""

import os
import shutil
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, cast

import msgspec

from devinctl.acp import (
    AcpMessage,
    EventLogEntry,
    SessionUpdate,
    decode_event_log_entry,
    is_subagent_update,
    projection,
    prompt_params,
    session_update_params,
    tool_title,
    usage_int,
)
from devinctl.constants import (
    EFFORT_MODELS,
    EFFORTS,
    INBOX_POLL,
    RM_CLOSE_TIMEOUT,
    SCHEMA_VERSION,
    TERMINAL_STATES,
    WAIT_INITIAL_POLL,
    WAIT_POLL,
    WATCH_QUIET_FIRST,
    WATCH_QUIET_REPEAT,
)
from devinctl.doctor import probe_acp, run_probe_command, swe_model_summary
from devinctl.jsonutil import (
    JsonObject,
    as_str,
)
from devinctl.messaging import (
    append_message,
    deliver_prompt,
    message_envelope,
    message_record,
    message_visible_to_caller,
    read_messages,
    send_targets,
    talk_target_allowed,
    wait_for_runner_write,
)
from devinctl.output import (
    emit,
    failure,
    filter_fields,
    typed_dict_as_object,
    write_error,
    write_stdout_line,
)
from devinctl.procs import (
    automatic_id,
    bind_worker_owner,
    caller_worker_id,
    create_worker,
    current_owner,
    pid_alive,
    planned_ids,
    run_forbidden_from_worker,
    runner_starting,
    spawn_runner,
    worker_depth,
)
from devinctl.records import (
    ActiveTurnInfo,
    DeliveryRecord,
    DoctorRecord,
    EffortStats,
    ErrorRecord,
    EventRecord,
    InspectRecord,
    MessageEnvelope,
    MessageOptions,
    MessageRecord,
    RemovedRecord,
    SchemaRecord,
    StatsRecord,
    StatusRecord,
    ThrottleRecord,
    ToolInfo,
    TurnData,
    TurnRecord,
    WaitRecord,
    WorkerMeta,
    WorkerPolicy,
    WorkerRecord,
    WorkerStatus,
    schema_for,
)
from devinctl.runner import Runner
from devinctl.store import (
    clean_observed_prompt,
    computed_state,
    devin_command,
    home,
    inbox_file,
    load_status_only,
    load_worker_status,
    max_active,
    public_status,
    queued_items,
    read_last_turn,
    read_meta,
    read_prompt_argument,
    read_turns,
    status_for_id,
    valid_worker_id,
    worker_exists,
    worker_ids,
    worker_run_dir,
    write_status,
)
from devinctl.throttle import throttle_info

if TYPE_CHECKING:
    from collections.abc import Iterator

    from devinctl.arguments import Args


def mesh_preamble(worker_id: str, siblings: list[str]) -> str:
    """Build the mesh instructions prepended to worker prompts."""
    others = [item for item in siblings if item != worker_id]
    listed = ", ".join(others) if others else "none"
    return (
        f"Mesh workers in this launch group: {listed}.\n"
        'Message a peer or the parent with: uv run --script "$DEVINCTL_CLI" '
        'send <id|parent> --prompt "<text>". Reply only to direct messages, '
        "never to broadcasts."
    )


@dataclass(slots=True, frozen=True)
class RunWorkerPlan:
    """Input needed to create one worker in a fan-out run."""

    prompt: str
    cwd: Path
    ids: list[str]
    worker_id: str
    effort: str
    policy: WorkerPolicy


def validate_run_request(args: Args) -> tuple[str, Path] | int:
    """Validate a run request and return its prompt and cwd."""
    forbidden = run_forbidden_from_worker()
    if forbidden is not None:
        return failure("forbidden", forbidden, 2, caller_worker_id())
    prompt = read_prompt_argument(args)
    if prompt is None:
        return failure("usage", "missing prompt", 2)
    cwd = Path(args.cwd).expanduser().resolve()
    if not cwd.is_dir():
        return failure("usage", f"cwd does not exist or is not a directory: {cwd}", 2)
    if devin_command() is None:
        return failure("devin_missing", "Devin executable not found", 127)
    return prompt, cwd


def resolve_run_ids(args: Args, efforts: list[str]) -> list[str] | int:
    """Resolve explicit or automatic worker ids for a run."""
    planned = planned_ids(args.name, efforts)
    if args.name is not None and planned is None:
        return failure("usage", f"invalid or duplicate worker name: {args.name}", 2)
    try:
        return planned or [automatic_id(effort) for effort in efforts]
    except RuntimeError as exc:
        return failure("usage", str(exc), 2)


def run_depth() -> int:
    """Compute the spawn depth for a new worker."""
    caller_status = load_status_only(caller_worker_id() or "")
    if caller_status is not None:
        return caller_status.depth + 1
    return worker_depth()


def create_run_worker(args: Args, plan: RunWorkerPlan) -> int | None:
    """Create one worker and return a failure exit code when creation fails."""
    worker_prompt = plan.prompt
    if args.mesh:
        worker_prompt = f"{mesh_preamble(plan.worker_id, plan.ids)}\n\n{plan.prompt}"
    meta = WorkerMeta(
        worker_id=plan.worker_id,
        effort=plan.effort,
        model=EFFORT_MODELS[plan.effort],
        cwd=str(plan.cwd),
        created_at=time.time(),
        timeout=args.timeout,
        idle_timeout=args.idle_timeout,
    )
    try:
        result = create_worker(meta, worker_prompt, plan.policy)
    except FileExistsError:
        return failure(
            "usage", f"worker already exists: {plan.worker_id}", 2, plan.worker_id
        )
    except FileNotFoundError:
        return failure(
            "devin_missing", "Devin executable not found", 127, plan.worker_id
        )
    except OSError as exc:
        return failure("runtime", f"cannot create worker: {exc}", 1, plan.worker_id)
    emit(result)
    return None


def command_run(args: Args) -> int:
    """Launch one worker for each requested effort."""
    prepared = validate_run_request(args)
    if isinstance(prepared, int):
        return prepared
    prompt, cwd = prepared
    efforts = args.efforts or ["xhigh"]
    ids = resolve_run_ids(args, efforts)
    if isinstance(ids, int):
        return ids
    talk = "mesh" if args.mesh else args.talk
    group = f"mesh-{os.urandom(4).hex()}" if args.mesh else None
    depth = run_depth()
    for worker_id, effort in zip(ids, efforts, strict=True):
        plan = RunWorkerPlan(
            prompt=prompt,
            cwd=cwd,
            ids=ids,
            worker_id=worker_id,
            effort=effort,
            policy=WorkerPolicy(
                access=args.access,
                talk=talk,
                group=group,
                allow_spawn=args.allow_spawn,
                depth=depth,
            ),
        )
        error = create_run_worker(args, plan)
        if error is not None:
            return error
    return 0


def framed_worker_prompt(
    prompt: str,
    sender: str,
    message_id: str,
    *,
    broadcast: bool,
) -> str:
    """Frame a worker-to-worker prompt with routing metadata."""
    if sender == "parent":
        return prompt
    broadcast_note = " (broadcast: no reply needed)" if broadcast else ""
    return f"[message {message_id} from {sender}]{broadcast_note}\n{prompt}"


def deliver_send_target(
    args: Args,
    caller: WorkerStatus | None,
    sender: str,
    target: str,
    prompt: str,
) -> tuple[MessageEnvelope, bool]:
    """Deliver one send target and return its envelope plus policy failure flag."""
    outcome = "failed"
    error_message: str | None = None
    message_id = f"m-{time.time_ns():x}"
    forbidden_target = caller is not None and not talk_target_allowed(caller, target)
    if forbidden_target:
        error_message = f"talk policy forbids sending to {target}"
    elif target == "parent":
        outcome = "injected"
    elif not worker_exists(target):
        error_message = f"unknown worker id: {target}"
    else:
        delivered_prompt = framed_worker_prompt(
            prompt,
            sender,
            message_id,
            broadcast=args.all_workers,
        )
        outcome, error_message = deliver_prompt(target, delivered_prompt)
    envelope = message_envelope(
        sender,
        target,
        prompt,
        MessageOptions(
            reply_to=args.reply_to,
            broadcast=args.all_workers,
            outcome=outcome,
            message_id=message_id,
        ),
    )
    append_message(envelope)
    if error_message is not None and outcome == "failed":
        write_error(error_message)
    return envelope, forbidden_target


def command_send(args: Args) -> int:
    """Deliver a prompt to every resolved target."""
    prompt = read_prompt_argument(args)
    if prompt is None:
        return failure("usage", "missing prompt", 2)
    caller_id = caller_worker_id()
    caller = None if caller_id is None else load_status_only(caller_id)
    if caller_id is not None and caller is not None and caller.talk == "none":
        return failure("forbidden", "worker talk policy is none", 2, caller_id)
    targets = send_targets(args, caller)
    if not targets:
        return failure("usage", "no send targets", 2)
    sender = caller_id or "parent"
    failed = 0
    forbidden = False
    for target in targets:
        envelope, forbidden_target = deliver_send_target(
            args,
            caller,
            sender,
            target,
            prompt,
        )
        forbidden = forbidden or forbidden_target
        failed += envelope.outcome == "failed"
        emit(DeliveryRecord(id=target, outcome=envelope.outcome))
    if forbidden and failed == len(targets):
        return failure("forbidden", "talk policy forbids every target", 2, caller_id)
    if failed == len(targets):
        return failure("unknown_worker", "every delivery failed", 2)
    return 0


def write_control_file(worker_id: str, kind: str, text: str = "") -> str | None:
    """Write one worker control file."""
    if not worker_exists(worker_id):
        return f"unknown worker id: {worker_id}"
    try:
        _ = inbox_file(worker_run_dir(worker_id), kind, "ctl", text)
    except OSError as exc:
        return f"cannot write {kind}: {exc}"
    return None


def control_targets(args: Args) -> list[str] | None:
    """Resolve explicit or all-worker control targets."""
    if args.all_workers:
        targets: list[str] = []
        for worker_id in worker_ids():
            status = load_status_only(worker_id)
            if status is not None and status.state != "closed":
                targets.append(worker_id)
        return targets
    return list(args.ids)


def command_cancel(args: Args) -> int:
    """Request cancellation for target workers."""
    targets = control_targets(args)
    if not targets:
        return failure("usage", "no cancel targets", 2)
    failures = 0
    for worker_id in targets:
        error = write_control_file(worker_id, "cancel")
        if error is not None:
            failures += 1
            write_error(error)
            continue
        emit(DeliveryRecord(id=worker_id, requested="cancel"))
    if failures == len(targets):
        return failure("unknown_worker", "every cancel target failed", 2)
    return 0


def mark_closed(worker_id: str) -> bool:
    """Mark one dead worker as closed."""
    loaded = load_worker_status(worker_id)
    if loaded is None:
        return False
    _meta, status = loaded
    status.state = "closed"
    try:
        write_status(worker_run_dir(worker_id), status)
    except OSError:
        return False
    return True


def command_close(args: Args) -> int:
    """Close target workers gracefully."""
    targets = control_targets(args)
    if not targets:
        return failure("usage", "no close targets", 2)
    failures = 0
    for worker_id in targets:
        if not worker_exists(worker_id):
            failures += 1
            write_error(f"unknown worker id: {worker_id}")
            continue
        loaded = load_worker_status(worker_id)
        error: str | None = None
        if (
            loaded is not None
            and not pid_alive(loaded[1].runner_pid)
            and not runner_starting(loaded[1])
        ):
            if not mark_closed(worker_id):
                error = f"worker state is unreadable: {worker_id}"
        else:
            error = write_control_file(worker_id, "close")
        if error is not None:
            failures += 1
            write_error(error)
            continue
        emit(DeliveryRecord(id=worker_id, requested="close"))
    if failures == len(targets):
        return failure("unknown_worker", "every close target failed", 2)
    return 0


def tsv_cell(value: object) -> str:
    """Render one TSV cell."""
    if value is None:
        return ""
    if isinstance(value, float):
        return f"{value:.1f}"
    return str(value).replace("\t", " ").replace("\n", " ")


def emit_status_tsv(rows: list[StatusRecord]) -> None:
    """Emit compact worker status as TSV."""
    write_stdout_line("id\tstate\teffort\tturns\tidle_for\tlast_tool\terror")
    for row in rows:
        values: list[object] = [
            row.id,
            row.state,
            row.effort,
            row.turns,
            row.idle_for,
            row.last_tool,
            row.error,
        ]
        write_stdout_line("\t".join(tsv_cell(value) for value in values))


def status_rows(args: Args) -> list[StatusRecord] | int:
    """Resolve status rows or emit an unknown-worker failure."""
    if not args.ids:
        created: list[tuple[float, StatusRecord]] = []
        for worker_id in worker_ids():
            loaded = load_worker_status(worker_id)
            if loaded is not None:
                meta, status = loaded
                created.append((meta.created_at, public_status(meta, status)))
        return [
            row
            for _created_at, row in sorted(
                created, key=lambda item: item[0], reverse=True
            )
        ]
    missing = [worker_id for worker_id in args.ids if not worker_exists(worker_id)]
    if missing:
        return failure(
            "unknown_worker", f"unknown worker id: {missing[0]}", 2, missing[0]
        )
    return [
        status
        for worker_id in args.ids
        if (status := status_for_id(worker_id)) is not None
    ]


def command_status(args: Args) -> int:
    """Emit status rows and throttle state."""
    rows = status_rows(args)
    if isinstance(rows, int):
        return rows
    if args.output_format == "tsv":
        emit_status_tsv(rows)
        return 0
    for row in rows:
        emit(filter_fields(row, args.fields))
    throttle = throttle_info()
    emit(
        ThrottleRecord(
            limit=throttle.limit,
            ceiling=throttle.ceiling,
            active=throttle.active,
        )
    )
    return 0


def is_terminal(status: StatusRecord) -> bool:
    """Return whether a public worker state is terminal."""
    return status.state in TERMINAL_STATES


def wait_condition(rows: list[StatusRecord], *, wait_all: bool) -> bool:
    """Evaluate the wait completion condition."""
    terminal = [is_terminal(row) for row in rows]
    return all(terminal) if wait_all else any(terminal)


def command_wait(args: Args) -> int:
    """Wait until target workers reach terminal states."""
    for worker_id in args.ids:
        if not worker_exists(worker_id):
            return failure(
                "unknown_worker", f"unknown worker id: {worker_id}", 2, worker_id
            )
    deadline = time.monotonic() + args.timeout
    interval = WAIT_INITIAL_POLL
    rows: list[StatusRecord] = []
    while True:
        rows = [
            status
            for worker_id in args.ids
            if (status := status_for_id(worker_id)) is not None
        ]
        condition = len(rows) == len(args.ids) and wait_condition(
            rows, wait_all=args.wait_all
        )
        if condition:
            break
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            for row in rows:
                emit(row)
            final = WaitRecord(
                condition_met=False,
                timed_out=True,
                ids=list(args.ids),
            )
            emit(final)
            return failure("timeout", "wait timeout", 124)
        time.sleep(min(interval, remaining))
        interval = min(interval * 2, WAIT_POLL)
    for row in rows:
        emit(row)
    final = WaitRecord(
        condition_met=True,
        timed_out=False,
        ids=list(args.ids),
    )
    emit(final)
    return 0


def command_result(args: Args) -> int:
    """Emit the latest finished turn."""
    worker_id = args.worker_id
    if not worker_exists(worker_id):
        return failure(
            "unknown_worker", f"unknown worker id: {worker_id}", 2, worker_id
        )
    turn = read_last_turn(worker_id)
    if turn is None:
        return failure(
            "runtime", f"no finished turn for worker: {worker_id}", 1, worker_id
        )
    if args.json_output:
        record: dict[str, object] = {"type": "turn"}
        record.update(typed_dict_as_object(turn))
        emit(record)
        return 0
    write_stdout_line(turn.text)
    return 0


def read_complete_lines(path: Path, offset: int) -> tuple[list[str], int]:
    """Read complete lines from a growing file."""
    try:
        with path.open("rb") as handle:
            _ = handle.seek(offset)
            data = handle.read()
    except OSError:
        return [], offset
    end = data.rfind(b"\n") + 1
    if end <= 0:
        return [], offset
    complete = data[:end]
    try:
        lines = complete.decode("utf-8").splitlines()
    except UnicodeDecodeError:
        lines = []
    return lines, offset + end


def print_tail_line(line: str, *, raw: bool) -> None:
    """Print one raw or projected tail line."""
    if raw:
        write_stdout_line(line)
        return
    projected = projection(line)
    if projected is not None:
        emit(projected)


def tail_once(run_dir: Path, offset: int, *, raw: bool) -> tuple[int, bool]:
    """Consume newly complete event-log lines once."""
    lines, new_offset = read_complete_lines(run_dir / "events.jsonl", offset)
    for line in lines:
        print_tail_line(line, raw=raw)
    return new_offset, bool(lines)


def command_tail(args: Args) -> int:
    """Print or follow worker events."""
    worker_id = args.worker_id
    if not worker_exists(worker_id):
        return failure(
            "unknown_worker", f"unknown worker id: {worker_id}", 2, worker_id
        )
    run_dir = worker_run_dir(worker_id)
    offset = 0
    offset, _had_lines = tail_once(run_dir, offset, raw=args.raw)
    if not args.follow:
        return 0
    last_data = time.monotonic()
    try:
        while True:
            time.sleep(INBOX_POLL)
            offset, had_lines = tail_once(run_dir, offset, raw=args.raw)
            if had_lines:
                last_data = time.monotonic()
            status = status_for_id(worker_id)
            terminal = status is not None and is_terminal(status)
            if terminal and time.monotonic() - last_data >= 1.0:
                return 0
    except KeyboardInterrupt:
        return failure("interrupted", "interrupted", 130, worker_id)


def typed_event_lines(run_dir: Path) -> Iterator[EventLogEntry]:
    """Yield decoded event-log entries from one worker directory."""
    try:
        lines = (run_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()
    except OSError, UnicodeError:
        return
    for line in lines:
        entry = decode_event_log_entry(line)
        if entry is not None:
            yield entry


def prompt_text_typed(params: object) -> str | None:
    """Extract concatenated text from typed prompt params."""
    decoded = prompt_params(params)
    if decoded is None:
        return None
    parts = [
        part.text
        for part in decoded.prompt
        if part.content_type == "text" and part.text is not None
    ]
    if not parts:
        return None
    return "".join(parts)


@dataclass(slots=True)
class ActiveTurnReplay:
    """Mutable replay state for one possibly active turn."""

    active_ids: dict[int, str]
    prompts: list[str]
    text_parts: list[str]
    tools: dict[str, ToolInfo]
    started_at: float | None
    open_turn: bool

    @classmethod
    def empty(cls) -> ActiveTurnReplay:
        """Create empty replay state."""
        return cls(
            active_ids={},
            prompts=[],
            text_parts=[],
            tools={},
            started_at=None,
            open_turn=False,
        )

    def begin_if_needed(self, started_at: float) -> None:
        """Reset replay state when a new root turn begins."""
        if self.active_ids:
            return
        self.prompts = []
        self.text_parts = []
        self.tools = {}
        self.started_at = started_at
        self.open_turn = True

    def finish(self) -> ActiveTurnInfo | None:
        """Project replay state into the inspect record."""
        if not self.open_turn and not self.active_ids:
            return None
        return ActiveTurnInfo(
            started_at=self.started_at,
            prompts=self.prompts,
            text_so_far="".join(self.text_parts),
            tools=list(self.tools.values()),
        )


def request_id_value(message: AcpMessage) -> int | None:
    """Return an integer JSON-RPC request id."""
    value = message.id
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return None


def replay_outgoing_prompt(
    replay: ActiveTurnReplay,
    event: EventLogEntry,
) -> None:
    """Replay one outgoing prompt request."""
    message = event.message
    request_id = request_id_value(message)
    text = (
        None if message.params is msgspec.UNSET else prompt_text_typed(message.params)
    )
    if request_id is None or text is None:
        return
    replay.begin_if_needed(event.ts)
    clean = clean_observed_prompt(text)
    replay.active_ids[request_id] = clean
    replay.prompts.append(clean)


def replay_prompt_response(
    replay: ActiveTurnReplay,
    message: AcpMessage,
) -> None:
    """Replay one prompt response completion."""
    response_id = request_id_value(message)
    if response_id is None or response_id not in replay.active_ids:
        return
    _ = replay.active_ids.pop(response_id)
    if not replay.active_ids:
        replay.open_turn = False


def session_update_from_message(message: AcpMessage) -> SessionUpdate | None:
    """Decode the session update nested in an ACP notification."""
    if message.params is msgspec.UNSET:
        return None
    params = session_update_params(message.params)
    return None if params is None else params.update


def replay_tool_update(replay: ActiveTurnReplay, update: SessionUpdate) -> None:
    """Replay tool lifecycle state for one update."""
    if update.session_update == "tool_call":
        tool_id = update.tool_call_id or f"tool-{len(replay.tools)}"
        title = tool_title(update) or "Tool"
        replay.tools[tool_id] = ToolInfo(title=title, status="in_progress")
        return
    if update.session_update != "tool_call_update":
        return
    tool_id = update.tool_call_id
    if tool_id is not None and tool_id in replay.tools and update.status is not None:
        replay.tools[tool_id].status = update.status


def replay_session_update(
    replay: ActiveTurnReplay,
    update: SessionUpdate,
) -> None:
    """Replay one visible session update."""
    if update.session_update == "agent_message_chunk":
        text = None if update.content is None else update.content.text
        if text is not None:
            replay.text_parts.append(text)
        return
    replay_tool_update(replay, update)


def inspect_active_turn(run_dir: Path) -> ActiveTurnInfo | None:
    """Replay events to reconstruct the currently active turn."""
    replay = ActiveTurnReplay.empty()
    for event in typed_event_lines(run_dir):
        message = event.message
        method = None if message.method is msgspec.UNSET else message.method
        if event.direction == "out" and method == "session/prompt":
            replay_outgoing_prompt(replay, event)
            continue
        if event.direction == "in" and method is None:
            replay_prompt_response(replay, message)
            continue
        if event.direction != "in" or method != "session/update":
            continue
        update = session_update_from_message(message)
        if update is not None and replay.open_turn and not is_subagent_update(update):
            replay_session_update(replay, update)
    return replay.finish()


def recent_events(run_dir: Path, count: int) -> list[dict[str, object]]:
    """Project the newest worker events."""
    try:
        lines = (run_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()
    except OSError, UnicodeError:
        return []
    projected: list[dict[str, object]] = []
    for line in lines[-count:]:
        item = projection(line)
        if item is not None:
            projected.append(typed_dict_as_object(item))
    return projected


def command_inspect(args: Args) -> int:
    """Emit detailed state for one worker."""
    worker_id = args.worker_id
    loaded = load_worker_status(worker_id)
    if loaded is None:
        return failure(
            "unknown_worker", f"unknown worker id: {worker_id}", 2, worker_id
        )
    meta, status = loaded
    run_dir = worker_run_dir(worker_id)
    base = public_status(meta, status)
    record: dict[str, object] = {"type": "inspect"}
    record.update(
        {
            key: value
            for key, value in typed_dict_as_object(base).items()
            if key != "type"
        }
    )
    record["meta"] = typed_dict_as_object(meta)
    record["queued"] = cast("list[object]", queued_items(run_dir))
    state = computed_state(status)
    active_turn = inspect_active_turn(run_dir) if state == "running" else None
    record["turn"] = None if active_turn is None else typed_dict_as_object(active_turn)
    last_turn = read_last_turn(worker_id)
    last_turn_output: JsonObject | None = None
    if last_turn is not None:
        last_turn_output = typed_dict_as_object(last_turn)
        text = as_str(last_turn_output.get("text"))
        if text is not None:
            last_turn_output["text"] = text[:2000]
    record["last_turn"] = last_turn_output
    record["recent"] = recent_events(run_dir, args.events)
    emit(filter_fields(record, args.fields))
    return 0


def tool_events(run_dir: Path) -> list[str]:
    """List top-level tool titles observed in a worker event log."""
    titles: list[str] = []
    for event in typed_event_lines(run_dir):
        if event.direction != "in" or event.message.method != "session/update":
            continue
        if event.message.params is msgspec.UNSET:
            continue
        params = session_update_params(event.message.params)
        update = None if params is None else params.update
        if update is None or update.session_update != "tool_call":
            continue
        if is_subagent_update(update):
            continue
        titles.append(tool_title(update) or "Tool")
    return titles


def message_lines() -> list[MessageEnvelope]:
    """Read persisted message envelopes for watch polling."""
    return read_messages()


def watch_snapshot(worker_id: str) -> tuple[str, int, int] | None:
    """Capture one worker state, turn, and tool count."""
    loaded = load_worker_status(worker_id)
    if loaded is None:
        return None
    _meta, status = loaded
    return (
        computed_state(status),
        status.turns,
        len(tool_events(worker_run_dir(worker_id))),
    )


def emit_watch_turn(worker_id: str) -> None:
    """Emit a watch event for a finished turn."""
    turn = read_last_turn(worker_id)
    if turn is None:
        return
    tokens = None if turn.usage is None else dict(turn.usage)
    emit(
        EventRecord(
            ts=time.time(),
            id=worker_id,
            event="turn",
            stop_reason=turn.stop_reason,
            error=turn.error,
            tokens=tokens,
        )
    )


def watch_message(envelope: MessageEnvelope) -> None:
    """Emit one watch event for a worker message."""
    emit(
        EventRecord(
            ts=time.time(),
            event="message",
            id=envelope.id,
            from_worker=envelope.sender,
            to=envelope.to,
            preview=envelope.body[:120],
        )
    )


@dataclass(slots=True)
class WatchMemory:
    """Remember prior state while watch polls workers."""

    states: dict[str, str]
    turn_counts: dict[str, int]
    tool_counts: dict[str, int]
    quiet_next: dict[str, float]

    @classmethod
    def empty(cls) -> WatchMemory:
        """Create empty watch memory."""
        return cls(states={}, turn_counts={}, tool_counts={}, quiet_next={})

    def remember(self, worker_id: str) -> None:
        """Remember one worker snapshot without emitting it."""
        snapshot = watch_snapshot(worker_id)
        if snapshot is None:
            return
        state, turns, tools = snapshot
        self.states[worker_id] = state
        self.turn_counts[worker_id] = turns
        self.tool_counts[worker_id] = tools
        self.quiet_next[worker_id] = WATCH_QUIET_FIRST


def validate_watch_ids(args: Args) -> list[str] | int:
    """Validate explicit watch ids or list current workers."""
    ids = list(args.ids)
    if not ids:
        return worker_ids()
    for worker_id in ids:
        if not worker_exists(worker_id):
            return failure(
                "unknown_worker", f"unknown worker id: {worker_id}", 2, worker_id
            )
    return ids


def emit_state_change(worker_id: str, previous: str | None, state: str) -> None:
    """Emit one worker state transition."""
    if previous is None or previous == state:
        return
    emit(
        EventRecord(
            ts=time.time(),
            id=worker_id,
            event="state",
            from_worker=previous,
            to=state,
        )
    )


def emit_new_tools(worker_id: str, memory: WatchMemory) -> None:
    """Emit tool events not seen in prior polls."""
    titles = tool_events(worker_run_dir(worker_id))
    old_count = memory.tool_counts.get(worker_id, 0)
    for title in titles[old_count:]:
        emit(
            EventRecord(
                ts=time.time(),
                id=worker_id,
                event="tool",
                title=title,
            )
        )
    memory.tool_counts[worker_id] = len(titles)


def emit_quiet_if_due(
    worker_id: str,
    state: str,
    last_event_at: float | None,
    memory: WatchMemory,
) -> None:
    """Emit a quiet event when a running worker crosses the threshold."""
    if state != "running":
        memory.quiet_next[worker_id] = WATCH_QUIET_FIRST
        return
    if last_event_at is None:
        return
    idle_for = time.time() - last_event_at
    threshold = memory.quiet_next.get(worker_id, WATCH_QUIET_FIRST)
    if idle_for < threshold:
        return
    emit(
        EventRecord(
            ts=time.time(),
            id=worker_id,
            event="quiet",
            idle_for=idle_for,
        )
    )
    memory.quiet_next[worker_id] = idle_for + WATCH_QUIET_REPEAT


def scan_watched_worker(worker_id: str, memory: WatchMemory) -> bool:
    """Emit changes for one worker and return whether it is terminal."""
    loaded = load_worker_status(worker_id)
    if loaded is None:
        return False
    _meta, status = loaded
    state = computed_state(status)
    previous = memory.states.get(worker_id)
    emit_state_change(worker_id, previous, state)
    memory.states[worker_id] = state
    if status.turns > memory.turn_counts.get(worker_id, 0):
        emit_watch_turn(worker_id)
        memory.turn_counts[worker_id] = status.turns
    emit_new_tools(worker_id, memory)
    emit_quiet_if_due(worker_id, state, status.last_event_at, memory)
    return state in TERMINAL_STATES


def discover_watch_workers(ids: list[str], memory: WatchMemory) -> None:
    """Discover newly created workers during an unscoped watch."""
    for worker_id in worker_ids():
        if worker_id in ids:
            continue
        ids.append(worker_id)
        memory.remember(worker_id)


def emit_watch_messages(message_count: int) -> int:
    """Emit messages appended since the remembered count."""
    messages = message_lines()
    for envelope in messages[message_count:]:
        watch_message(envelope)
    return len(messages)


def command_watch(args: Args) -> int:
    """Stream worker state, turn, tool, and message changes."""
    ids = validate_watch_ids(args)
    if isinstance(ids, int):
        return ids
    memory = WatchMemory.empty()
    for worker_id in ids:
        memory.remember(worker_id)
    message_count = len(message_lines())
    try:
        while True:
            if not args.ids:
                discover_watch_workers(ids, memory)
            all_terminal = bool(ids)
            for worker_id in ids:
                all_terminal = scan_watched_worker(worker_id, memory) and all_terminal
            message_count = emit_watch_messages(message_count)
            if args.until_done and all_terminal:
                return 0
            time.sleep(args.interval)
    except KeyboardInterrupt:
        return failure("interrupted", "interrupted", 130)


def stats_targets(args: Args) -> list[str] | None:
    """Resolve stats target worker ids."""
    if args.ids:
        missing = [worker_id for worker_id in args.ids if not worker_exists(worker_id)]
        if missing:
            return None
        return list(args.ids)
    return worker_ids()


def command_stats(args: Args) -> int:
    """Aggregate token usage and lifecycle counts for workers."""
    targets = stats_targets(args)
    if targets is None:
        missing = args.ids[0] if args.ids else ""
        return failure("unknown_worker", f"unknown worker id: {missing}", 2, missing)
    input_tokens = 0
    output_tokens = 0
    cached_tokens = 0
    turn_count = 0
    subagent_count = 0
    by_effort: dict[str, EffortStats] = {}
    by_state: dict[str, int] = {}
    for worker_id in targets:
        loaded = load_worker_status(worker_id)
        if loaded is None:
            continue
        _meta, status = loaded
        state = computed_state(status)
        by_state[state] = by_state.get(state, 0) + 1
        subagent_count += len(status.subagents)
        effort_stats = by_effort.setdefault(
            status.effort,
            EffortStats(workers=0, turns=0, input_tokens=0, output_tokens=0),
        )
        effort_stats.workers += 1
        for turn in read_turns(worker_id):
            usage = turn.usage
            turn_input = usage_int(usage, "inputTokens")
            turn_output = usage_int(usage, "outputTokens")
            input_tokens += turn_input
            output_tokens += turn_output
            cached_tokens += usage_int(usage, "cachedReadTokens")
            turn_count += 1
            effort_stats.turns += 1
            effort_stats.input_tokens += turn_input
            effort_stats.output_tokens += turn_output
    emit(
        StatsRecord(
            workers=len(targets),
            turns=turn_count,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            cached_tokens=cached_tokens,
            subagents=subagent_count,
            by_effort=by_effort,
            by_state=by_state,
            throttle=throttle_info(),
        )
    )
    return 0


def command_set(args: Args) -> int:
    """Queue an effort change for target workers."""
    if args.effort not in EFFORTS:
        return failure("usage", f"invalid effort: {args.effort}", 2)
    if not args.ids:
        return failure("usage", "no set targets", 2)
    failures = 0
    for worker_id in args.ids:
        if not worker_exists(worker_id):
            failures += 1
            write_error(f"unknown worker id: {worker_id}")
            continue
        _ = bind_worker_owner(worker_id)
        error = write_control_file(worker_id, "effort", args.effort)
        if error is not None:
            failures += 1
            write_error(error)
            continue
        emit(
            DeliveryRecord(
                id=worker_id,
                requested="effort",
                effort=args.effort,
            )
        )
    if failures == len(args.ids):
        return failure("unknown_worker", "every set target failed", 2)
    return 0


def prompts_of_turn(turn: TurnData) -> list[str]:
    """Return all prompts recorded for a turn."""
    prompt = turn.prompt
    return [prompt] if isinstance(prompt, str) else list(prompt)


def command_retry(args: Args) -> int:
    """Requeue prompts from the latest finished turn."""
    worker_id = args.worker_id
    if not worker_exists(worker_id):
        return failure(
            "unknown_worker", f"unknown worker id: {worker_id}", 2, worker_id
        )
    status = load_status_only(worker_id)
    if (
        status is not None
        and status.state == "running"
        and pid_alive(status.runner_pid)
    ):
        return failure("runtime", f"worker is running: {worker_id}", 1, worker_id)
    turn = read_last_turn(worker_id)
    if turn is None:
        return failure(
            "runtime", f"no finished turn for worker: {worker_id}", 1, worker_id
        )
    prompt = "\n\n".join(prompts_of_turn(turn))
    outcome, error = deliver_prompt(worker_id, prompt)
    emit(DeliveryRecord(id=worker_id, outcome=outcome))
    if outcome == "failed":
        return failure("runtime", error or "retry delivery failed", 1, worker_id)
    return 0


def command_logs(args: Args) -> int:
    """Print worker runner logs."""
    worker_id = args.worker_id
    if not worker_exists(worker_id):
        return failure(
            "unknown_worker", f"unknown worker id: {worker_id}", 2, worker_id
        )
    path = worker_run_dir(worker_id) / "runner.log"
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError, UnicodeError:
        return 0
    for line in lines[-args.lines :]:
        write_stdout_line(line)
    return 0


def resume_targets(args: Args) -> list[str]:
    """Resolve explicit or suspended resume targets."""
    if not args.all_workers:
        return list(args.ids)
    targets: list[str] = []
    for worker_id in worker_ids():
        status = load_status_only(worker_id)
        if status is not None and status.state == "suspended":
            targets.append(worker_id)
    return targets


def command_resume(args: Args) -> int:
    """Resume suspended workers."""
    targets = resume_targets(args)
    if not targets:
        return failure("usage", "no resume targets", 2)
    if devin_command() is None:
        return failure("devin_missing", "Devin executable not found", 127)
    failures = 0
    for worker_id in targets:
        loaded = load_worker_status(worker_id)
        if loaded is None:
            failures += 1
            write_error(f"unknown worker id: {worker_id}")
            continue
        _meta, status = loaded
        if status.state != "suspended":
            failures += 1
            write_error(f"worker is not suspended: {worker_id}")
            continue
        error_text = status.error or "unknown"
        prompt = (
            f"The previous session of this task was interrupted ({error_text}). "
            "Continue the task from where you stopped."
        )
        if status.resume_prompts:
            prompt += " Pending instructions:\n" + "\n\n".join(status.resume_prompts)
        try:
            _ = inbox_file(worker_run_dir(worker_id), "prompt", "md", prompt)
        except OSError as exc:
            failures += 1
            write_error(f"cannot write resume prompt: {exc}")
            continue
        status.resume_prompts = []
        status.owner = current_owner()
        try:
            write_status(worker_run_dir(worker_id), status)
        except OSError:
            failures += 1
            write_error(f"worker state is unreadable: {worker_id}")
            continue
        spawned_at = time.time()
        _ = spawn_runner(worker_id)
        _ = wait_for_runner_write(worker_id, spawned_at)
        emit(DeliveryRecord(id=worker_id, outcome="revived"))
    if failures == len(targets):
        return failure("runtime", "every resume target failed", 1)
    return 0


def adopt_targets(args: Args) -> list[str]:
    """Resolve explicit or all-worker adoption targets."""
    if not args.all_workers:
        return list(args.ids)
    targets: list[str] = []
    for worker_id in worker_ids():
        status = load_status_only(worker_id)
        if status is not None and status.state != "closed":
            targets.append(worker_id)
    return targets


def command_adopt(args: Args) -> int:
    """Bind workers to the current owner process."""
    targets = adopt_targets(args)
    if not targets:
        return failure("usage", "no adopt targets", 2)
    failures = 0
    for worker_id in targets:
        if not worker_exists(worker_id):
            failures += 1
            write_error(f"unknown worker id: {worker_id}")
            continue
        if not bind_worker_owner(worker_id):
            failures += 1
            write_error(f"worker state is unreadable: {worker_id}")
            continue
        emit(DeliveryRecord(id=worker_id, requested="adopt"))
    if failures == len(targets):
        return failure("unknown_worker", "every adopt target failed", 2)
    return 0


def command_messages(args: Args) -> int:
    """Print or follow worker messages."""
    caller_id = caller_worker_id()
    caller = None if caller_id is None else load_status_only(caller_id)
    offset = 0

    def emit_new() -> bool:
        """Emit newly visible messages."""
        nonlocal offset
        messages = read_messages()
        emitted = False
        for envelope in messages[offset:]:
            offset += 1
            if args.to is not None and envelope.to != args.to:
                continue
            if args.from_worker is not None and envelope.sender != args.from_worker:
                continue
            if args.since is not None and envelope.ts < args.since:
                continue
            if not message_visible_to_caller(envelope, caller, caller_id):
                continue
            emit(message_record(envelope))
            emitted = True
        return emitted

    _ = emit_new()
    if not args.follow:
        return 0
    try:
        while True:
            time.sleep(INBOX_POLL)
            _ = emit_new()
    except KeyboardInterrupt:
        return failure("interrupted", "interrupted", 130)


def close_runner_for_remove(
    worker_id: str, runner_pid: int | None, *, force: bool
) -> bool:
    """Close a live runner before removal when force allows it."""
    if not pid_alive(runner_pid):
        return True
    if not force:
        write_error(f"runner is still alive for worker: {worker_id}")
        return False
    error = write_control_file(worker_id, "close")
    if error is not None:
        write_error(error)
        return False
    deadline = time.monotonic() + RM_CLOSE_TIMEOUT
    while time.monotonic() < deadline and pid_alive(runner_pid):
        time.sleep(0.1)
    if pid_alive(runner_pid):
        write_error(f"runner did not exit after close for worker: {worker_id}")
        return False
    return True


def remove_worker_tree(run_dir: Path) -> bool:
    """Remove one worker directory and report filesystem failures."""
    try:
        shutil.rmtree(run_dir)
    except FileNotFoundError:
        return True
    except OSError as exc:
        write_error(f"cannot remove worker: {exc}")
        return False
    return True


def remove_one_worker(worker_id: str, *, force: bool) -> bool:
    """Remove one worker and emit its removal acknowledgement."""
    run_dir = worker_run_dir(worker_id)
    loaded = load_worker_status(worker_id)
    runner_pid = None if loaded is None else loaded[1].runner_pid
    if not close_runner_for_remove(worker_id, runner_pid, force=force):
        return False
    if not remove_worker_tree(run_dir):
        return False
    emit(RemovedRecord(id=worker_id))
    return True


def validate_remove_ids(ids: list[str]) -> int | None:
    """Validate that every remove target exists."""
    for worker_id in ids:
        if not worker_exists(worker_id):
            return failure(
                "unknown_worker", f"unknown worker id: {worker_id}", 2, worker_id
            )
    return None


def command_rm(args: Args) -> int:
    """Remove one or more worker state directories."""
    invalid = validate_remove_ids(args.ids)
    if invalid is not None:
        return invalid
    failures = sum(
        not remove_one_worker(worker_id, force=args.force) for worker_id in args.ids
    )
    if failures == len(args.ids):
        return failure("runtime", "every remove target failed", 1)
    return 0 if failures == 0 else 1


def command_doctor(args: Args) -> int:
    """Probe Devin authentication, version, configuration, and the model gate."""
    command = devin_command()
    if command is None:
        return failure("devin_missing", "Devin executable not found", 127)
    version_probe = run_probe_command([*command, "--version"])
    version = ""
    if version_probe is not None:
        lines = (version_probe.stdout or version_probe.stderr).strip().splitlines()[0:1]
        version = lines[0] if lines else ""
    auth_probe = run_probe_command([*command, "auth", "status"])
    auth_ok = auth_probe is not None and auth_probe.returncode == 0
    default_effort = "xhigh"
    options, gate = probe_acp(command, default_effort)
    visible_options = options if args.full else swe_model_summary(options)
    emit(
        DoctorRecord(
            devin_version=version,
            devin_path=shutil.which(command[0]),
            auth_ok=auth_ok,
            config_options=visible_options,
            gate=gate,
            efforts=list(EFFORTS),
            home=str(home()),
            max_active=max_active(),
        )
    )
    if not gate.ok:
        return failure("gate", gate.error or "model gate failed", 1)
    return 0


def output_record_types() -> dict[str, type]:
    """Map output record names to their typed msgspec structs."""
    return {
        "worker": WorkerRecord,
        "status": StatusRecord,
        "inspect": InspectRecord,
        "delivery": DeliveryRecord,
        "removed": RemovedRecord,
        "wait": WaitRecord,
        "event": EventRecord,
        "message": MessageRecord,
        "stats": StatsRecord,
        "doctor": DoctorRecord,
        "error": ErrorRecord,
        "turn": TurnRecord,
        "throttle": ThrottleRecord,
        "schema": SchemaRecord,
    }


def command_schema(_args: Args) -> int:
    """Emit generated schemas for every typed stdout record."""
    records = {
        name: msgspec.Raw(msgspec.json.encode(schema_for(record_type)))
        for name, record_type in output_record_types().items()
    }
    emit(SchemaRecord(version=SCHEMA_VERSION, records=records))
    return 0


def command_runner(args: Args) -> int:
    """Run the hidden worker runner entrypoint."""
    worker_id = args.worker_id
    if not valid_worker_id(worker_id):
        _ = sys.stderr.write(f"devinctl runner: unknown worker id: {worker_id}\n")
        return 2
    run_dir = worker_run_dir(worker_id)
    meta = read_meta(run_dir)
    if meta is None:
        _ = sys.stderr.write(f"devinctl runner: unknown worker id: {worker_id}\n")
        return 2
    if devin_command() is None:
        _ = sys.stderr.write("devinctl runner: Devin executable not found\n")
        return 127
    return Runner(run_dir, meta).run()
