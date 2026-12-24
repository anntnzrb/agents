"""Read the full variant catalog and explain which metric measures what."""

import re
from pathlib import Path
from typing import TYPE_CHECKING

from .comparison import compare_models
from .contracts import (
    as_dict,
    as_list,
    is_object_list,
    is_str_dict,
    parse_json,
)
from .evidence import numeric_scalar
from .tables import EvaluationTable, Frames, is_metric_field

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator

type Row = dict[str, object]

SITE_URL = "https://artificialanalysis.ai"
MODELS_URL = f"{SITE_URL}/models"
EVALUATIONS_URL = f"{SITE_URL}/evaluations"
_GUIDE_PATH = Path(__file__).with_name("evaluation_guide.json")
_EVALUATION_HREF = re.compile(r"/evaluations/([a-z0-9][a-z0-9-]*)")
_INDEX_TEXT = {"name": ("name", "evaluationName"), "summary": ("summary",)}
_IDENTITY_KEYS = frozenset({"effort", "release", "creator", "hosts"})


def load_guide() -> Row:
    """Load the reviewed descriptions, fields, and catalog keys."""
    return as_dict(parse_json(_GUIDE_PATH.read_text(encoding="utf-8")))


def _strings(value: object) -> list[str]:
    return [item for item in as_list(value) if isinstance(item, str)]


def _merged(*lists: object) -> list[str]:
    return list(dict.fromkeys(item for value in lists for item in _strings(value)))


def _numbers(value: object, path: str) -> Iterator[tuple[str, object]]:
    if numeric_scalar(value):
        yield path, value
    elif is_str_dict(value):
        for key, child in value.items():
            yield from _numbers(child, f"{path}.{key}")
    elif is_object_list(value):
        for index, child in enumerate(value):
            slug = child.get("slug") if is_str_dict(child) else None
            yield from _numbers(child, f"{path}.{slug or index}")


def _row_metrics(row: Row) -> dict[str, object]:
    return {
        path: number
        for key, value in row.items()
        if key not in _IDENTITY_KEYS
        for path, number in _numbers(value, key)
    }


def catalog_metric_keys(rows: list[Row]) -> set[str]:
    """Return keys that publish numbers, or that no variant publishes yet."""
    numeric = {path.split(".", 1)[0] for row in rows for path in _row_metrics(row)}
    filled = {key for row in rows for key, value in row.items() if value}
    present = {key for row in rows for key in row}
    unpublished = {
        key for key in present - filled if all(row.get(key) is None for row in rows)
    }
    return (numeric | unpublished) - _IDENTITY_KEYS


def _under(path: str, prefix: str) -> bool:
    return path == prefix or path.startswith(f"{prefix}.")


def select_metrics(
    rows: list[Row],
    selectors: list[str],
    metrics: list[str],
    *,
    usage_error_factory: type[Exception] = ValueError,
) -> Row:
    """Return each selected variant's published numbers and name the missing ones."""
    selected = compare_models(
        {
            "models": [
                {"slug": row.get("slug"), "name": row.get("name"), "raw_fields": row}
                for row in rows
            ]
        },
        Path("catalog"),
        selectors,
        usage_error_factory=usage_error_factory,
    )
    published = {row.get("slug"): _row_metrics(row) for row in rows}
    known_paths = {path for values in published.values() for path in values}
    keys = catalog_metric_keys(rows)
    for metric in metrics:
        if metric not in keys and not any(_under(p, metric) for p in known_paths):
            msg = f"Unknown catalog metric {metric!r}. Run `catalog` to list the keys"
            raise usage_error_factory(msg)
    prefixes = list(dict.fromkeys(metrics)) or sorted(keys)

    output: list[object] = []
    for model in as_list(selected["rows"]):
        variant = as_dict(model)
        values = published[variant.get("slug")]
        found: Row = {}
        missing: list[str] = []
        for prefix in prefixes:
            present = {p: v for p, v in values.items() if _under(p, prefix)}
            found |= present
            missing.extend(
                sorted(p for p in known_paths if _under(p, prefix) and p not in present)
                if present
                else [prefix]
            )
        output.append(
            {
                "slug": variant.get("slug"),
                "name": variant.get("name"),
                "release_slug": variant.get("release_slug"),
                "effort_slug": variant.get("effort_slug"),
                "effort_status": variant.get("effort_status"),
                "metrics": found,
                "missing": missing,
            }
        )
    return {
        "selections": selected["selections"],
        "counts": {
            "catalog_variants": len(rows),
            "catalog_metric_keys": len(keys),
            "returned_rows": len(output),
        },
        "rows": output,
    }


