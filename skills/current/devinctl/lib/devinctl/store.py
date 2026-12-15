# Copyright (c) 2026
"""Persistent worker state, paths, inbox files, and environment configuration."""

import os
import shlex
import shutil
import sys
import time
from contextlib import suppress
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from devinctl.arguments import Args


from devinctl.constants import (
    DEFAULT_DECREASE_WINDOW,
    DEFAULT_INCREASE_WINDOW,
    DEFAULT_MAX_ACTIVE,
    DEFAULT_OWNER_POLL,
    HEADLESS_PREFIX,
    NAME_PATTERN,
    RATE_LIMIT_EXTRA_SECONDS,
)
from devinctl.jsonutil import (
    JsonObject,
    as_int,
    as_list,
    as_object,
    as_str,
    atomic_write_text,
    parse_json_object,
)
from devinctl.records import (
    InboxItem,
    StatusRecord,
    TurnData,
    WorkerMeta,
    WorkerStatus,
    decode_turn,
    decode_worker_meta,
    decode_worker_status,
    encode_struct,
)


def home() -> Path:
    """Return the devinctl state home."""
    override = os.environ.get("DEVINCTL_HOME")
    if override:
        return Path(override).expanduser()
    xdg_state = os.environ.get("XDG_STATE_HOME")
    if xdg_state:
        return Path(xdg_state).expanduser() / "devinctl"
    local_appdata = os.environ.get("LOCALAPPDATA")
    if os.name == "nt" and local_appdata:
        return Path(local_appdata).expanduser() / "devinctl"
    return Path.home() / ".local" / "state" / "devinctl"


def devin_command_parts() -> list[str]:
    """Return the configured Devin executable command."""
    configured = os.environ.get("DEVINCTL_DEVIN")
    return shlex.split(configured, posix=os.name != "nt") if configured else ["devin"]


def devin_command() -> list[str] | None:
    """Return the Devin command when its executable exists."""
    command = devin_command_parts()
    if not command or shutil.which(command[0]) is None:
        return None
    return command


def max_active() -> int:
    """Return the configured worker concurrency ceiling."""
    configured = os.environ.get("DEVINCTL_MAX_ACTIVE")
    if configured is None:
        return DEFAULT_MAX_ACTIVE
    try:
        value = int(configured)
    except ValueError:
        return DEFAULT_MAX_ACTIVE
    return value if value > 0 else DEFAULT_MAX_ACTIVE


def owner_poll_interval() -> float:
    """Return the configured owner-liveness poll interval."""
    configured = os.environ.get("DEVINCTL_OWNER_POLL")
    if configured is None:
        return DEFAULT_OWNER_POLL
    try:
        value = float(configured)
    except ValueError:
        return DEFAULT_OWNER_POLL
    return value if value > 0 else DEFAULT_OWNER_POLL


def float_list_env(name: str, default: list[float]) -> list[float]:
    """Read a comma-separated nonnegative float list from the environment."""
    configured = os.environ.get(name)
    if configured is None:
        return list(default)
    values: list[float] = []
    for part in configured.split(","):
        try:
            value = float(part.strip())
        except ValueError:
            continue
        if value >= 0:
            values.append(value)
    return values or list(default)


def transient_delays() -> list[float]:
    """Return retry delays for transient Devin failures."""
    return float_list_env("DEVINCTL_TRANSIENT_DELAYS", [10.0, 30.0, 60.0])


def rate_limit_extra() -> float:
    """Return the margin added after a rate limit's reported reset."""
    values = float_list_env("DEVINCTL_RATE_LIMIT_EXTRA", [RATE_LIMIT_EXTRA_SECONDS])
    return values[0]


def throttle_windows() -> tuple[float, float]:
    """Return the decrease and increase windows for adaptive throttling."""
    values = float_list_env(
        "DEVINCTL_THROTTLE_WINDOWS", [DEFAULT_DECREASE_WINDOW, DEFAULT_INCREASE_WINDOW]
    )
    if len(values) == 1:
        return values[0], DEFAULT_INCREASE_WINDOW
    return values[0], values[1]


def initial_status(worker_id: str, effort: str = "xhigh") -> WorkerStatus:
    """Create the initial status for a worker."""
    return WorkerStatus(worker_id=worker_id, effort=effort, updated_at=time.time())


def write_status(run_dir: Path, status: WorkerStatus) -> None:
    """Persist worker status atomically."""
    status.updated_at = time.time()
    atomic_write_text(run_dir / "status.json", encode_struct(status).decode("utf-8"))


