# Copyright (c) 2026
"""Machine-readable stdout and stderr emission helpers."""

import json
import sys
from typing import TYPE_CHECKING, cast

import msgspec

from devinctl.records import ErrorRecord, record_object

if TYPE_CHECKING:
    from devinctl.jsonutil import JsonObject


def rounded_output(value: object) -> object:
    """Round floats recursively for compact stable CLI output."""
    if isinstance(value, float):
        return round(value, 1)
    if isinstance(value, msgspec.Struct):
        return rounded_output(record_object(value))
    if isinstance(value, dict):
        mapping = cast("dict[str, object]", value)
        return {key: rounded_output(item) for key, item in mapping.items()}
    if isinstance(value, list):
        items = cast("list[object]", value)
        return [rounded_output(item) for item in items]
    return value


def write_stdout_line(text: str) -> None:
    """Write one stdout line and flush it immediately."""
    _ = sys.stdout.write(f"{text}\n")
    _ = sys.stdout.flush()


def emit(value: object) -> None:
    """Emit one compact JSON stdout record."""
    raw: object = record_object(value) if isinstance(value, msgspec.Struct) else value
    write_stdout_line(json.dumps(rounded_output(raw), separators=(",", ":")))


def write_error(message: str) -> None:
    """Write one human-readable diagnostic to stderr."""
    _ = sys.stderr.write(f"devinctl: {message}\n")


def emit_error(code: str, message: str, worker_id: str | None = None) -> None:
    """Emit a machine-readable error and its stderr diagnostic."""
    record = ErrorRecord(code=code, message=message)
    if worker_id is not None:
        record.id = worker_id
    emit(record)
    write_error(message)


def failure(
    code: str, message: str, exit_code: int, worker_id: str | None = None
) -> int:
    """Emit an error record and return the corresponding process exit code."""
    emit_error(code, message, worker_id)
    return exit_code


def typed_dict_as_object(value: object) -> JsonObject:
    """Convert a typed record or mapping into a mutable JSON object."""
    if isinstance(value, msgspec.Struct):
        return record_object(value)
    if isinstance(value, dict):
        return dict(cast("dict[str, object]", value))
    return {}


def filter_fields(record: object, fields: str | None) -> object:
    """Apply the CLI's comma-separated field filter to one record."""
    if fields is None:
        return record
    wanted = {part.strip() for part in fields.split(",") if part.strip()}
    mapping = typed_dict_as_object(record)
    return {
        key: value
        for key, value in mapping.items()
        if key in {"type", "id"} or key in wanted
    }
