# Copyright (c) 2026
"""LiveBench application/bundle discovery with explicit authority limitation."""

import json
import re
from dataclasses import dataclass, field
from typing import TYPE_CHECKING
from urllib.parse import urljoin

from .cache import CacheStore, sha256_bytes
from .contracts import (
    Diagnostic,
    RawArtifact,
    SourceTarget,
    is_mapping,
    load_json,
    raise_expected,
    utc_now,
)
from .diagnostics import make_diagnostic
from .parsing import parse_release_list
from .transport import fetch_target

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping
    from pathlib import Path

APP_URL = "https://livebench.ai/"
_DATE_RE = re.compile(r"(?<!\d)(20\d{2}-\d{2}-\d{2})(?!\d)")
# The selector maps its archive dates into objects: ["2024-06-24",...].map(
_MAPPED_LIST_RE = re.compile(
    r"\[((?:\"20\d{2}-\d{2}-\d{2}\",?)+)\]\.map\(",
)
# Newer releases are compact dates in their own array: =["20261014",...]
_COMPACT_LIST_RE = re.compile(r"=\[((?:\"20\d{6}\",?)+)\]")
_DIRECTORY_BASE_RE = re.compile(r"\./data/\$\{")
_SCRIPT_RE = re.compile(
    r"<script[^>]+src=[\"']([^\"']+\.js(?:\?[^\"']*)?)[\"']", re.IGNORECASE
)


@dataclass(frozen=True, slots=True)
class ReleaseDiscovery:
    """Represent ReleaseDiscovery in the LiveBench adapter."""

    releases: list[dict[str, object]]
    latest_id: str
    authority_url: str
    authority_sha256: str
    discovered_at: str
    authority_artifact: RawArtifact | None = None
    bundle_artifact: RawArtifact | None = None
    asset_templates: dict[str, str] = field(default_factory=dict)
    warnings: list[Diagnostic] = field(default_factory=list)
    raw_metadata: dict[str, object] = field(default_factory=dict)

    def as_dict(self) -> dict[str, object]:
        """As dict for the LiveBench adapter."""
        return {
            "releases": self.releases,
            "latest": self.latest_id,
            "authority": {
                "url": self.authority_url,
                "sha256": self.authority_sha256,
                "discovered_at": self.discovered_at,
                "rule": "last advertised release entry",
                "limitation": (
                    "current application/bundle selector is not an origin-wide "
                    "release index"
                ),
            },
            "asset_templates": self.asset_templates,
            "raw_metadata": self.raw_metadata,
        }


def discover_releases(
    *,
    snapshot: Path | None = None,
    cache: CacheStore | None = None,
    timeout: float = 30.0,
    opener: Callable[..., object] | None = None,
) -> ReleaseDiscovery:
    """Discover releases for the LiveBench adapter."""
    if snapshot is not None:
        return _discover_snapshot(snapshot)
    store = cache or CacheStore()
    shell_target = SourceTarget(
        "discovery", "application", APP_URL, APP_URL, ("text/html",)
    )
    shell = fetch_target(shell_target, store, timeout=timeout, opener=opener)
    html = shell.body.decode("utf-8", errors="replace")
    match = _SCRIPT_RE.search(html)
    if match is None:
        raise_expected(
            "REQUIRES_RENDERED_SOURCE",
            (
                "The LiveBench shell did not expose an official JavaScript "
                "bundle or data asset."
            ),
            {"attempted_url": APP_URL, "delivery": "empty_root_js_shell"},
        )
    bundle_url = urljoin(APP_URL, match.group(1))
    bundle_target = SourceTarget(
        "discovery",
        "bundle",
        bundle_url,
        APP_URL,
        ("text/javascript", "application/javascript", "*/*"),
    )
    bundle = fetch_target(bundle_target, store, timeout=timeout, opener=opener)
    source = bundle.body.decode("utf-8", errors="replace")
    dated_ids = _dated_directory_ids(source)
    release_ids = _release_ids(source)
    if not release_ids:
        raise_expected(
            "MALFORMED_PAYLOAD",
            "The official bundle did not advertise a release selector.",
            {"attempted_url": bundle_url},
        )
    templates = _asset_templates(source, APP_URL)
    if "table" not in templates or "category" not in templates:
        raise_expected(
            "REQUIRES_RENDERED_SOURCE",
            "The official bundle did not expose score and category asset templates.",
            {"attempted_url": bundle_url, "templates": templates},
        )
    releases = [_release_entry(identifier, templates) for identifier in release_ids]
    releases.extend(_directory_entry(identifier) for identifier in dated_ids)
    warning = make_diagnostic(
        "RELEASE_DISCOVERY_LIMITED",
        (
            "Release discovery is bounded by the current application/bundle "
            "selector; no directory enumeration is attempted."
        ),
        severity="warning",
        stage="discover",
        source=APP_URL,
        details={"authority_url": bundle_url, "rule": "last advertised release entry"},
    )
    return ReleaseDiscovery(
        releases,
        str(releases[-1]["id"]),
        bundle_url,
        bundle.sha256,
        bundle.observed_at,
        shell,
        bundle,
        templates,
        [warning],
        {
            "shell": shell.provenance(parser="livebench.discovery"),
            "bundle": bundle.provenance(parser="livebench.discovery"),
        },
    )