def read_status(run_dir: Path, worker_id: str) -> WorkerStatus | None:
    """Read worker status from its run directory."""
    try:
        data = (run_dir / "status.json").read_bytes()
    except OSError:
        return None
    return decode_worker_status(data, worker_id)


def write_meta(run_dir: Path, meta: WorkerMeta) -> None:
    """Persist immutable worker metadata atomically."""
    atomic_write_text(run_dir / "meta.json", encode_struct(meta).decode("utf-8"))


def read_meta(run_dir: Path) -> WorkerMeta | None:
    """Read immutable worker metadata from its run directory."""
    try:
        data = (run_dir / "meta.json").read_bytes()
    except OSError:
        return None
    return decode_worker_meta(data)


def worker_run_dir(worker_id: str) -> Path:
    """Return the run directory for a worker id."""
    return home() / "runs" / worker_id


def valid_worker_id(value: str) -> bool:
    """Return whether a worker id is syntactically valid."""
    return NAME_PATTERN.fullmatch(value) is not None


def worker_exists(worker_id: str) -> bool:
    """Return whether a valid worker id has metadata on disk."""
    return (
        valid_worker_id(worker_id)
        and (worker_run_dir(worker_id) / "meta.json").is_file()
    )


def worker_dir_taken(worker_id: str) -> bool:
    """Return whether a valid worker id already owns a run directory."""
    return valid_worker_id(worker_id) and worker_run_dir(worker_id).exists()


def inbox_file(run_dir: Path, kind: str, extension: str, text: str = "") -> Path:
    """Write one unique inbox file and return its path."""
    inbox = run_dir / "inbox"
    inbox.mkdir(parents=True, exist_ok=True)
    path = inbox / f"{time.time_ns()}-{kind}.{extension}"
    atomic_write_text(path, text)
    return path


def read_prompt_argument(args: Args) -> str | None:
    """Read prompt text from the command-line arguments."""
    if args.prompt is not None:
        return args.prompt
    if args.prompt_file is None:
        return None
    try:
        if args.prompt_file == "-":
            return sys.stdin.read()
        return Path(args.prompt_file).read_text(encoding="utf-8")
    except OSError, UnicodeError:
        return None


def worker_ids() -> list[str]:
    """List persisted worker ids in sorted order."""
    runs = home() / "runs"
    if not runs.is_dir():
        return []
    return sorted(
        path.name
        for path in runs.iterdir()
        if path.is_dir() and (path / "meta.json").is_file()
    )


def load_worker_status(worker_id: str) -> tuple[WorkerMeta, WorkerStatus] | None:
    """Load worker metadata and status together."""
    run_dir = worker_run_dir(worker_id)
    meta = read_meta(run_dir)
    status = read_status(run_dir, worker_id)
    if meta is None or status is None:
        return None
    return meta, status


def load_status_only(worker_id: str) -> WorkerStatus | None:
    """Load only worker status."""
    loaded = load_worker_status(worker_id)
    return None if loaded is None else loaded[1]


def computed_state(status: WorkerStatus) -> str:
    """Return the externally visible worker state."""
    return status.state


def public_status(meta: WorkerMeta, status: WorkerStatus) -> StatusRecord:
    """Project persisted state into a compact public status record."""
    now = time.time()
    return StatusRecord(
        id=status.worker_id,
        state=computed_state(status),
        session_id=status.session_id,
        runner_pid=status.runner_pid,
        runner_start=status.runner_start,
        turns=status.turns,
        last_event_at=status.last_event_at,
        last_tool=status.last_tool,
        tokens=status.tokens,
        stop_reason=status.stop_reason,
        error=status.error,
        park_until=status.park_until,
        model_config=status.model_config,
        updated_at=status.updated_at,
        owner=status.owner,
        devin=status.devin,
        pending_prompts=len(status.resume_prompts),
        subagents=list(status.subagents),
        effort=status.effort,
        cwd=meta.cwd,
        age=now - meta.created_at,
        idle_for=(None if status.last_event_at is None else now - status.last_event_at),
        access=status.access,
        talk=status.talk,
        group=status.group,
        allow_spawn=status.allow_spawn,
        depth=status.depth,
    )


def status_for_id(worker_id: str) -> StatusRecord | None:
    """Load and project one worker status."""
    loaded = load_worker_status(worker_id)
    if loaded is None:
        return None
    meta, status = loaded
    return public_status(meta, status)


