# Copyright (c) 2026
"""JSON boundary narrowing and file helpers for devinctl."""

import json
import os
import tempfile
from contextlib import suppress
from pathlib import Path
from typing import cast

type JsonObject = dict[str, object]


def as_object(value: object) -> JsonObject | None:
    """Narrow a value to a JSON object."""
    if isinstance(value, dict):
        return cast("JsonObject", value)
    return None


def as_list(value: object) -> list[object] | None:
    """Narrow a value to a JSON list."""
    if isinstance(value, list):
        return cast("list[object]", value)
    return None


def as_str(value: object) -> str | None:
    """Narrow a value to a string."""
    return value if isinstance(value, str) else None


def as_int(value: object) -> int | None:
    """Narrow a value to an integer."""
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return None


def as_float(value: object) -> float | None:
    """Narrow a value to a float."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    return None


def as_bool(value: object) -> bool | None:
    """Narrow a value to a boolean."""
    return value if isinstance(value, bool) else None


def parse_json_object(text: str) -> JsonObject | None:
    """Parse one JSON object line."""
    try:
        value = cast("object", json.loads(text))
    except json.JSONDecodeError:
        return None
    return as_object(value)


def read_json_object(path: Path) -> JsonObject | None:
    """Read a JSON object file."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError, UnicodeError:
        return None
    return parse_json_object(text)


def atomic_write_text(path: Path, text: str) -> None:
    """Write text atomically."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(
        dir=path.parent, prefix=f".{path.name}.", suffix=".tmp"
    )
    temporary_path = Path(temporary)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            _ = handle.write(text)
        _ = temporary_path.replace(path)
    except OSError:
        with suppress(OSError):
            temporary_path.unlink()
        raise


def write_json_atomic(path: Path, value: object) -> None:
    """Write a JSON object atomically."""
    atomic_write_text(path, json.dumps(value, separators=(",", ":")) + "\n")


def append_jsonl(path: Path, value: object) -> None:
    """Append one JSON object line."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        _ = handle.write(json.dumps(value, separators=(",", ":")) + "\n")
