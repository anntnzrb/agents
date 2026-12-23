# Copyright (c) 2026 agents-sync. SPDX-License-Identifier: AGPL-3.0-or-later
"""Mechanical skill lint for the rules docs/skills.md states.

Dispatched via ``scripts/cli.py lint [<skill-dir> ...]``. Without arguments it
checks the skills under ``skills/current`` that differ from ``origin/main``,
including untracked files. Exit codes: 0 clean, 1 findings, 2 usage.
"""

import os
import re
import subprocess
import sys
import urllib.parse
from dataclasses import dataclass
from pathlib import Path
from typing import Final, TypeIs

from scripts.frontmatter import read_frontmatter
from scripts.gates import RUFF

# Git hooks export GIT_DIR without GIT_WORK_TREE, which makes Git treat the
# subprocess cwd as the work tree root and skip the root .gitattributes.
GIT_ENV: Final = {
    key: value
    for key, value in os.environ.items()
    if key not in {"GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"}
}

EXIT_OK: Final[int] = 0
EXIT_FINDINGS: Final[int] = 1
EXIT_USAGE: Final[int] = 2

BASE_REF: Final[str] = "origin/main"
CURRENT_SKILLS: Final[str] = "skills/current"
LICENSE: Final[str] = "AGPL-3.0-or-later"
SKILL_MD_HARD_CAP: Final[int] = 250
REFERENCE_INDEX_LINE_CAP: Final[int] = 100
REFERENCE_INDEX_SCAN_LINES: Final[int] = 50
READS_COLUMNS: Final[frozenset[str]] = frozenset({"Need", "Read", "When"})
READS_TABLE_MISSING: Final[str] = (
    "bundled docs exist but no follow-up reads table with Need, Read, When columns"
)
READS_HEADING: Final[str] = "## Required follow-up reads"
READS_HEADING_MISSING: Final[str] = (
    f"bundled docs exist but no {READS_HEADING!r} heading"
)
# Root files whose concern has a repository-wide owner.
_FORBIDDEN_ROOT_FILES: Final[dict[str, str]] = {
    "README.md": "route agent docs from references/, maintainer docs to MAINTENANCE.md",
    ".python-version": "requires-python in the scripts/cli.py PEP 723 block owns it",
    ".gitignore": "ignore rules live in the repository root .gitignore",
}
_METADATA_KEYS: Final[frozenset[str]] = frozenset({"author"})
_METADATA_ONLY_AUTHOR: Final[str] = (
    "only 'author' is allowed, provenance belongs in NOTICE.md or UPSTREAM.json"
)
_RUFF_PIN: Final[re.Pattern[str]] = re.compile(r"ruff==[0-9][0-9A-Za-z.]*")
_MAINTENANCE_HEADING: Final[re.Pattern[str]] = re.compile(
    r"^#{1,6}\s+maintenance\s*$", flags=re.IGNORECASE
)
DASHES: Final[dict[str, str]] = {
    "\N{EN DASH}": "U+2013 en dash",
    "\N{EM DASH}": "U+2014 em dash",
}
# Root files that are not routed documentation.
_NOT_BUNDLED_DOCS: Final[frozenset[str]] = frozenset(
    {"SKILL.md", "NOTICE.md", "MAINTENANCE.md", "README.md"}
)
# Git's default core.whitespace checks; git diff --check reports these.
DEFAULT_WHITESPACE_RULES: Final[frozenset[str]] = frozenset(
    {"blank-at-eol", "blank-at-eof", "space-before-tab"}
)
_SHELL_SUFFIXES: Final[frozenset[str]] = frozenset({".sh", ".bash", ".ps1"})
_SKIP_DIRS: Final[frozenset[str]] = frozenset(
    {"__pycache__", "node_modules", ".git", ".venv"}
)
# skills/current/<name>: a changed path deeper than this belongs to one skill.
_SKILL_DEPTH: Final[int] = 3

