# Copyright (c) 2026
"""Process identity, ownership, reaping, and worker spawn operations."""

import ctypes
import ctypes.wintypes
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from contextlib import suppress
from pathlib import Path
from typing import TYPE_CHECKING, cast

if TYPE_CHECKING:
    from collections.abc import Callable

from devinctl.constants import (
    LINUX_STAT_START_INDEX,
    LIVE_STATES,
    MAX_WORKER_SPAWN_DEPTH,
    OWNER_FALLBACK_NAMES,
    PROCESS_QUERY_LIMITED_INFORMATION,
    REAPER_SIGKILL_DELAY_SECONDS,
    RUNNER_START_GRACE_SECONDS,
    STILL_ACTIVE,
)
from devinctl.records import (
    OwnerInfo,
    WorkerMeta,
    WorkerPolicy,
    WorkerRecord,
    WorkerStatus,
)
from devinctl.store import (
    devin_command,
    home,
    inbox_file,
    inbox_prompts,
    initial_status,
    load_status_only,
    load_worker_status,
    read_meta,
    read_status,
    unfinished_prompts_from_events,
    valid_worker_id,
    worker_dir_taken,
    worker_run_dir,
    write_meta,
    write_status,
)

DEVIN_MISSING = "devin"


def posix_pid_alive(pid: int) -> bool:
    """Return whether a POSIX process id currently exists."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def windows_pid_alive(pid: int) -> bool:
    """Return whether a Windows process id currently exists."""
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    open_process = cast("Callable[[int, int, int], int]", kernel32.OpenProcess)
    get_exit_code = cast("Callable[[int, object], int]", kernel32.GetExitCodeProcess)
    close_handle = cast("Callable[[int], int]", kernel32.CloseHandle)
    handle = open_process(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
    if not handle:
        return False
    exit_code = ctypes.wintypes.DWORD()
    ok = get_exit_code(handle, ctypes.byref(exit_code))
    _ = close_handle(handle)
    return bool(ok) and exit_code.value == STILL_ACTIVE


def pid_alive(pid: int | None) -> bool:
    """Return whether a process id currently exists."""
    if pid is None or pid <= 0:
        return False
    if os.name == "nt":
        return windows_pid_alive(pid)
    return posix_pid_alive(pid)


def linux_process_start(pid: int) -> str | None:
    """Read a Linux process start token from procfs."""
    path = Path("/proc") / str(pid) / "stat"
    try:
        text = path.read_text(encoding="utf-8")
    except OSError, UnicodeError:
        return None
    _before, separator, rest = text.rpartition(")")
    if not separator:
        return None
    fields = rest.strip().split()
    if len(fields) <= LINUX_STAT_START_INDEX:
        return None
    return fields[LINUX_STAT_START_INDEX]


def ps_command() -> str | None:
    """Resolve the full path of the ps executable."""
    return shutil.which("ps")


def ps_value(pid: int, expression: str) -> str | None:
    """Read one process attribute with ps."""
    executable = ps_command()
    if executable is None:
        return None
    try:
        completed = subprocess.run(
            [executable, "-o", f"{expression}=", "-p", str(pid)],
            check=False,
            capture_output=True,
            text=True,
            timeout=2,
        )
    except OSError, subprocess.TimeoutExpired:
        return None
    if completed.returncode != 0:
        return None
    value = completed.stdout.strip()
    return value or None


def process_start(pid: int) -> str:
    """Return a platform-specific process start identity token."""
    if sys.platform.startswith("linux"):
        return linux_process_start(pid) or ""
    if sys.platform == "darwin":
        return ps_value(pid, "lstart") or ""
    if os.name == "nt":
        return str(pid)
    return ps_value(pid, "lstart") or ""


def process_name(pid: int) -> str:
    """Return a process executable name."""
    if sys.platform.startswith("linux"):
        path = Path("/proc") / str(pid) / "comm"
        try:
            name = path.read_text(encoding="utf-8").strip()
        except OSError, UnicodeError:
            name = ""
        if name:
            return name
    return ps_value(pid, "comm") or "unknown"


def normalized_process_name(name: str) -> str:
    """Normalize launcher and wrapper executable names."""
    base = Path(name).name.lower().removesuffix(".exe")
    base = base.removeprefix(".").removesuffix("-wrapped")
    if base.startswith("python"):
        return "python"
    return base


def owner_excluded(name: str) -> bool:
    """Return whether a process name is a disposable launcher."""
    return normalized_process_name(name) in OWNER_FALLBACK_NAMES or bool(
        re.fullmatch(r"python(\d+(\.\d+)*)?", normalized_process_name(name))
    )


def posix_owner_candidate() -> int:
    """Walk up the POSIX parent chain to find the real harness process."""
    executable = ps_command()
    if executable is None:
        return os.getppid()
    current = os.getppid()
    fallback = current
    seen: set[int] = set()
    while current > 1 and current not in seen:
        seen.add(current)
        completed = subprocess.run(
            [executable, "-o", "ppid=,comm=", "-p", str(current)],
            check=False,
            capture_output=True,
            text=True,
            timeout=2,
        )
        if completed.returncode != 0:
            break
        line = completed.stdout.strip()
        if not line:
            break
        parts = line.split(None, 1)
        try:
            parent = int(parts[0])
        except IndexError, ValueError:
            break
        name = parts[1].strip() if len(parts) > 1 else process_name(current)
        if not owner_excluded(name):
            return current
        current = parent
    return fallback


def current_owner() -> OwnerInfo:
    """Identify the harness process that owns newly launched workers."""
    configured = os.environ.get("DEVINCTL_OWNER_PID")
    pid = os.getppid()
    if configured:
        try:
            pid = int(configured)
        except ValueError:
            pid = os.getppid()
    elif os.name != "nt":
        try:
            pid = posix_owner_candidate()
        except OSError, subprocess.TimeoutExpired:
            pid = os.getppid()
    return OwnerInfo(pid=pid, start=process_start(pid), name=process_name(pid))


def same_process(pid: int, start: str) -> bool:
    """Return whether a pid still represents the recorded process instance."""
    if not pid_alive(pid):
        return False
    if not start:
        return True
    return process_start(pid) == start


def owner_alive(owner: OwnerInfo | None) -> bool:
    """Return whether a recorded owner process is still alive."""
    if owner is None:
        return True
    return same_process(owner.pid, owner.start)


def slot_pid(path: Path) -> int | None:
    """Read the runner pid from a concurrency slot file."""
    try:
        content = path.read_text(encoding="utf-8")
    except OSError, UnicodeError:
        return None
    parts = content.split()
    if not parts:
        return None
    try:
        return int(parts[0])
    except ValueError:
        return None


def active_slot_count() -> int:
    """Count concurrency slots owned by live runner processes."""
    slots = home() / "slots"
    if not slots.is_dir():
        return 0
    return sum(
        1
        for path in slots.glob("*.lock")
        if (pid := slot_pid(path)) is not None and pid_alive(pid)
    )


def terminate_pid(pid: int) -> None:
    """Terminate a process, escalating to SIGKILL after a short grace period."""
    if not pid_alive(pid):
        return
    with suppress(OSError):
        os.kill(pid, signal.SIGTERM)
    deadline = time.monotonic() + REAPER_SIGKILL_DELAY_SECONDS
    while time.monotonic() < deadline:
        if not pid_alive(pid):
            return
        time.sleep(0.05)
    if not pid_alive(pid):
        return
    kill_signal = getattr(signal, "SIGKILL", signal.SIGTERM)
    with suppress(OSError):
        os.kill(pid, kill_signal)


def runner_starting(status: WorkerStatus) -> bool:
    """Return whether a runner is inside its startup grace period."""
    return (
        status.runner_pid is None
        and time.time() - status.updated_at < RUNNER_START_GRACE_SECONDS
    )


def suspend_dead_worker(run_dir: Path, status: WorkerStatus, error: str) -> None:
    """Suspend a worker whose runner disappeared and preserve unfinished prompts."""
    prompts = unfinished_prompts_from_events(run_dir)
    prompts.extend(inbox_prompts(run_dir, remove=True))
    status.resume_prompts = [*status.resume_prompts, *prompts]
    status.state = "suspended"
    status.error = error
    with suppress(OSError):
        write_status(run_dir, status)


def reap_worker(run_dir: Path) -> None:
    """Reconcile one run directory with the live process table."""
    meta = read_meta(run_dir)
    if meta is None:
        return
    status = read_status(run_dir, meta.worker_id)
    if status is None:
        return
    if status.runner_pid is None:
        if runner_starting(status):
            return
        runner_matches = False
    else:
        runner_matches = same_process(status.runner_pid, status.runner_start or "")
    if not runner_matches:
        devin = status.devin
        if devin is not None and same_process(devin.pid, devin.start):
            terminate_pid(devin.pid)
        if status.state in LIVE_STATES:
            suspend_dead_worker(run_dir, status, "runner exited")


def reap_slots() -> None:
    """Remove concurrency slots whose runner process is gone."""
    slots = home() / "slots"
    if not slots.is_dir():
        return
    for path in slots.glob("*.lock"):
        pid = slot_pid(path)
        if pid is None or not pid_alive(pid):
            with suppress(OSError):
                path.unlink()


def reap_workers() -> None:
    """Reconcile all workers and concurrency slots with live processes."""
    runs = home() / "runs"
    if runs.is_dir():
        for run_dir in runs.iterdir():
            if run_dir.is_dir():
                with suppress(OSError):
                    reap_worker(run_dir)
    reap_slots()


def cli_entrypoint() -> Path:
    """Return the public cli.py path used to spawn runner subprocesses."""
    return Path(sys.argv[0]).resolve()


def spawn_runner(worker_id: str) -> bool:
    """Spawn the runner subprocess for one worker."""
    command = devin_command()
    if command is None:
        return False
    run_dir = worker_run_dir(worker_id)
    log_path = run_dir / "runner.log"
    run_dir.mkdir(parents=True, exist_ok=True)
    arguments = [sys.executable, str(cli_entrypoint()), "_runner", worker_id]
    with log_path.open("ab") as log:
        if os.name == "nt":
            flags = (
                subprocess.DETACHED_PROCESS
                | subprocess.CREATE_NEW_PROCESS_GROUP
                | subprocess.CREATE_NO_WINDOW
            )
            _ = subprocess.Popen(
                arguments,
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=subprocess.STDOUT,
                creationflags=flags,
            )
        else:
            _ = subprocess.Popen(
                arguments,
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )
    return True


def create_worker(
    meta: WorkerMeta,
    prompt: str,
    policy: WorkerPolicy,
) -> WorkerRecord:
    """Create worker state, queue its first prompt, and spawn its runner."""
    run_dir = worker_run_dir(meta.worker_id)
    run_dir.mkdir(parents=True, exist_ok=False)
    (run_dir / "inbox").mkdir()
    write_meta(run_dir, meta)
    status = initial_status(meta.worker_id, meta.effort)
    status.owner = current_owner()
    status.access = policy.access
    status.talk = policy.talk
    status.group = policy.group
    status.allow_spawn = policy.allow_spawn
    status.depth = policy.depth
    write_status(run_dir, status)
    _ = inbox_file(run_dir, "prompt", "md", prompt)
    if not spawn_runner(meta.worker_id):
        raise FileNotFoundError(DEVIN_MISSING)
    return WorkerRecord(
        id=meta.worker_id,
        effort=meta.effort,
        model=meta.model,
        directory=str(run_dir),
    )


def planned_ids(name: str | None, efforts: list[str]) -> list[str] | None:
    """Plan explicit worker ids for a fan-out."""
    if name is None:
        return []
    if not valid_worker_id(name):
        return None
    ids = [name] if len(efforts) == 1 else [f"{name}-{effort}" for effort in efforts]
    if len(set(ids)) != len(ids):
        return None
    for worker_id in ids:
        if not valid_worker_id(worker_id) or worker_dir_taken(worker_id):
            return None
    return ids


def automatic_id(effort: str) -> str:
    """Allocate a random worker id for one effort."""
    for _attempt in range(100):
        worker_id = f"{effort}-{os.urandom(3).hex()}"
        if not worker_dir_taken(worker_id):
            return worker_id
    msg = "could not allocate a worker id"
    raise RuntimeError(msg)


def caller_worker_id() -> str | None:
    """Return the worker id of the calling worker, when invoked inside one."""
    value = os.environ.get("DEVINCTL_WORKER_ID")
    return value or None


def worker_depth() -> int:
    """Return the configured nested-worker depth."""
    configured = os.environ.get("DEVINCTL_DEPTH")
    if configured is None:
        return 0
    try:
        return max(0, int(configured))
    except ValueError:
        return 0


def run_forbidden_from_worker() -> str | None:
    """Return why the calling worker may not spawn another worker."""
    caller = caller_worker_id()
    if caller is None:
        return None
    status = load_status_only(caller)
    if status is None or not status.allow_spawn:
        return "workers may not spawn workers"
    if status.depth + 1 > MAX_WORKER_SPAWN_DEPTH:
        return "worker spawn depth would exceed 2"
    return None


def bind_worker_owner(worker_id: str) -> bool:
    """Bind a worker to the current harness process."""
    run_dir = worker_run_dir(worker_id)
    loaded = load_worker_status(worker_id)
    if loaded is None:
        return False
    _meta, status = loaded
    status.owner = current_owner()
    try:
        write_status(run_dir, status)
    except OSError:
        return False
    return True