def prompt_text_from_params(params: JsonObject | None) -> str | None:
    """Extract concatenated text parts from ACP prompt params."""
    if params is None:
        return None
    parts_value = as_list(params.get("prompt"))
    if parts_value is None:
        return None
    parts: list[str] = []
    for part_value in parts_value:
        part = as_object(part_value)
        if part is None or part.get("type") != "text":
            continue
        text = as_str(part.get("text"))
        if text is not None:
            parts.append(text)
    if not parts:
        return None
    return "".join(parts)


def jsonl_objects(path: Path) -> list[JsonObject]:
    """Read object-shaped lines from a JSON-lines file."""
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError, UnicodeError:
        return []
    return [value for line in lines if (value := parse_json_object(line)) is not None]


def unfinished_prompts_from_events(run_dir: Path) -> list[str]:
    """Reconstruct prompts whose responses never arrived in events.jsonl."""
    active_ids: dict[int, str] = {}
    active_prompts: list[str] = []
    for event in jsonl_objects(run_dir / "events.jsonl"):
        message = as_object(event.get("msg"))
        if message is None:
            continue
        direction = as_str(event.get("dir"))
        method = as_str(message.get("method"))
        if direction == "out" and method == "session/prompt":
            request_id = as_int(message.get("id"))
            params = as_object(message.get("params"))
            text = prompt_text_from_params(params)
            if request_id is not None and text is not None:
                clean = clean_observed_prompt(text)
                active_ids[request_id] = clean
                active_prompts.append(clean)
            continue
        if direction != "in" or method is not None:
            continue
        response_id = as_int(message.get("id"))
        if response_id is None or response_id not in active_ids:
            continue
        text = active_ids.pop(response_id)
        with suppress(ValueError):
            active_prompts.remove(text)
        if not active_ids:
            active_prompts.clear()
    return list(active_prompts)


def inbox_prompt_files(run_dir: Path) -> list[Path]:
    """List prompt files in inbox order."""
    inbox = run_dir / "inbox"
    try:
        return sorted(
            path for path in inbox.iterdir() if path.name.endswith("-prompt.md")
        )
    except OSError:
        return []


def inbox_prompts(run_dir: Path, *, remove: bool) -> list[str]:
    """Read inbox prompts, optionally consuming their files."""
    prompts: list[str] = []
    for path in inbox_prompt_files(run_dir):
        try:
            text = path.read_text(encoding="utf-8")
        except OSError, UnicodeError:
            text = ""
        if text:
            prompts.append(text)
        if remove:
            with suppress(OSError):
                path.unlink()
    return prompts


def read_turns(worker_id: str) -> list[TurnData]:
    """Read all valid finished-turn records for a worker."""
    path = worker_run_dir(worker_id) / "turns.jsonl"
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError, UnicodeError:
        return []
    return [turn for line in lines if (turn := decode_turn(line)) is not None]


def read_last_turn(worker_id: str) -> TurnData | None:
    """Read the newest valid finished-turn record for a worker."""
    path = worker_run_dir(worker_id) / "turns.jsonl"
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError, UnicodeError:
        return None
    for line in reversed(lines):
        if value := decode_turn(line):
            return value
    return None


def queued_items(run_dir: Path) -> list[InboxItem]:
    """Describe queued inbox files for inspection."""
    inbox = run_dir / "inbox"
    items: list[InboxItem] = []
    try:
        files = sorted(path for path in inbox.iterdir() if path.is_file())
    except OSError:
        return items
    for path in files:
        stem = path.name.rsplit(".", 1)[0]
        kind = stem.split("-", 1)[1] if "-" in stem else stem
        preview = ""
        if path.suffix in {".md", ".ctl"}:
            try:
                preview = path.read_text(encoding="utf-8")[:120]
            except OSError, UnicodeError:
                preview = ""
        items.append(InboxItem(kind=kind, name=path.name, preview=preview))
    return items


def clean_observed_prompt(text: str) -> str:
    """Remove the devinctl headless prefix from an observed prompt."""
    if not text.startswith(HEADLESS_PREFIX):
        return text
    rest = text.removeprefix(HEADLESS_PREFIX)
    if rest.startswith("\nAccess:"):
        _prefix, separator, remainder = rest.partition("\n\n")
        if separator:
            return remainder
    return rest.lstrip("\n")
