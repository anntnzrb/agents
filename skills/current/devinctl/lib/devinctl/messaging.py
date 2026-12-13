# Copyright (c) 2026
"""Worker message envelopes, talk policy, and prompt delivery."""

import time
from contextlib import suppress
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from devinctl.arguments import Args


from devinctl.constants import RESPAWN_POLL, RESPAWN_SYNC_TIMEOUT
from devinctl.procs import bind_worker_owner, pid_alive, runner_starting, spawn_runner
from devinctl.records import (
    MessageEnvelope,
    MessageOptions,
    MessageRecord,
    WorkerStatus,
    decode_message_envelope,
    encode_struct,
)
from devinctl.store import (
    computed_state,
    devin_command,
    home,
    inbox_file,
    load_status_only,
    load_worker_status,
    worker_ids,
    worker_run_dir,
)


def message_envelope(
    sender: str,
    target: str,
    body: str,
    options: MessageOptions,
) -> MessageEnvelope:
    """Create one immutable message envelope leg."""
    return MessageEnvelope(
        id=options.message_id or f"m-{time.time_ns():x}",
        sender=sender,
        to=target,
        body=body,
        ts=time.time(),
        reply_to=options.reply_to,
        broadcast=options.broadcast,
        outcome=options.outcome,
    )


def append_message(envelope: MessageEnvelope) -> None:
    """Append one message envelope to the shared message log."""
    path = home() / "messages.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    with suppress(OSError), path.open("a", encoding="utf-8") as handle:
        _ = handle.write(encode_struct(envelope).decode("utf-8") + "\n")


def message_record(envelope: MessageEnvelope) -> MessageRecord:
    """Project a persisted envelope into its typed stdout record."""
    return MessageRecord(
        id=envelope.id,
        sender=envelope.sender,
        to=envelope.to,
        body=envelope.body,
        ts=envelope.ts,
        reply_to=envelope.reply_to,
        broadcast=envelope.broadcast,
        outcome=envelope.outcome,
    )


def read_messages() -> list[MessageEnvelope]:
    """Read valid envelopes from the shared message log."""
    path = home() / "messages.jsonl"
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError, UnicodeError:
        return []
    return [
        envelope
        for line in lines
        if (envelope := decode_message_envelope(line)) is not None
    ]


def same_mesh_group(caller: WorkerStatus, target: str) -> bool:
    """Return whether caller and target belong to the same mesh group."""
    target_status = load_status_only(target)
    return (
        target_status is not None
        and caller.group is not None
        and target_status.group == caller.group
    )


def talk_target_allowed(caller: WorkerStatus, target: str) -> bool:
    """Apply a worker's talk policy to one target."""
    if caller.talk == "none":
        return False
    if caller.talk == "parent":
        return target == "parent"
    return target == "parent" or same_mesh_group(caller, target)


def send_targets(args: Args, caller: WorkerStatus | None) -> list[str] | None:
    """Resolve explicit or broadcast send targets."""
    if not args.all_workers:
        return list(args.ids)
    targets: list[str] = []
    for worker_id in worker_ids():
        status = load_status_only(worker_id)
        if status is None or status.state == "closed":
            continue
        if caller is not None and (
            caller.talk != "mesh" or not same_mesh_group(caller, worker_id)
        ):
            continue
        targets.append(worker_id)
    return targets


def wait_for_runner_write(worker_id: str, since: float) -> bool:
    """Wait briefly for a runner to publish a status write."""
    deadline = time.monotonic() + RESPAWN_SYNC_TIMEOUT
    while time.monotonic() < deadline:
        loaded = load_worker_status(worker_id)
        if loaded is not None and loaded[1].updated_at >= since:
            return True
        time.sleep(RESPAWN_POLL)
    return False


def deliver_prompt(worker_id: str, prompt: str) -> tuple[str, str | None]:
    """Queue a prompt and wake or respawn its runner as needed."""
    loaded = load_worker_status(worker_id)
    if loaded is None:
        return "failed", "worker state is unreadable"
    _meta, status = loaded
    state = computed_state(status)
    _ = bind_worker_owner(worker_id)
    try:
        _ = inbox_file(worker_run_dir(worker_id), "prompt", "md", prompt)
    except OSError as exc:
        return "failed", f"cannot write prompt: {exc}"
    respawn = not runner_starting(status) and (
        state in {"closed", "suspended"} or not pid_alive(status.runner_pid)
    )
    if respawn:
        if devin_command() is None:
            return "failed", "Devin executable not found"
        try:
            spawned_at = time.time()
            _ = spawn_runner(worker_id)
        except OSError as exc:
            return "failed", f"cannot start runner: {exc}"
        _ = wait_for_runner_write(worker_id, spawned_at)
    elif state in {"idle", "failed"}:
        _ = wait_for_runner_write(worker_id, time.time())
    outcome = "woken"
    if state == "running":
        outcome = "injected"
    elif respawn:
        outcome = "revived"
    return outcome, None


def message_visible_to_caller(
    envelope: MessageEnvelope, caller: WorkerStatus | None, caller_id: str | None
) -> bool:
    """Return whether a message is visible under the caller's talk policy."""
    if caller is None or caller_id is None:
        return True
    if envelope.sender in {caller_id, "parent"} or envelope.to in {caller_id, "parent"}:
        return True
    if caller.talk == "mesh":
        return same_mesh_group(caller, envelope.to)
    return False