_USAGE: Final[str] = "usage: cli.py lint [<skill-dir> ...]"
_FENCE: Final[re.Pattern[str]] = re.compile(r"^\s*(`{3,}|~{3,})")
_INLINE_CODE: Final[re.Pattern[str]] = re.compile(r"(`+)(?:.+?)(?<!`)\1(?!`)")
_MARKDOWN_LINK: Final[re.Pattern[str]] = re.compile(
    r"(?<!!)\[[^\]\n]+\]\((<[^>]+>|[^)\s]+)(?:\s+[\"'][^)]*)?\)"
)
_CHECKOUT_ENTRYPOINT: Final[re.Pattern[str]] = re.compile(
    r"skills/current/[^/\s`]+/scripts/cli\.py"
)
# A skill text that states its own state goes stale when the directory moves.
_LIFECYCLE_STATE: Final[re.Pattern[str]] = re.compile(
    r"""\bthis\ skill\ (?:is|was|has\ been)\ (?:now\ |currently\ )?
    (?:archived|legacy|inactive|retired)\b""",
    flags=re.IGNORECASE | re.VERBOSE,
)
_TABLE_PIPE: Final[re.Pattern[str]] = re.compile(r"(?<!\\)\|")
_CODE_SPAN: Final[re.Pattern[str]] = re.compile(r"`([^`]+)`")
_URI_SCHEME: Final[re.Pattern[str]] = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")


@dataclass(frozen=True, slots=True)
class Finding:
    """One rule violation at a file line."""

    path: Path
    line: int
    message: str


def _whitespace_rules(value: str) -> frozenset[str]:
    """Resolve a Git whitespace attribute value the way git diff --check does."""
    if value == "unset":
        return frozenset()
    rules = set(DEFAULT_WHITESPACE_RULES)
    if value in {"set", "unspecified"}:
        return frozenset(rules)
    for token in filter(None, (part.strip() for part in value.split(","))):
        name = token.removeprefix("-")
        names = {"blank-at-eol", "blank-at-eof"} if name == "trailing-space" else {name}
        rules = rules - names if token.startswith("-") else rules | names
    return frozenset(rules)


def _skill_files(skill_dir: Path) -> list[tuple[Path, frozenset[str]]]:
    """List publishable files with their whitespace rules.

    Inside Git, list tracked and unignored files and honor the ``whitespace``
    attribute; outside Git, list every non-hidden file with the default rules.
    """
    listed = subprocess.run(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        cwd=skill_dir,
        env=GIT_ENV,
        capture_output=True,
        check=False,
    )
    if listed.returncode != 0:
        return [
            (path, DEFAULT_WHITESPACE_RULES)
            for path in sorted(skill_dir.rglob("*"))
            if path.is_file()
            and not any(
                part.startswith(".") or part in _SKIP_DIRS
                for part in path.relative_to(skill_dir).parts
            )
        ]
    names = [
        name
        for name in listed.stdout.decode("utf-8", "surrogateescape").split("\0")
        if name and (skill_dir / name).is_file()
    ]
    attrs = subprocess.run(
        ["git", "check-attr", "-z", "--stdin", "whitespace"],
        cwd=skill_dir,
        env=GIT_ENV,
        input="".join(f"{name}\0" for name in names).encode("utf-8", "surrogateescape"),
        capture_output=True,
        check=True,
    )
    fields = attrs.stdout.decode("utf-8", "surrogateescape").split("\0")
    values = dict(zip(fields[0::3], fields[2::3], strict=False))
    return sorted(
        (skill_dir / name, _whitespace_rules(values.get(name, "unspecified")))
        for name in names
    )


def _read_text(path: Path) -> str | None:
    """Return file text, or None for binary or non-UTF-8 content."""
    data = path.read_bytes()
    if b"\0" in data:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


