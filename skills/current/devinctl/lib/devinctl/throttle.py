# Copyright (c) 2026
"""Adaptive worker concurrency state and AIMD throttle operations."""

import os
import time
from contextlib import suppress
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from pathlib import Path


from devinctl.constants import THROTTLE_LOCK_STALE
from devinctl.jsonutil import atomic_write_text
from devinctl.procs import active_slot_count
from devinctl.records import (
    ThrottleInfo,
    ThrottleState,
    decode_throttle_state,
    encode_struct,
)
from devinctl.store import home, max_active, throttle_windows


def default_throttle() -> ThrottleState:
    """Create the unconstrained throttle state for the configured ceiling."""
    ceiling = max_active()
    return ThrottleState(
        limit=ceiling,
        ceiling=ceiling,
        last_decrease_at=0.0,
        last_increase_at=0.0,
    )


def normalize_throttle(state: ThrottleState) -> ThrottleState:
    """Clamp a persisted throttle state to the configured ceiling."""
    configured_ceiling = max_active()
    ceiling = state.ceiling if state.ceiling > 0 else configured_ceiling
    if ceiling != configured_ceiling:
        ceiling = configured_ceiling
    limit = state.limit if state.limit > 0 else ceiling
    return ThrottleState(
        limit=min(limit, ceiling),
        ceiling=ceiling,
        last_decrease_at=state.last_decrease_at,
        last_increase_at=state.last_increase_at,
    )


def read_throttle() -> ThrottleState:
    """Read and normalize adaptive throttle state."""
    try:
        data = (home() / "throttle.json").read_bytes()
    except OSError:
        return default_throttle()
    decoded = decode_throttle_state(data)
    if decoded is None:
        return default_throttle()
    return normalize_throttle(decoded)


def write_throttle(state: ThrottleState) -> None:
    """Persist adaptive throttle state atomically."""
    atomic_write_text(home() / "throttle.json", encode_struct(state).decode("utf-8"))


def throttle_lock_path() -> Path:
    """Return the adaptive throttle lock path."""
    return home() / "throttle.lock"


def acquire_throttle_lock() -> Path | None:
    """Acquire the cross-process throttle lock."""
    path = throttle_lock_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + 2.0
    while time.monotonic() < deadline:
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            try:
                age = time.time() - path.stat().st_mtime
            except OSError:
                age = 0.0
            if age > THROTTLE_LOCK_STALE:
                with suppress(OSError):
                    path.unlink()
                continue
            time.sleep(0.02)
            continue
        except OSError:
            return None
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            _ = handle.write(str(os.getpid()))
        return path
    return None


def release_throttle_lock(path: Path | None) -> None:
    """Release the cross-process throttle lock."""
    if path is None:
        return
    with suppress(OSError):
        path.unlink()


def throttle_info() -> ThrottleInfo:
    """Project throttle state plus the live slot count."""
    state = read_throttle()
    return ThrottleInfo(
        limit=state.limit,
        ceiling=state.ceiling,
        active=active_slot_count(),
    )


def decreased_limit(limit: int, active: int) -> int:
    """Compute the multiplicative decrease for one rate-limit signal."""
    return max(1, min(limit, max(1, active)) // 2)


def increased_limit(limit: int, ceiling: int) -> int:
    """Compute the additive increase after one successful turn."""
    return min(ceiling, limit + 1)


def decrease_throttle() -> None:
    """Apply a windowed multiplicative throttle decrease."""
    lock = acquire_throttle_lock()
    if lock is None:
        return
    try:
        state = read_throttle()
        now = time.time()
        decrease_window, _increase_window = throttle_windows()
        if now - state.last_decrease_at < decrease_window:
            return
        write_throttle(
            ThrottleState(
                limit=decreased_limit(state.limit, active_slot_count()),
                ceiling=state.ceiling,
                last_decrease_at=now,
                last_increase_at=state.last_increase_at,
            )
        )
    finally:
        release_throttle_lock(lock)


def increase_throttle() -> None:
    """Apply a windowed additive throttle increase."""
    lock = acquire_throttle_lock()
    if lock is None:
        return
    try:
        state = read_throttle()
        now = time.time()
        _decrease_window, increase_window = throttle_windows()
        if now - state.last_decrease_at < increase_window:
            return
        if state.last_increase_at and now - state.last_increase_at < increase_window:
            return
        write_throttle(
            ThrottleState(
                limit=increased_limit(state.limit, state.ceiling),
                ceiling=state.ceiling,
                last_decrease_at=state.last_decrease_at,
                last_increase_at=now,
            )
        )
    finally:
        release_throttle_lock(lock)
