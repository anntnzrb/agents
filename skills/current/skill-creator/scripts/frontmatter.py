# Copyright (c) 2026
"""Read skill frontmatter with structured errors for validation and lint."""

import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, TypeIs, cast

import yaml

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

DELIMITER = "---"
_BOOL_TAG = "tag:yaml.org,2002:bool"
_STR_TAG = "tag:yaml.org,2002:str"


class _Yaml12Loader(yaml.SafeLoader):
    """Safe loader with YAML 1.2 booleans: only true and false.

    PyYAML follows YAML 1.1 and reads yes, no, on, and off as booleans; the
    serde-based harness loaders read them as strings.
    """


_RESOLVERS = cast(
    "dict[str | None, list[tuple[str, re.Pattern[str]]]]",
    yaml.SafeLoader.yaml_implicit_resolvers,
)
_Yaml12Loader.yaml_implicit_resolvers = {
    first: [(tag, regex) for tag, regex in resolvers if tag != _BOOL_TAG]
    for first, resolvers in _RESOLVERS.items()
}
_add_resolver = cast(
    "Callable[[str, re.Pattern[str], list[str]], None]",
    _Yaml12Loader.add_implicit_resolver,
)
_add_resolver(
    _BOOL_TAG, re.compile(r"^(?:true|True|TRUE|false|False|FALSE)$"), list("tTfF")
)


@dataclass(frozen=True, slots=True)
class Frontmatter:
    """Parsed metadata, source lines, and caller-renderable failure details."""

    lines: tuple[str, ...] = ()
    metadata: dict[str, object] | None = None
    error: str | None = None
    yaml_error: bool = False


def _is_metadata(value: object) -> TypeIs[dict[str, object]]:
    """Return whether every mapping key, nested ones included, is a string."""
    if not isinstance(value, dict):
        return False
    items = cast("dict[object, object]", value).items()
    return all(
        isinstance(key, str) and (_is_metadata(item) or not isinstance(item, dict))
        for key, item in items
    )


def _line(node: object) -> int:
    # Marks count from 0 inside the block; the block starts on file line 2.
    return cast("yaml.Mark", cast("yaml.Node", node).start_mark).line + 2


def _token_problem(source: str) -> str | None:
    """Reject YAML features harness parsers resolve differently.

    Anchors, aliases, explicit tags, and merge keys can alias, retype, or
    silently replace fields; plain frontmatter never needs them.
    """
    scan = cast("Callable[..., Iterable[object]]", yaml.scan)
    for token in scan(source, Loader=_Yaml12Loader):
        if isinstance(token, (yaml.AnchorToken, yaml.AliasToken, yaml.TagToken)):
            return f"anchors, aliases, and tags are not allowed at line {_line(token)}"
    return None


def _key_problem(node: object) -> str | None:
    """Return the first non-string, merge, or repeated mapping key, if any.

    Harness YAML parsers disagree on duplicates: some keep the last value,
    others fail. Rejecting them keeps every harness on the same trigger.
    """
    if isinstance(node, yaml.SequenceNode):
        items = cast("list[yaml.Node]", node.value)
        return next(filter(None, map(_key_problem, items)), None)
    if not isinstance(node, yaml.MappingNode):
        return None
    seen: set[str] = set()
    pairs = cast("list[tuple[yaml.Node, yaml.Node]]", node.value)
    for key_node, value_node in pairs:
        key = str(cast("object", key_node.value))
        if key_node.tag != _STR_TAG:
            return f"non-string key {key!r} at line {_line(key_node)}"
        if key in seen:
            return f"duplicate key {key!r} at line {_line(key_node)}"
        seen.add(key)
        if nested := _key_problem(value_node):
            return nested
    return None


def read_frontmatter(text: str) -> Frontmatter:
    """Extract delimiters once and parse YAML without choosing caller output.

    Both delimiters are lines holding exactly ``---``.
    """
    all_lines = text.split("\n")
    if all_lines[0] != DELIMITER:
        return Frontmatter(error="No YAML frontmatter found")
    try:
        end = all_lines.index(DELIMITER, 1)
    except ValueError:
        return Frontmatter(error="Invalid frontmatter format: no closing '---' line")
    lines = tuple(all_lines[1:end])
    source = "\n".join(lines)
    load = cast("Callable[..., object]", yaml.load)
    compose = cast("Callable[..., object]", yaml.compose)
    raw: object = None
    try:
        problem = _token_problem(source) or _key_problem(
            compose(source, Loader=_Yaml12Loader)
        )
        raw = None if problem else load(source, Loader=_Yaml12Loader)
    # The constructor raises plain ValueError for values such as impossible dates.
    except (yaml.YAMLError, ValueError) as exc:
        problem = str(exc)
    if problem:
        return Frontmatter(
            lines=lines,
            error=f"Invalid YAML in frontmatter: {problem}",
            yaml_error=True,
        )
    if _is_metadata(raw):
        return Frontmatter(lines=lines, metadata=raw)
    return Frontmatter(lines=lines, error="Frontmatter must be a YAML dictionary")