def _whitespace(path: Path, text: str, rules: frozenset[str]) -> list[Finding]:
    """Report what git diff --check reports, plus a missing final newline."""
    findings: list[Finding] = []
    lines = text.split("\n")
    for number, line in enumerate(lines[:-1], start=1):
        if "blank-at-eol" in rules and line != line.rstrip(" \t\r"):
            findings.append(Finding(path, number, "trailing whitespace"))
        indent = line[: len(line) - len(line.lstrip(" \t"))]
        if "space-before-tab" in rules and " \t" in indent:
            findings.append(Finding(path, number, "space before tab in indent"))
    if not text or "blank-at-eof" not in rules:
        return findings
    if lines[-1]:
        findings.append(Finding(path, len(lines), "no newline at end of file"))
        return findings
    blank = len(lines) - 1
    while blank > 0 and not lines[blank - 1].strip():
        blank -= 1
    if blank < len(lines) - 1:
        findings.append(Finding(path, blank + 1, "blank line at end of file"))
    return findings


def _prose_lines(text: str, *, strip_code: bool = True) -> list[tuple[int, str]]:
    """Yield numbered Markdown lines outside fences, with inline code removed."""
    prose: list[tuple[int, str]] = []
    fence: str | None = None
    for number, line in enumerate(text.splitlines(), start=1):
        match = _FENCE.match(line)
        if fence is None:
            if match:
                fence = match.group(1)
                continue
            prose.append((number, _INLINE_CODE.sub("", line) if strip_code else line))
        elif (
            match
            and match.group(1)[0] == fence[0]
            and len(match.group(1)) >= len(fence)
            and not line.strip().lstrip(fence[0])
        ):
            fence = None
    return prose


def _markdown_links(path: Path, text: str) -> list[Finding]:
    """Report relative Markdown links that do not resolve from their file."""
    findings: list[Finding] = []
    for number, line in _prose_lines(text):
        for match in _MARKDOWN_LINK.finditer(line):
            raw = match.group(1).strip()
            target = raw[1:-1] if raw.startswith("<") and raw.endswith(">") else raw
            target = target.split("#", 1)[0].split("?", 1)[0]
            if (
                not target
                or re.match(r"^[A-Za-z][A-Za-z0-9+.-]*:", target)
                or target.startswith("/")
                or "<" in target
                or ">" in target
                or "{" in target
            ):
                continue
            resolved = (path.parent / urllib.parse.unquote(target)).resolve()
            if not resolved.exists():
                findings.append(
                    Finding(
                        path, number, f"unresolved relative Markdown link: {target}"
                    )
                )
    return findings


def _checkout_entrypoint(path: Path, rel: Path, text: str) -> list[Finding]:
    """Reject checkout-relative public invocation examples.

    Maintenance and validation documentation may intentionally operate in the
    source checkout. Treat an explicit file name or nearest heading as that
    audience boundary; operational prose outside it must use `<skill-dir>`.
    """
    name = rel.name.lower()
    maintenance_file = (
        name == "maintenance.md"
        or "maintenance" in name
        or "update-workflow" in name
        or "implementation" in name
    )
    findings: list[Finding] = []
    heading = ""
    for number, line in enumerate(text.splitlines(), start=1):
        if line.startswith("#"):
            heading = line.lower()
        if not _CHECKOUT_ENTRYPOINT.search(line):
            continue
        lowered = line.lower()
        if any(
            boundary in lowered
            for boundary in ("must not", "never", "do not", "not use")
        ):
            continue
        maintenance_heading = any(
            word in heading
            for word in ("maintenance", "validate", "validation", "verification")
        )
        if maintenance_file or maintenance_heading:
            continue
        findings.append(
            Finding(
                path,
                number,
                "checkout-relative public invocation; use <skill-dir>/scripts/cli.py",
            )
        )
    return findings


def _location_and_state(path: Path, skill: str, text: str) -> list[Finding]:
    """Report text that ties a skill to its directory or lifecycle state."""
    own_path = re.compile(rf"skills/(?:current|legacy)/{re.escape(skill)}(?![\w-])")
    findings = [
        Finding(path, number, "skill names its own checkout path; use <skill-dir>")
        for number, line in enumerate(text.splitlines(), start=1)
        if own_path.search(line)
    ]
    findings.extend(
        Finding(path, number, "skill states its own lifecycle state; remove it")
        for number, line in _prose_lines(text)
        if _LIFECYCLE_STATE.search(line)
    )
    return findings


