"""Find every model table on a page, including rows stored as Flight references."""

import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, final

from .contracts import is_object_list, is_str_dict
from .evidence import numeric_scalar

if TYPE_CHECKING:
    from collections.abc import Iterator

type Frames = list[tuple[str, object]]

_REFERENCE = re.compile(r"\$([0-9a-f]+)((?::[^:]+)+)")
_ELEMENT_PARTS = {"type": 1, "key": 2, "props": 3}
_ELEMENT_LENGTH = 4
_MAX_REFERENCE_DEPTH = 32
_MODEL_KEYS = (
    "slug",
    "contestantSlug",
    "displayLabel",
    "model",
    "model_slug",
    "model_name",
)
_MODEL_LISTS = frozenset({"models", "initialModels", "contestants", "benchmarkRows"})
# Identity, size, price, cost, token, timing, interval, and layout numbers.
_CONTEXT_FIELD = re.compile(
    r"""
    (?:^|\.)(?:
        effort | creator | release | parameters | activeParams | contextWindowTokens
        | price\w* | \w*[cC]ost\w* | cache\w* | \w*[tT]oken\w* | evalComputeProxy
        | cis | ci | \w*Intervals? | \w*95ci | time\w* | \w*Time\w* | \w*Turns\w*
        | turns\w* | \w*AttemptCount | attemptCount | (?:task|eval|indexComponent)Count
        | count | total | offset | limit | width | height | size
        | position | number | x | y
    )(?:$|[.\[])
    """,
    re.VERBOSE,
)


@dataclass(frozen=True, slots=True)
class EvaluationTable:
    """One list of named rows with numbers, in page order."""

    path: str
    rows: list[dict[str, object]]
    unreadable_rows: int
    fields: tuple[str, ...]
    is_model_table: bool


def is_metric_field(path: str) -> bool:
    """Tell a result field from identity, cost, token, timing, and layout numbers."""
    return _CONTEXT_FIELD.search(path) is None


def numeric_fields(value: object, prefix: str = "") -> Iterator[str]:
    """Yield dotted paths of numeric leaves; list items share a ``[]`` segment."""
    if numeric_scalar(value):
        yield prefix
    elif is_str_dict(value):
        for key, child in value.items():
            yield from numeric_fields(child, f"{prefix}.{key}" if prefix else key)
    elif is_object_list(value):
        for child in value:
            yield from numeric_fields(child, f"{prefix}[]")


@final
class _References:
    """Resolve ``$frame:path`` strings, leaving unresolvable ones unchanged."""

    def __init__(self, frames: Frames) -> None:
        self._frames = dict(frames)

    def resolve(self, value: object, depth: int = 0) -> object:
        match = _REFERENCE.fullmatch(value) if isinstance(value, str) else None
        if match is None:
            return value
        if depth >= _MAX_REFERENCE_DEPTH or match[1] not in self._frames:
            return value
        node = self._frames[match[1]]
        for part in match[2][1:].split(":"):
            node = self.resolve(node, depth + 1)
            if is_str_dict(node) and part in node:
                node = node[part]
            elif is_object_list(node):
                index = _list_index(node, part)
                if index is None:
                    return value
                node = node[index]
            else:
                return value
        return self.resolve(node, depth + 1)

    def expand(self, value: object, depth: int = 0) -> object:
        """Replace references inside a row."""
        resolved = self.resolve(value)
        if depth >= _MAX_REFERENCE_DEPTH:
            return resolved
        if is_str_dict(resolved):
            return {k: self.expand(v, depth + 1) for k, v in resolved.items()}
        if is_object_list(resolved):
            return [self.expand(item, depth + 1) for item in resolved]
        return resolved


def _list_index(node: list[object], part: str) -> int | None:
    if len(node) >= _ELEMENT_LENGTH and node[0] == "$" and part in _ELEMENT_PARTS:
        return _ELEMENT_PARTS[part]
    index = int(part) if part.isdecimal() else -1
    return index if 0 <= index < len(node) else None


def _has_text(row: dict[str, object], keys: tuple[str, ...]) -> bool:
    return any(isinstance(row.get(key), str) and bool(row[key]) for key in keys)


def _read_table(
    node: list[object], path: str, references: _References
) -> EvaluationTable | None:
    resolved = [references.resolve(item) for item in node]
    rows = [
        row
        for item in resolved
        if is_str_dict(item) and _has_text(item, (*_MODEL_KEYS, "name"))
        if is_str_dict(row := references.expand(item))
    ]
    fields = tuple(sorted({field for row in rows for field in numeric_fields(row)}))
    if not fields:
        return None
    return EvaluationTable(
        path=path,
        rows=rows,
        unreadable_rows=len(node) - len(rows),
        fields=fields,
        is_model_table=any(is_metric_field(field) for field in fields)
        and (
            path.rsplit(".", 1)[-1] in _MODEL_LISTS
            or all(_has_text(row, _MODEL_KEYS) for row in rows)
        ),
    )


def extract_evaluation_tables(frames: Frames) -> list[EvaluationTable]:
    """Return every table on the page. Lists inside a row stay in that row."""
    references = _References(frames)
    tables: list[EvaluationTable] = []

    def scan(node: object, path: str) -> None:
        if is_str_dict(node):
            for key, value in node.items():
                scan(value, f"{path}.{key}")
        elif is_object_list(node):
            is_element = bool(node) and node[0] == "$"
            table = None if is_element else _read_table(node, path, references)
            if table is not None:
                if all(table.rows != known.rows for known in tables):
                    tables.append(table)
                return
            for index, item in enumerate(node):
                scan(item, f"{path}[{index}]")

    for frame_id, frame in frames:
        scan(frame, frame_id)
    return tables


def largest_model_table(tables: list[EvaluationTable]) -> int | None:
    """Return the index of the largest model table; the first one wins a tie."""
    indexes = [index for index, table in enumerate(tables) if table.is_model_table]
    return max(indexes, key=lambda index: len(tables[index].rows), default=None)