def _discover_snapshot(path: Path) -> ReleaseDiscovery:
    try:
        body = path.read_bytes()
    except OSError as exc:
        raise_expected(
            "SNAPSHOT_INVALID",
            "Release snapshot could not be read.",
            {"path": str(path), "error": str(exc)},
        )
    digest = sha256_bytes(body)
    try:
        parsed = load_json(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise_expected(
            "SNAPSHOT_INVALID",
            "Release snapshot must be valid JSON.",
            {"path": str(path), "error": str(exc)},
        )
    parsed_map = parsed if is_mapping(parsed) else None
    if parsed_map is not None and parsed_map.get("releases") is not None:
        raw_entries: object = parsed_map
        authority_url = str(parsed_map.get("authority_url") or f"fixture://{path}")
        templates_value = parsed_map.get("asset_templates", {})
        templates = (
            {str(k): str(v) for k, v in templates_value.items()}
            if is_mapping(templates_value)
            else {}
        )
    else:
        raw_entries = {"releases": parsed}
        authority_url = f"fixture://{path}"
        templates = {}
    entries = parse_release_list(raw_entries)
    for entry in entries:
        identifier = str(entry["id"])
        _ = entry.setdefault(
            "assets",
            _release_entry(identifier, templates).get("assets", {}),
        )
    latest = (
        str(parsed_map.get("latest"))
        if parsed_map is not None and parsed_map.get("latest")
        else str(entries[-1]["id"])
    )
    if latest not in {str(entry["id"]) for entry in entries}:
        latest = str(entries[-1]["id"])
    warning = make_diagnostic(
        "HISTORICAL_SNAPSHOT",
        "An explicit release snapshot is being used.",
        severity="warning",
        stage="discover",
        source=authority_url,
        details={"path": str(path)},
    )
    return ReleaseDiscovery(
        entries,
        latest,
        authority_url,
        digest,
        utc_now(),
        None,
        None,
        templates,
        [warning],
        {"snapshot_path": str(path), "sha256": digest},
    )


def _dated_directory_ids(bundle: str) -> list[str]:
    """Return compact release IDs served as ``data/<YYYYMMDD>/`` directories."""
    if not (_DIRECTORY_BASE_RE.search(bundle) and "/table.csv" in bundle):
        return []
    match = _COMPACT_LIST_RE.search(bundle)
    return re.findall(r"\d{8}", match.group(1)) if match else []


def _directory_entry(identifier: str) -> dict[str, object]:
    date = f"{identifier[:4]}-{identifier[4:6]}-{identifier[6:]}"
    base = urljoin(APP_URL, f"data/{identifier}/")
    return {
        "id": date,
        "date": date,
        "assets": {
            "table": f"{base}table.csv",
            "category": f"{base}categories.json",
            "cost": f"{base}cost.csv",
        },
    }


def _release_ids(bundle: str) -> list[str]:
    # An array mapped straight into release objects is the archive selector.
    mapped = _MAPPED_LIST_RE.search(bundle)
    if mapped:
        return _DATE_RE.findall(mapped.group(1))
    # Prefer an array assigned to the selector's "last entry" expression.
    # Minified bundles often contain model metadata arrays with dates too;
    # those are not release IDs and must not win merely because they occur
    # later in the source.
    candidates: list[tuple[int, int, list[str]]] = []
    assignment = re.compile(
        r"\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(\[[^\]]{0,1200}\])",
        re.DOTALL,
    )
    for match in assignment.finditer(bundle):
        name, literal = match.groups()
        values = _DATE_RE.findall(literal)
        if len(set(values)) < 2:  # noqa: PLR2004
            continue
        selector_pattern = (
            rf"\b{re.escape(name)}\s*\[\s*{re.escape(name)}"
            rf"\.length\s*-\s*1\s*\]"
        )
        score = 1 if re.search(selector_pattern, bundle[match.end() :]) else 0
        candidates.append((score, match.start(), values))
    if candidates:
        values = max(
            candidates,
            key=lambda item: (item[0], -item[1]),
        )[2]
    else:
        values = _DATE_RE.findall(bundle)
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        if value not in seen:
            seen.add(value)
            result.append(value)
    return result


def _asset_templates(bundle: str, base_url: str) -> dict[str, str]:
    result: dict[str, str] = {}
    # Keep only URL/path literals actually exposed by the official bundle.
    # Bundlers commonly leave the release segment as a template expression
    # (for example ``./table_${release}.csv``), while older deployments
    # contain one concrete dated filename.  Support both representations
    # without inventing a directory or filename.
    release_fragment = r"(?:\d{4}_\d{2}_\d{2}|\$\{[A-Za-z_$][A-Za-z0-9_$]*\})"
    patterns = (
        (
            "table",
            rf"""(?:https?://[^"'`\s]+/)?[^"'`\\\s]*table_{release_fragment}\.csv""",
        ),
        (
            "category",
            rf"""(?:https?://[^"'`\s]+/)?[^"'`\\\s]*categories_{release_fragment}\.json""",
        ),
        (
            "cost",
            rf"""(?:https?://[^"'`\s]+/)?[^"'`\\\s]*cost_{release_fragment}\.csv""",
        ),
    )
    for kind, pattern in patterns:
        matches = list(re.finditer(pattern, bundle))
        if not matches:
            continue
        # Error messages repeat the bare filename; prefer the requested path.
        paths = [match for match in matches if "/" in match.group(0)]
        literal = _resolve_base(bundle, (paths or matches)[-1])
        normalized = re.sub(
            release_fragment,
            "{release}",
            literal,
        )
        result[kind] = urljoin(base_url, normalized)
    return result


def _resolve_base(bundle: str, match: re.Match[str]) -> str:
    """Replace a leading ``${name}/`` with the nearest earlier string assignment."""
    literal = match.group(0)
    prefix = re.match(r"\$\{([A-Za-z_$][A-Za-z0-9_$]*)\}/", literal)
    if prefix is None:
        return literal
    assignment = re.compile(rf"""\b{re.escape(prefix.group(1))}=["']([^"']+)["']""")
    earlier = list(assignment.finditer(bundle, 0, match.start()))
    if not earlier:
        return literal
    return f"{earlier[-1].group(1).rstrip('/')}/{literal[prefix.end() :]}"


def _release_entry(
    identifier: str,
    templates: Mapping[str, str],
) -> dict[str, object]:
    transformed = identifier.replace("-", "_")
    assets: dict[str, str] = {}
    for kind, template in templates.items():
        assets[kind] = template.replace("{release}", transformed)
    return {"id": identifier, "date": identifier, "assets": assets}