def _section_index(
    path: Path, rel: Path, text: str, rules: frozenset[str]
) -> list[Finding]:
    """Require long owned references to expose their shape near the top.

    Files whose whitespace attribute is disabled are verbatim fixtures, data,
    code, or upstream bytes under this repository's attribute convention. They
    are not edited for navigability and are exempt.
    """
    if (
        not rules
        or rel.parts[:1] != ("references",)
        or len(text.splitlines()) <= REFERENCE_INDEX_LINE_CAP
    ):
        return []
    for number, line in _prose_lines(text):
        if number > REFERENCE_INDEX_SCAN_LINES:
            break
        if re.match(
            r"^##\s+(section index|contents|table of contents)(\s|$)",
            line,
            flags=re.IGNORECASE,
        ):
            return []
    return [
        Finding(
            path,
            1,
            "reference over 100 lines lacks a top section index",
        )
    ]


def _dashes(path: Path, text: str) -> list[Finding]:
    return [
        Finding(path, number, f"{name} in Markdown prose")
        for number, line in _prose_lines(text)
        for char, name in DASHES.items()
        if char in line
    ]


def _is_literal_path(token: str) -> bool:
    """Return whether a code span names one concrete file to check."""
    return ("/" in token or Path(token).suffix != "") and not (
        any(char in token for char in "*?<>{}[] ")
        or token.startswith(("/", "~"))
        or token.endswith("/")
        or _URI_SCHEME.match(token)
    )


def _reads_table(text: str) -> tuple[bool, list[tuple[int, str]]]:
    """Find the routing table directly under the reads heading.

    Return whether that section holds a Need/Read/When table, and the Read
    cell of each body row with its line. Cells split on unescaped pipes.
    """
    found = False
    in_section = False
    read_column: int | None = None
    cells_by_line: list[tuple[int, str]] = []
    for number, line in _prose_lines(text, strip_code=False):
        if line.startswith("#"):
            in_section = line.rstrip() == READS_HEADING
            read_column = None
            continue
        if not in_section or not line.lstrip().startswith("|"):
            read_column = None
            continue
        cells = [cell.strip() for cell in _TABLE_PIPE.split(line.strip().strip("|"))]
        if read_column is None:
            if set(cells) >= READS_COLUMNS:
                found = True
                read_column = cells.index("Read")
            continue
        if read_column < len(cells):
            cells_by_line.append((number, cells[read_column]))
    return found, cells_by_line


def _reads_targets(skill_md: Path, cells: list[tuple[int, str]]) -> list[Finding]:
    """Report literal Read-column paths that do not exist.

    Globs, placeholders, directories, URIs, and prose are routing shorthand
    the lint cannot resolve, so they are skipped.
    """
    return [
        Finding(skill_md, number, f"follow-up read target not found: {token}")
        for number, cell in cells
        for match in _CODE_SPAN.finditer(cell)
        if _is_literal_path(token := match.group(1).strip())
        and not (skill_md.parent / token).exists()
    ]


def _symlinks(skill_dir: Path) -> list[Finding]:
    """Report links: harness loaders and packagers resolve them differently."""
    return [
        Finding(path, 1, "symlink in skill; copy the file instead")
        for path in sorted(skill_dir.rglob("*"))
        if path.is_symlink()
        and not any(
            part in _SKIP_DIRS for part in path.relative_to(skill_dir).parts[:-1]
        )
    ]


def _has_any_reads_table(text: str) -> bool:
    for _, line in _prose_lines(text):
        if line.lstrip().startswith("|"):
            cells = {cell.strip() for cell in _TABLE_PIPE.split(line)}
            if cells >= READS_COLUMNS:
                return True
    return False


