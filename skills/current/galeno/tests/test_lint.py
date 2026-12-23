# Copyright (c) 2026 agents-sync. SPDX-License-Identifier: AGPL-3.0-or-later
"""Executable contracts for the galeno mechanical lint."""

import os
import subprocess
from pathlib import Path
from typing import Final

import pytest

from scripts.gates import RUFF
from scripts.lint_skills import (
    READS_HEADING_MISSING,
    READS_TABLE_MISSING,
    Finding,
    lint_skill,
)

SKILL: Final[Path] = Path(__file__).resolve().parents[1]
CLI: Final[Path] = SKILL / "scripts" / "cli.py"
EN_DASH: Final[str] = "\N{EN DASH}"
EM_DASH: Final[str] = "\N{EM DASH}"
EXIT_USAGE: Final[int] = 2

_FRONTMATTER: Final[str] = (
    "---\n"
    "name: fixture\n"
    "description: Use when checking fixtures.\n"
    "license: AGPL-3.0-or-later\n"
    "---\n"
)
_READS_TABLE: Final[str] = (
    "## Required follow-up reads\n\n"
    "| Need | Read | When |\n"
    "|---|---|---|\n"
    "| Usage | `references/usage.md` | Always |\n"
)


def write(root: Path, rel: str, text: str) -> Path:
    """Write one fixture file below root, creating parents."""
    target = root / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    _ = target.write_text(text, encoding="utf-8")
    return target


def make_skill(root: Path, body: str = "# Fixture\n") -> Path:
    """Create a clean minimal skill with no bundled docs."""
    _ = write(root, "SKILL.md", _FRONTMATTER + body)
    return root


def messages(findings: list[Finding]) -> list[str]:
    """Render findings exactly as the CLI prints them, relative to nothing."""
    return [f"{f.path.name}:{f.line}: {f.message}" for f in findings]