def _index_nodes(node: object) -> Iterator[tuple[str, Row]]:
    if is_str_dict(node):
        href = node.get("href")
        match = _EVALUATION_HREF.fullmatch(href) if isinstance(href, str) else None
        if match:
            yield match[1], node
        for value in node.values():
            yield from _index_nodes(value)
    elif is_object_list(node):
        for value in node:
            yield from _index_nodes(value)


def read_evaluation_index(frames: Frames) -> dict[str, Row]:
    """Read the name, summary, and keywords of every listed evaluation."""
    found: dict[str, Row] = {}
    for _, frame in frames:
        for slug, node in _index_nodes(frame):
            entry = found.setdefault(slug, {"keywords": []})
            for key, sources in _INDEX_TEXT.items():
                for source in sources:
                    text = node.get(source)
                    if isinstance(text, str) and not text.startswith("$"):
                        _ = entry.setdefault(key, text)
            entry["keywords"] = _merged(entry["keywords"], node.get("keywords"))
    return found


def unknown_fields(
    guide: Row, slug: str, tables: Iterable[EvaluationTable]
) -> list[str]:
    """Return result fields on a page that the guide does not list."""
    entry = as_dict(as_dict(guide.get("evaluations")).get(slug))
    known = [*_strings(entry.get("fields")), *_strings(guide.get("shared_fields"))]
    pattern = re.compile(
        "|".join(re.escape(field).replace(r"\*", r"[^.]+") for field in known)
    )
    return sorted(
        {
            field
            for table in tables
            if table.is_model_table
            for field in table.fields
            if is_metric_field(field) and pattern.fullmatch(field) is None
        }
    )


def _search_entry(entry: Row, terms: list[str]) -> Row | None:
    notes = as_dict(entry.get("field_notes"))
    fields = _strings(entry.get("fields"))
    text = " ".join(
        str(value)
        for value in (
            entry["slug"],
            entry["name"],
            entry["summary"],
            entry["measures"],
            entry["limits"],
            *_strings(entry.get("keywords")),
            *_strings(entry.get("catalog_keys")),
            *fields,
            *notes.values(),
        )
        if value is not None
    ).casefold()
    matched = [term for term in terms if term in text]
    if not matched:
        return None
    return {
        **entry,
        "matched_terms": matched,
        "matched_fields": [
            field
            for field in fields
            if any(
                term in f"{field} {notes.get(field, '')}".casefold() for term in matched
            )
        ],
    }


def describe_catalog(
    guide: Row,
    listed: dict[str, Row],
    metric_keys: set[str],
    *,
    search: str | None = None,
) -> Row:
    """Join the live index with the guide and report what either side lacks."""
    evaluations = as_dict(guide.get("evaluations"))
    other_keys = set(_strings(guide.get("other_catalog_keys")))
    known_keys = set(other_keys)
    entries: list[Row] = []
    for slug in sorted(set(evaluations) | set(listed)):
        reviewed = as_dict(evaluations.get(slug))
        live = listed.get(slug, {})
        keys = _strings(reviewed.get("catalog_keys"))
        known_keys.update(keys)
        entries.append(
            {
                "slug": slug,
                "url": reviewed.get("url") or f"{EVALUATIONS_URL}/{slug}",
                "name": live.get("name") or slug,
                "summary": live.get("summary"),
                "listed": slug in listed,
                "reviewed": slug in evaluations,
                "group": reviewed.get("group"),
                "measures": reviewed.get("measures"),
                "limits": reviewed.get("limits"),
                "keywords": _merged(reviewed.get("keywords"), live.get("keywords")),
                "catalog_keys": keys,
                "catalog_note": reviewed.get("catalog_note"),
                "fields": _strings(reviewed.get("fields")),
                "field_notes": as_dict(reviewed.get("field_notes")),
            }
        )
    result: Row = {
        "drift": {
            "new_evaluations": sorted(set(listed) - set(evaluations)),
            "delisted_evaluations": sorted(
                slug
                for slug, entry in evaluations.items()
                if slug not in listed and as_dict(entry).get("unlisted") is not True
            ),
            "new_metric_keys": sorted(metric_keys - known_keys),
            "removed_metric_keys": sorted(known_keys - metric_keys),
        },
        "other_catalog_keys": sorted(other_keys),
    }
    if search is None:
        for entry in entries:
            entry["field_count"] = len(as_list(entry.pop("fields")))
        rows = entries
    else:
        terms = list(dict.fromkeys(search.casefold().split()))
        rows = [match for entry in entries if (match := _search_entry(entry, terms))]
        rows.sort(key=lambda row: -len(as_list(row["matched_terms"])))
    result["counts"] = {"listed": len(listed), "returned": len(rows)}
    result["evaluations"] = rows
    return result