def _is_str_dict(value: object) -> TypeIs[dict[str, object]]:
    return isinstance(value, dict)


def _port_notice(skill_md: Path, text: str) -> list[Finding]:
    """Require preserved notices for ports identified by YAML metadata."""
    result = read_frontmatter(text)
    if result.yaml_error:
        return [Finding(skill_md, 1, "invalid YAML in frontmatter")]
    frontmatter = result.metadata
    if frontmatter is None:
        return []
    metadata = frontmatter.get("metadata")
    if not _is_str_dict(metadata):
        return []
    findings = [
        Finding(
            skill_md,
            1,
            f"frontmatter metadata key {key!r}; {_METADATA_ONLY_AUTHOR}",
        )
        for key in metadata
        if key not in _METADATA_KEYS
    ]
    port = "author" in metadata and metadata["author"] != "anntnzrb"
    if not port or any(
        (skill_md.parent / notice).is_file()
        for notice in ("NOTICE.md", "references/NOTICE.md")
    ):
        return findings
    return [
        *findings,
        Finding(
            skill_md,
            1,
            "port metadata requires NOTICE.md at skill root or references/",
        ),
    ]


def _skill_md(skill_md: Path, text: str, *, bundled_docs: bool) -> list[Finding]:
    findings = _port_notice(skill_md, text)
    findings.extend(
        Finding(
            skill_md,
            number,
            "maintenance section in SKILL.md; move it to MAINTENANCE.md",
        )
        for number, line in _prose_lines(text)
        if _MAINTENANCE_HEADING.match(line)
    )
    parsed = read_frontmatter(text)
    if not parsed.yaml_error and (parsed.metadata or {}).get("license") != LICENSE:
        findings.append(Finding(skill_md, 1, f"frontmatter lacks license: {LICENSE}"))
    has_table, cells = _reads_table(text)
    findings.extend(_reads_targets(skill_md, cells))
    if not bundled_docs:
        return findings
    if not has_table:
        message = (
            READS_HEADING_MISSING if _has_any_reads_table(text) else READS_TABLE_MISSING
        )
        findings.append(Finding(skill_md, 1, message))
    count = len(text.splitlines())
    if count > SKILL_MD_HARD_CAP:
        findings.append(
            Finding(
                skill_md,
                SKILL_MD_HARD_CAP + 1,
                f"SKILL.md has {count} lines; hard cap is {SKILL_MD_HARD_CAP}",
            )
        )
    return findings


def _text_findings(
    path: Path, rel: Path, text: str, rules: frozenset[str]
) -> list[Finding]:
    """Run the content rules for one decoded text file."""
    findings = [
        Finding(path, number, f"{match.group(0)!s} differs from the gate pin {RUFF}")
        for number, line in enumerate(text.splitlines(), start=1)
        for match in _RUFF_PIN.finditer(line)
        if str(match.group(0)) != RUFF
    ]
    findings.extend(_whitespace(path, text, rules))
    if path.suffix == ".md":
        findings.extend(_dashes(path, text))
        findings.extend(_markdown_links(path, text))
        findings.extend(_checkout_entrypoint(path, rel, text))
        skill_dir = path.parents[len(rel.parts) - 1]
        findings.extend(_location_and_state(path, skill_dir.resolve().name, text))
        findings.extend(_section_index(path, rel, text, rules))
    return findings