def run_lint(*args: str, cwd: Path = SKILL) -> subprocess.CompletedProcess[str]:
    """Invoke the lint dispatcher entry point."""
    return subprocess.run(
        ["uv", "run", "--quiet", "--script", str(CLI), "lint", *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )


def test_clean_skill_has_no_findings(tmp_path: Path) -> None:
    """A minimal compliant skill passes."""
    assert lint_skill(make_skill(tmp_path / "ok")) == []


@pytest.mark.parametrize("dash", [EN_DASH, EM_DASH])
def test_dash_in_prose_is_reported_with_its_line(tmp_path: Path, dash: str) -> None:
    """En and em dashes in Markdown prose are findings."""
    skill = make_skill(tmp_path / "s", f"# Fixture\n\nOne {dash} two.\n")
    findings = lint_skill(skill)
    assert [(f.path.name, f.line) for f in findings] == [("SKILL.md", 8)]
    assert "U+20" in findings[0].message


def test_dash_in_frontmatter_description_is_reported(tmp_path: Path) -> None:
    """The description is model-facing prose too."""
    skill = tmp_path / "s"
    _ = write(
        skill,
        "SKILL.md",
        _FRONTMATTER.replace("checking fixtures", f"a {EM_DASH} b"),
    )
    assert [f.line for f in lint_skill(skill)] == [3]


def test_dash_in_code_is_ignored(tmp_path: Path) -> None:
    """Fenced blocks, tilde fences, and inline code may hold any character."""
    body = (
        "# Fixture\n\n"
        f"Run `a {EM_DASH} b` or ``x ` {EN_DASH} y`` here.\n\n"
        f"```text\n{EM_DASH}\n```\n\n"
        f"  ~~~~\n  {EN_DASH}\n  ```\n  ~~~~\n"
    )
    assert lint_skill(make_skill(tmp_path / "s", body)) == []


def test_dash_in_reference_doc_is_reported(tmp_path: Path) -> None:
    """Every Markdown file in the skill is checked, not only SKILL.md."""
    skill = make_skill(tmp_path / "s", "# Fixture\n\n" + _READS_TABLE)
    _ = write(skill, "references/usage.md", f"# Usage\n\nA {EN_DASH} b.\n")
    assert messages(lint_skill(skill)) == [
        "usage.md:3: U+2013 en dash in Markdown prose"
    ]


def test_dash_in_non_markdown_file_is_ignored(tmp_path: Path) -> None:
    """Code and fixtures are never altered to satisfy the prose rule."""
    skill = make_skill(tmp_path / "s")
    _ = write(skill, "scripts/cli.py", f'SEP = "{EM_DASH}"\n')
    assert lint_skill(skill) == []


def test_trailing_whitespace_is_reported_in_any_text_file(tmp_path: Path) -> None:
    """Trailing spaces and tabs are reported like git diff --check."""
    skill = make_skill(tmp_path / "s", "# Fixture \n")
    _ = write(skill, "scripts/cli.py", "x = 1\t\n")
    assert sorted(messages(lint_skill(skill))) == [
        "SKILL.md:6: trailing whitespace",
        "cli.py:1: trailing whitespace",
    ]


def test_space_before_tab_in_indent_is_reported(tmp_path: Path) -> None:
    """Git reports a space before a tab in the indent."""
    skill = make_skill(tmp_path / "s")
    _ = write(skill, "data.txt", "ok\n \tbad\n")
    assert messages(lint_skill(skill)) == ["data.txt:2: space before tab in indent"]


def test_end_of_file_needs_exactly_one_newline(tmp_path: Path) -> None:
    """A missing final newline and blank lines at EOF are both findings."""
    skill = make_skill(tmp_path / "s")
    _ = write(skill, "missing.txt", "a\nb")
    _ = write(skill, "blank.txt", "a\n\n\n")
    _ = write(skill, "empty.txt", "")
    assert sorted(messages(lint_skill(skill))) == [
        "blank.txt:2: blank line at end of file",
        "missing.txt:2: no newline at end of file",
    ]


def test_binary_files_are_skipped(tmp_path: Path) -> None:
    """Binary content is not text and has no whitespace rules."""
    skill = make_skill(tmp_path / "s")
    _ = (skill / "image.bin").write_bytes(b"\x00\x01 \n\xff")
    assert lint_skill(skill) == []


def test_missing_license_is_reported(tmp_path: Path) -> None:
    """Every SKILL.md declares the repository license."""
    skill = tmp_path / "s"
    _ = write(skill, "SKILL.md", _FRONTMATTER.replace("AGPL-3.0-or-later", "MIT"))
    assert messages(lint_skill(skill)) == [
        "SKILL.md:1: frontmatter lacks license: AGPL-3.0-or-later"
    ]


def test_missing_skill_md_is_reported(tmp_path: Path) -> None:
    """A skill directory without its entrypoint is a finding."""
    skill = tmp_path / "s"
    skill.mkdir()
    assert messages(lint_skill(skill)) == ["SKILL.md:1: SKILL.md not found"]


def test_bundled_docs_require_follow_up_reads_table(tmp_path: Path) -> None:
    """References without a Need/Read/When table are a finding."""
    skill = make_skill(tmp_path / "s")
    _ = write(skill, "agents/grader.md", "# Grader\n")
    assert messages(lint_skill(skill)) == [f"SKILL.md:1: {READS_TABLE_MISSING}"]


def test_follow_up_reads_table_satisfies_bundled_docs(tmp_path: Path) -> None:
    """Compact table syntax without padding is accepted."""
    table = "|Need|Read|When|\n|---|---|---|\n|a|`references/a.md`|b|\n"
    skill = make_skill(
        tmp_path / "s", "# Fixture\n\n## Required follow-up reads\n\n" + table
    )
    _ = write(skill, "references/a.md", "# A\n")
    assert lint_skill(skill) == []


def test_table_inside_code_fence_does_not_count(tmp_path: Path) -> None:
    """An example table in a code block is not the routing table."""
    skill = make_skill(tmp_path / "s", "# Fixture\n\n```md\n" + _READS_TABLE + "```\n")
    _ = write(skill, "references/usage.md", "# Usage\n")
    assert len(lint_skill(skill)) == 1


def test_notice_is_not_a_bundled_doc(tmp_path: Path) -> None:
    """Attribution files need no routing table."""
    skill = make_skill(tmp_path / "s")
    _ = write(skill, "NOTICE.md", "# NOTICE\n")
    assert lint_skill(skill) == []


def test_skill_md_line_cap_applies_with_bundled_docs(tmp_path: Path) -> None:
    """The 250-line hard cap is enforced when references exist."""
    filler = "".join(f"Line {n}.\n" for n in range(250))
    skill = make_skill(tmp_path / "s", _READS_TABLE + filler)
    _ = write(skill, "references/usage.md", "# Usage\n")
    assert messages(lint_skill(skill)) == [
        "SKILL.md:251: SKILL.md has 260 lines; hard cap is 250"
    ]


def test_skill_md_line_cap_exempts_skills_without_bundled_docs(
    tmp_path: Path,
) -> None:
    """docs/skills.md exempts skills that have no bundled references."""
    filler = "".join(f"Line {n}.\n" for n in range(300))
    assert lint_skill(make_skill(tmp_path / "s", filler)) == []


def test_upstream_requires_notice(tmp_path: Path) -> None:
    """A tracked upstream port preserves upstream notices."""
    skill = make_skill(tmp_path / "s")
    _ = write(skill, "UPSTREAM.json", "{}\n")
    assert messages(lint_skill(skill)) == [
        "UPSTREAM.json:1: UPSTREAM.json exists but NOTICE.md is missing"
    ]
    _ = write(skill, "NOTICE.md", "# NOTICE\n")
    assert lint_skill(skill) == []


@pytest.mark.parametrize(
    "metadata",
    [
        "  author: openclaw\n",
        '  author: "openclaw"\n',
        "  {author: openclaw}\n",
    ],
)
@pytest.mark.parametrize("notice", ["NOTICE.md", "references/NOTICE.md"])
def test_port_metadata_requires_notice(
    tmp_path: Path, metadata: str, notice: str
) -> None:
    """Third-party authorship requires attribution at either supported location."""
    skill = make_skill(tmp_path / "s", _READS_TABLE)
    _ = write(
        skill,
        "SKILL.md",
        _FRONTMATTER.replace("license:", f"metadata:\n{metadata}license:")
        + _READS_TABLE,
    )
    _ = write(skill, "references/usage.md", "# Usage\n")
    assert messages(lint_skill(skill)) == [
        "SKILL.md:1: port metadata requires NOTICE.md at skill root or references/"
    ]
    _ = write(skill, notice, "# NOTICE\n")
    assert lint_skill(skill) == []


def test_owner_metadata_needs_no_notice(tmp_path: Path) -> None:
    """Repository-authored skills and body mentions are not upstream ports."""
    skill = make_skill(tmp_path / "s")
    _ = write(
        skill,
        "SKILL.md",
        _FRONTMATTER.replace("license:", "metadata:\n  author: anntnzrb\nlicense:")
        + "# Fixture\nauthor: openclaw\nupstream: example\n",
    )
    assert lint_skill(skill) == []


def test_invalid_yaml_is_reported_without_crashing(tmp_path: Path) -> None:
    """A malformed metadata value produces a finding rather than a traceback."""
    skill = make_skill(tmp_path / "s")
    _ = write(
        skill,
        "SKILL.md",
        _FRONTMATTER.replace("license:", "metadata: [\nlicense:"),
    )
    findings = lint_skill(skill)
    assert len(findings) == 1
    assert findings[0].message == "invalid YAML in frontmatter"


def test_cli_exit_codes_and_output_format(tmp_path: Path) -> None:
    """Clean exits 0, findings exit 1 as path:line: message, bad usage exits 2."""
    clean = make_skill(tmp_path / "clean")
    dirty = make_skill(tmp_path / "dirty", "# Fixture \n")
    ok = run_lint(str(clean))
    assert ok.returncode == 0, ok.stdout + ok.stderr
    bad = run_lint(str(clean), str(dirty))
    assert bad.returncode == 1
    assert f"{dirty / 'SKILL.md'}:6: trailing whitespace" in bad.stdout
    missing = run_lint(str(tmp_path / "nope"))
    assert missing.returncode == EXIT_USAGE
    assert run_lint("--bogus").returncode == EXIT_USAGE


def _git(cwd: Path, *args: str) -> None:
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
    _ = subprocess.run(
        [
            "git",
            "-c",
            "user.name=Lint Test",
            "-c",
            "user.email=lint@example.test",
            *args,
        ],
        cwd=cwd,
        check=True,
        capture_output=True,
        env=env,
    )


def test_whitespace_attribute_is_honored_like_git_diff_check(tmp_path: Path) -> None:
    """Git whitespace attributes exempt verbatim fixtures and patches."""
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-q")
    _ = write(
        repo,
        ".gitattributes",
        "s/fixtures/** -whitespace\n*.patch whitespace=-trailing-space\n",
    )
    skill = make_skill(repo / "s")
    _ = write(skill, "fixtures/raw.txt", "a \nb")
    _ = write(skill, "fix.patch", " a \n \tb\n")
    _ = write(skill, "other.txt", "a \n")
    assert sorted(messages(lint_skill(skill))) == [
        "fix.patch:2: space before tab in indent",
        "other.txt:1: trailing whitespace",
    ]


def test_whitespace_attribute_holds_under_a_git_hook_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Hooks export GIT_DIR without GIT_WORK_TREE; root attributes still apply."""
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-q")
    _ = write(repo, ".gitattributes", "s/fixtures/** -whitespace\n")
    skill = make_skill(repo / "s")
    _ = write(skill, "fixtures/raw.txt", "a \n")
    monkeypatch.setenv("GIT_DIR", str(repo / ".git"))
    assert messages(lint_skill(skill)) == []


def test_no_arguments_lints_skills_changed_against_origin_main(
    tmp_path: Path,
) -> None:
    """Without arguments, changed and untracked current skills are checked."""
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-q", "-b", "main")
    _ = make_skill(repo / "skills/current/untouched", "# Old \n")
    _ = make_skill(repo / "skills/current/edited")
    _git(repo, "add", ".")
    _git(repo, "commit", "-qm", "base")
    _git(repo, "update-ref", "refs/remotes/origin/main", "HEAD")
    assert run_lint(cwd=repo).returncode == 0

    _ = write(repo, "skills/current/edited/SKILL.md", _FRONTMATTER + "# New \n")
    _ = make_skill(repo / "skills/current/fresh", f"A {EM_DASH} b.\n")
    _ = make_skill(repo / "skills/legacy/old", "# Old \n")
    result = run_lint(cwd=repo)
    assert result.returncode == 1
    out = result.stdout
    assert "skills/current/edited/SKILL.md:6: trailing whitespace" in out
    assert "skills/current/fresh/SKILL.md:6: U+2014 em dash" in out
    assert "untouched" not in out
    assert "legacy" not in out


def test_long_reference_needs_section_index(tmp_path: Path) -> None:
    """Long owned references expose their scope before deep content."""
    body = "# Ref\n\n" + "\n".join(f"line {n}" for n in range(101)) + "\n"
    skill = make_skill(tmp_path / "s", "# Fixture\n\n" + _READS_TABLE)
    _ = write(skill, "references/usage.md", body)
    assert messages(lint_skill(skill)) == [
        "usage.md:1: reference over 100 lines lacks a top section index"
    ]


def test_long_reference_accepts_contents_heading(tmp_path: Path) -> None:
    """A contents heading near the top satisfies the navigability rule."""
    body = (
        "# Ref\n\n## Contents\n\n- [Later](#later)\n\n"
        + "\n".join(f"line {n}" for n in range(101))
        + "\n"
    )
    skill = make_skill(tmp_path / "s", "# Fixture\n\n" + _READS_TABLE)
    _ = write(skill, "references/usage.md", body)
    assert lint_skill(skill) == []


def test_unresolved_relative_markdown_link_is_reported(tmp_path: Path) -> None:
    """Relative Markdown links resolve from the containing file."""
    body = "# Fixture\n\nSee [missing](references/missing.md).\n"
    skill = make_skill(tmp_path / "s", body)
    assert messages(lint_skill(skill)) == [
        "SKILL.md:8: unresolved relative Markdown link: references/missing.md"
    ]


def test_markdown_link_targets_external_anchor_and_code_are_ignored(
    tmp_path: Path,
) -> None:
    """External URLs, anchors, and inline-code examples are not filesystem links."""
    body = (
        "# Fixture\n\n[site](https://example.com) [anchor](#local) "
        "`[code](missing.md)`\n\n```text\n[fenced](missing.md)\n```\n"
    )
    assert lint_skill(make_skill(tmp_path / "s", body)) == []


def test_checkout_relative_public_invocation_is_reported(tmp_path: Path) -> None:
    """Operational prose cannot depend on the source checkout layout."""
    body = "# Fixture\n\nRun `uv run --script skills/current/fixture/scripts/cli.py`.\n"
    skill = make_skill(tmp_path / "s", body)
    assert messages(lint_skill(skill)) == [
        (
            "SKILL.md:8: checkout-relative public invocation; "
            "use <skill-dir>/scripts/cli.py"
        )
    ]


@pytest.mark.parametrize("state", ["current", "legacy"])
def test_own_checkout_path_is_reported_even_in_maintenance(
    tmp_path: Path, state: str
) -> None:
    """A skill that names its own directory breaks when the directory moves."""
    skill = make_skill(tmp_path / "s")
    _ = write(
        skill,
        "MAINTENANCE.md",
        f"# Upkeep\n\n    lint skills/{state}/s\n\nSee skills/{state}/s-other.\n",
    )
    assert messages(lint_skill(skill)) == [
        "MAINTENANCE.md:3: skill names its own checkout path; use <skill-dir>"
    ]


def test_own_lifecycle_state_is_reported(tmp_path: Path) -> None:
    """Moving the directory is the only record of a skill's state."""
    skill = make_skill(tmp_path / "s", "# Fixture\n\nWhile this skill is archived.\n")
    assert messages(lint_skill(skill)) == [
        "SKILL.md:8: skill states its own lifecycle state; remove it"
    ]


def test_lifecycle_words_about_other_things_pass(tmp_path: Path) -> None:
    """External products, APIs, and data may be archived or legacy."""
    body = (
        "# Fixture\n\nThis skill is used for archived releases and legacy APIs.\n"
        "The repository is archived. Inactive accounts are retired.\n"
    )
    assert lint_skill(make_skill(tmp_path / "s", body)) == []


def test_checkout_relative_validation_command_is_exempt(tmp_path: Path) -> None:
    """Repository validation prose may intentionally name the source checkout."""
    body = (
        "# Fixture\n\n## Validate\n\n"
        "uv run --script skills/current/galeno/scripts/cli.py "
        "gates skills/current/fixture --tests\n"
    )
    assert lint_skill(make_skill(tmp_path / "s", body)) == []


def test_reads_table_needs_its_heading(tmp_path: Path) -> None:
    """The routing table sits under one canonical heading."""
    table = "| Need | Read | When |\n|---|---|---|\n| a | `references/a.md` | b |\n"
    skill = make_skill(tmp_path / "s", "# Fixture\n\n## Follow-up reads\n\n" + table)
    _ = write(skill, "references/a.md", "# A\n")
    assert messages(lint_skill(skill)) == [f"SKILL.md:1: {READS_HEADING_MISSING}"]


@pytest.mark.parametrize("key", ["upstream", "commit", "branch", "provenance"])
def test_metadata_holds_only_author(tmp_path: Path, key: str) -> None:
    """Provenance lives in NOTICE.md or UPSTREAM.json, not frontmatter."""
    skill = make_skill(tmp_path / "s")
    _ = write(
        skill,
        "SKILL.md",
        _FRONTMATTER.replace(
            "license:", f"metadata:\n  author: anntnzrb\n  {key}: x\nlicense:"
        )
        + "# Fixture\n",
    )
    assert messages(lint_skill(skill)) == [
        (
            f"SKILL.md:1: frontmatter metadata key {key!r}; only 'author' is allowed,"
            " provenance belongs in NOTICE.md or UPSTREAM.json"
        )
    ]


def test_maintenance_section_in_skill_md_is_reported(tmp_path: Path) -> None:
    """Maintainer procedure stays out of the always-loaded entrypoint."""
    skill = make_skill(tmp_path / "s", "# Fixture\n\n## Maintenance\n\nBump it.\n")
    assert messages(lint_skill(skill)) == [
        "SKILL.md:8: maintenance section in SKILL.md; move it to MAINTENANCE.md"
    ]


def test_maintenance_file_is_not_a_bundled_doc(tmp_path: Path) -> None:
    """MAINTENANCE.md serves maintainers and needs no routing row."""
    skill = make_skill(tmp_path / "s")
    _ = write(skill, "MAINTENANCE.md", "# Maintenance\n")
    assert lint_skill(skill) == []


@pytest.mark.parametrize("name", ["README.md", ".python-version", ".gitignore"])
def test_forbidden_root_files_are_reported(tmp_path: Path, name: str) -> None:
    """Root files with a repository-wide owner are findings."""
    skill = make_skill(tmp_path / "s")
    _ = write(skill, name, "x\n")
    findings = messages(lint_skill(skill))
    assert len(findings) == 1
    assert findings[0].startswith(f"{name}:1: forbidden skill root file")


def test_nested_readme_is_allowed(tmp_path: Path) -> None:
    """Only the skill root reserves README.md; fixtures and references may use it."""
    skill = make_skill(tmp_path / "s", _READS_TABLE)
    _ = write(skill, "references/usage.md", "# Usage\n")
    _ = write(skill, "tests/fixtures/README.md", "# Fixture\n")
    assert lint_skill(skill) == []


def test_ruff_pin_must_match_gate_pin(tmp_path: Path) -> None:
    """Skill code that pins Ruff follows the gate toolchain pin."""
    version = "0.0.1"
    stale = f"ruff=={version}"  # built at runtime so lint skips this file
    skill = make_skill(tmp_path / "s")
    _ = write(skill, "scripts/cli.py", f'RUFF = "{stale}"\n')
    assert messages(lint_skill(skill)) == [
        f"cli.py:1: {stale} differs from the gate pin {RUFF}"
    ]
    _ = write(skill, "scripts/cli.py", f'RUFF = "{RUFF}"\n')
    assert lint_skill(skill) == []


def test_notice_under_references_is_not_a_bundled_doc(tmp_path: Path) -> None:
    """A port notice in references/ needs no routing table."""
    skill = make_skill(tmp_path / "s")
    _ = write(skill, "references/NOTICE.md", "# NOTICE\n")
    assert lint_skill(skill) == []


def test_reads_table_target_must_exist(tmp_path: Path) -> None:
    """A routed path that does not exist is a finding at its table line."""
    skill = make_skill(tmp_path / "s", "# Fixture\n\n" + _READS_TABLE)
    _ = write(skill, "references/other.md", "# Other\n")
    assert messages(lint_skill(skill)) == [
        "SKILL.md:12: follow-up read target not found: references/usage.md"
    ]


@pytest.mark.parametrize(
    "cell",
    [
        "`references/*.md`",
        "`references/model-snapshot-<date>.md`",
        "`references/`",
        "The upstream docs",
        "`skill://other/SKILL.md`",
        "`profile_rules` in the config",
    ],
)
def test_reads_table_skips_non_literal_targets(tmp_path: Path, cell: str) -> None:
    """Globs, placeholders, directories, prose, and URIs are not checked."""
    table = f"|Need|Read|When|\n|---|---|---|\n|a|{cell}|b|\n"
    skill = make_skill(
        tmp_path / "s", "# Fixture\n\n## Required follow-up reads\n\n" + table
    )
    _ = write(skill, "references/a.md", "# A\n")
    assert lint_skill(skill) == []


def test_symlink_in_skill_is_reported(tmp_path: Path) -> None:
    """Harness loaders and packagers treat links differently; reject them."""
    skill = make_skill(tmp_path / "s")
    outside = write(tmp_path, "outside.txt", "secret\n")
    (skill / "link.txt").symlink_to(outside)
    assert messages(lint_skill(skill)) == [
        "link.txt:1: symlink in skill; copy the file instead"
    ]


def test_license_with_inline_comment_is_accepted(tmp_path: Path) -> None:
    """The license rule reads the parsed value, not the raw line."""
    skill = make_skill(tmp_path / "s")
    _ = write(
        skill,
        "SKILL.md",
        _FRONTMATTER.replace(
            "license: AGPL-3.0-or-later", "license: AGPL-3.0-or-later  # SPDX"
        )
        + "# Fixture\n",
    )
    assert lint_skill(skill) == []


@pytest.mark.parametrize("name", ["scripts/run.sh", "run.ps1", "tools/x.bash"])
def test_shell_script_is_reported(tmp_path: Path, name: str) -> None:
    """Skills ship Python or Bun entrypoints, never shell wrappers."""
    skill = make_skill(tmp_path / "s")
    _ = write(skill, name, "echo hi\n")
    expected = "shell script in skill; use scripts/cli.py or src/main.ts"
    assert messages(lint_skill(skill)) == [f"{Path(name).name}:1: {expected}"]


def test_reads_target_is_checked_without_other_bundled_docs(tmp_path: Path) -> None:
    """Deleting the last routed reference still leaves a dangling row."""
    skill = make_skill(tmp_path / "s", "# Fixture\n\n" + _READS_TABLE)
    assert messages(lint_skill(skill)) == [
        "SKILL.md:12: follow-up read target not found: references/usage.md"
    ]


def test_reads_table_must_sit_directly_under_its_heading(tmp_path: Path) -> None:
    """A table under a later heading is not the routing table."""
    table = _READS_TABLE.replace(
        "## Required follow-up reads\n\n", "## Required follow-up reads\n\n## Other\n\n"
    )
    skill = make_skill(tmp_path / "s", "# Fixture\n\n" + table)
    _ = write(skill, "references/usage.md", "# Usage\n")
    assert messages(lint_skill(skill)) == [f"SKILL.md:1: {READS_HEADING_MISSING}"]


def test_reads_table_escaped_pipe_keeps_columns(tmp_path: Path) -> None:
    """An escaped pipe in Need does not shift the Read column."""
    table = _READS_TABLE.replace("| Usage |", "| A \\| B |").replace(
        "usage.md", "gone.md"
    )
    skill = make_skill(tmp_path / "s", "# Fixture\n\n" + table)
    _ = write(skill, "references/other.md", "# Other\n")
    assert messages(lint_skill(skill)) == [
        "SKILL.md:12: follow-up read target not found: references/gone.md"
    ]


def test_shell_script_is_reported_in_any_encoding(tmp_path: Path) -> None:
    """The suffix rule runs before undecodable files are skipped."""
    skill = make_skill(tmp_path / "s")
    _ = (skill / "run.ps1").write_bytes("Write-Host hello\n".encode("utf-16"))
    expected = "shell script in skill; use scripts/cli.py or src/main.ts"
    assert messages(lint_skill(skill)) == [f"run.ps1:1: {expected}"]


def test_symlinked_skill_md_is_reported_without_reading_it(tmp_path: Path) -> None:
    """A linked entrypoint is a finding, not a decode crash."""
    target = tmp_path / "target"
    _ = target.write_bytes(b"\xff\n")
    skill = tmp_path / "s"
    skill.mkdir()
    (skill / "SKILL.md").symlink_to(target)
    assert messages(lint_skill(skill)) == [
        "SKILL.md:1: symlink in skill; copy the file instead"
    ]


def test_symlink_in_hidden_directory_is_reported(tmp_path: Path) -> None:
    """Hidden directories ship too; their links are findings."""
    skill = make_skill(tmp_path / "s")
    hidden = skill / ".data"
    hidden.mkdir()
    (hidden / "link").symlink_to(skill / "SKILL.md")
    assert messages(lint_skill(skill)) == [
        "link:1: symlink in skill; copy the file instead"
    ]