def lint_skill(skill_dir: Path) -> list[Finding]:
    """Check one skill directory against the mechanical skill-gate rules."""
    skill_md = skill_dir / "SKILL.md"
    if not skill_md.is_file():
        return [Finding(skill_md, 1, "SKILL.md not found")]
    findings = _symlinks(skill_dir)
    links = {finding.path for finding in findings}
    if skill_md in links:
        return findings
    bundled_docs = False
    for path, rules in _skill_files(skill_dir):
        if path in links:
            continue
        rel = path.relative_to(skill_dir)
        if (
            path.suffix == ".md"
            and rel.as_posix() not in _NOT_BUNDLED_DOCS
            and rel.name != "NOTICE.md"
        ):
            bundled_docs = True
        if path.suffix in _SHELL_SUFFIXES:
            findings.append(
                Finding(
                    path, 1, "shell script in skill; use scripts/cli.py or src/main.ts"
                )
            )
        text = _read_text(path)
        if text is not None:
            findings.extend(_text_findings(path, rel, text, rules))
    findings.extend(
        Finding(skill_dir / name, 1, f"forbidden skill root file: {reason}")
        for name, reason in _FORBIDDEN_ROOT_FILES.items()
        if (skill_dir / name).is_file()
    )
    text = _read_text(skill_md)
    if text is None:
        return [*findings, Finding(skill_md, 1, "SKILL.md is not UTF-8 text")]
    findings.extend(_skill_md(skill_md, text, bundled_docs=bundled_docs))
    upstream = skill_dir / "UPSTREAM.json"
    if upstream.is_file() and not (skill_dir / "NOTICE.md").is_file():
        findings.append(
            Finding(upstream, 1, "UPSTREAM.json exists but NOTICE.md is missing")
        )
    return findings


class _UsageError(Exception):
    """Raised for bad arguments or an unusable Git checkout."""


def _git(cwd: Path, *args: str) -> str:
    completed = subprocess.run(
        ["git", *args], cwd=cwd, env=GIT_ENV, capture_output=True, check=False
    )
    if completed.returncode != 0:
        detail = completed.stderr.decode("utf-8", "replace").strip()
        raise _UsageError(f"git {' '.join(args)} failed: {detail}")
    return completed.stdout.decode("utf-8", "surrogateescape")


def _git_names(cwd: Path, command: str, *args: str) -> list[str]:
    return [name for name in _git(cwd, command, "-z", *args).split("\0") if name]


def changed_skills(cwd: Path) -> list[Path]:
    """Return current skills that differ from origin/main or hold untracked files."""
    top = Path(_git(cwd, "rev-parse", "--show-toplevel").strip())
    names = _git_names(top, "diff", "--name-only", "--merge-base", BASE_REF)
    names += _git_names(
        top, "ls-files", "--others", "--exclude-standard", "--", CURRENT_SKILLS
    )
    skills: set[Path] = set()
    for name in names:
        parts = Path(name).parts
        if len(parts) > _SKILL_DEPTH and "/".join(parts[:2]) == CURRENT_SKILLS:
            skill = top.joinpath(*parts[:_SKILL_DEPTH])
            if skill.is_dir():
                skills.add(skill)
    return sorted(skills)


def _display(path: Path) -> Path:
    try:
        return path.resolve().relative_to(Path.cwd().resolve())
    except ValueError:
        return path


def main(argv: list[str]) -> int:
    """Lint the given skills, or the changed ones; return the exit code."""
    if any(arg in {"-h", "--help"} for arg in argv):
        print(_USAGE)
        return EXIT_OK
    try:
        if unknown := [arg for arg in argv if arg.startswith("-")]:
            raise _UsageError(f"unknown option: {unknown[0]}")
        if argv:
            skills = [Path(arg) for arg in argv]
            if missing := [str(path) for path in skills if not path.is_dir()]:
                raise _UsageError(f"not a directory: {', '.join(missing)}")
        else:
            skills = [_display(path) for path in changed_skills(Path.cwd())]
            if not skills:
                print(f"No skills under {CURRENT_SKILLS} differ from {BASE_REF}.")
                return EXIT_OK
    except _UsageError as exc:
        print(f"{exc}\n{_USAGE}", file=sys.stderr)
        return EXIT_USAGE
    findings = [finding for skill in skills for finding in lint_skill(skill)]
    for finding in findings:
        print(f"{finding.path}:{finding.line}: {finding.message}")
    if findings:
        return EXIT_FINDINGS
    print(f"Linted {len(skills)} skill(s): no findings.")
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
