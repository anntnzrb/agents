# Copyright (c) 2026
"""Executable contracts for the skill-creator quick validator."""

import subprocess
from pathlib import Path
from typing import Final

import pytest

SKILL: Final[Path] = Path(__file__).resolve().parents[1]
CLI: Final[Path] = SKILL / "scripts" / "cli.py"

_VALID_FRONTMATTER: Final[str] = """---
name: fixture-skill
description: Use when checking skill metadata.
---
"""


def write_skill(root: Path, frontmatter: str | None) -> Path:
    """Create a fixture skill directory with the given frontmatter."""
    root.mkdir(parents=True, exist_ok=True)
    if frontmatter is not None:
        _ = (root / "SKILL.md").write_text(
            f"{frontmatter}\n# Fixture\n", encoding="utf-8"
        )
    return root


def run_validate(*targets: Path) -> subprocess.CompletedProcess[str]:
    """Invoke the quick-validate dispatcher entry point."""
    return subprocess.run(
        ["uv", "run", "--quiet", "--script", CLI, "quick-validate", *targets],
        cwd=SKILL,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )


def test_valid_skill_passes(tmp_path: Path) -> None:
    """Valid fixture skill passes quick validation."""
    result = run_validate(write_skill(tmp_path / "fixture-skill", _VALID_FRONTMATTER))
    assert result.returncode == 0
    assert "Skill is valid!" in result.stdout


def test_batch_validates_each_directory_and_identifies_failures(tmp_path: Path) -> None:
    """An invalid skill anywhere in a batch must fail the command."""
    first = write_skill(tmp_path / "fixture-skill", _VALID_FRONTMATTER)
    second = write_skill(
        tmp_path / "other", _VALID_FRONTMATTER.replace("fixture-skill", "other")
    )
    assert run_validate(first, second).returncode == 0
    broken = write_skill(tmp_path / "broken", None)
    result = run_validate(first, broken, second)
    assert result.returncode == 1
    assert str(broken) in result.stdout
    assert "SKILL.md not found" in result.stdout


@pytest.mark.parametrize("name", ["", "   "])
def test_empty_name_fails(tmp_path: Path, name: str) -> None:
    """Empty and whitespace-only names fail the public validator."""
    frontmatter = _VALID_FRONTMATTER.replace("fixture-skill", f'"{name}"')
    result = run_validate(write_skill(tmp_path / "fixture-skill", frontmatter))
    assert result.returncode == 1
    assert "Name must not be empty" in result.stdout


def test_name_must_match_directory(tmp_path: Path) -> None:
    """A valid name in the wrong directory is rejected."""
    result = run_validate(write_skill(tmp_path / "different-skill", _VALID_FRONTMATTER))
    assert result.returncode == 1
    assert "must match skill directory 'different-skill'" in result.stdout


@pytest.mark.parametrize(
    "description",
    [
        "",
        "   ",
        "A toolkit for reviewing code.",
        "Use whenever reviewing code.",
        "Use when",
    ],
)
def test_description_without_trigger_fails(tmp_path: Path, description: str) -> None:
    """Empty descriptions and synopsis wording fail the public validator."""
    frontmatter = f'---\nname: fixture-skill\ndescription: "{description}"\n---\n'
    result = run_validate(write_skill(tmp_path / "invalid-trigger", frontmatter))
    assert result.returncode == 1
    assert "trigger" in result.stdout.lower()


@pytest.mark.parametrize(
    "description",
    [
        "Use when reviewing a PR.",
        "Use for Advent of Code puzzles.",
        "Use before refactoring code.",
        "Use when you need a comprehensive toolkit.",
    ],
)
def test_trigger_openers_pass(tmp_path: Path, description: str) -> None:
    """Trigger grammar passes without claiming to judge semantic quality."""
    frontmatter = f'---\nname: fixture-skill\ndescription: "{description}"\n---\n'
    result = run_validate(write_skill(tmp_path / "fixture-skill", frontmatter))
    assert result.returncode == 0


def test_description_angle_brackets_fail(tmp_path: Path) -> None:
    """Trigger wording does not bypass the existing character restriction."""
    frontmatter = (
        '---\nname: fixture-skill\ndescription: "Use when reviewing <PR>."\n---\n'
    )
    result = run_validate(write_skill(tmp_path / "brackets", frontmatter))
    assert result.returncode == 1
    assert "angle brackets" in result.stdout


def test_missing_skill_md_fails(tmp_path: Path) -> None:
    """Missing SKILL.md fails quick validation."""
    target = tmp_path / "empty"
    target.mkdir(parents=True, exist_ok=True)
    result = run_validate(target)
    assert result.returncode == 1
    assert "SKILL.md not found" in result.stdout


def test_missing_frontmatter_fails(tmp_path: Path) -> None:
    """Missing frontmatter fails quick validation."""
    result = run_validate(write_skill(tmp_path / "bare", "# No frontmatter\n"))
    assert result.returncode == 1


def test_long_description_fails(tmp_path: Path) -> None:
    """Overlong description fails quick validation."""
    frontmatter = "---\nname: fixture-skill\ndescription: " + "x" * 161 + "\n---\n"
    result = run_validate(write_skill(tmp_path / "long", frontmatter))
    assert result.returncode == 1
    assert "too long" in result.stdout


def test_bad_name_fails(tmp_path: Path) -> None:
    """Non-kebab-case name fails quick validation."""
    frontmatter = "---\nname: Not_Kebab\ndescription: Fixture.\n---\n"
    result = run_validate(write_skill(tmp_path / "name", frontmatter))
    assert result.returncode == 1
    assert "kebab-case" in result.stdout


def test_unexpected_key_fails(tmp_path: Path) -> None:
    """Unexpected frontmatter key fails quick validation."""
    frontmatter = _VALID_FRONTMATTER.replace("---\n", "---\nbogus: 1\n", 1)
    result = run_validate(write_skill(tmp_path / "key", frontmatter))
    assert result.returncode == 1
    assert "Unexpected key" in result.stdout


@pytest.mark.parametrize(
    "closing",
    ["--- junk", "----", "---oops"],
)
def test_closing_delimiter_must_stand_alone(tmp_path: Path, closing: str) -> None:
    """A closing line with trailing text is not a frontmatter delimiter."""
    frontmatter = _VALID_FRONTMATTER.removesuffix("---\n") + closing
    result = run_validate(write_skill(tmp_path / "fixture-skill", frontmatter))
    assert result.returncode == 1
    assert "frontmatter" in result.stdout.lower()


def test_opening_delimiter_must_stand_alone(tmp_path: Path) -> None:
    """An opening line with trailing text is not a frontmatter delimiter."""
    frontmatter = "---yaml" + _VALID_FRONTMATTER.removeprefix("---")
    result = run_validate(write_skill(tmp_path / "fixture-skill", frontmatter))
    assert result.returncode == 1


def test_duplicate_key_fails_with_its_line(tmp_path: Path) -> None:
    """A repeated key would silently replace the trigger; reject it."""
    frontmatter = _VALID_FRONTMATTER.replace(
        "---\n", "---\nname: fixture-skill\ndescription: Use when overridden.\n", 1
    ).replace("name: fixture-skill\n", "", 1)
    result = run_validate(write_skill(tmp_path / "fixture-skill", frontmatter))
    assert result.returncode == 1
    assert "duplicate key 'description'" in result.stdout.lower()
    assert "line 4" in result.stdout


def test_duplicate_nested_key_fails(tmp_path: Path) -> None:
    """Duplicate keys inside metadata are rejected too."""
    frontmatter = _VALID_FRONTMATTER.replace(
        "---\n", "---\nmetadata:\n  author: a\n  author: b\n", 1
    )
    result = run_validate(write_skill(tmp_path / "fixture-skill", frontmatter))
    assert result.returncode == 1
    assert "duplicate key 'author'" in result.stdout.lower()


def test_non_string_key_fails(tmp_path: Path) -> None:
    """Numeric keys produce a finding, not a traceback."""
    frontmatter = _VALID_FRONTMATTER.replace("---\n", "---\n1: x\n", 1)
    result = run_validate(write_skill(tmp_path / "fixture-skill", frontmatter))
    assert result.returncode == 1
    assert "Traceback" not in result.stderr
    assert "key" in result.stdout.lower()


@pytest.mark.parametrize(
    ("line", "message"),
    [
        ('disable-model-invocation: "true"', "disable-model-invocation"),
        ("disable-model-invocation: yes", "disable-model-invocation"),
        ("license: false", "license"),
        ("compatibility: false", "compatibility"),
        ("metadata: anntnzrb", "metadata"),
        ("metadata:\n  author: 3", "metadata"),
    ],
)
def test_field_types_are_checked(tmp_path: Path, line: str, message: str) -> None:
    """Harness YAML parsers coerce loosely typed values differently; reject them."""
    frontmatter = _VALID_FRONTMATTER.replace("---\n", f"---\n{line}\n", 1)
    result = run_validate(write_skill(tmp_path / "fixture-skill", frontmatter))
    assert result.returncode == 1
    assert message in result.stdout.lower()


_TYPED_FIELDS: Final[str] = """---
disable-model-invocation: true
license: AGPL-3.0-or-later
metadata:
  author: someone
compatibility: Requires uv.
"""


def test_typed_optional_fields_pass(tmp_path: Path) -> None:
    """Correctly typed optional fields stay valid."""
    frontmatter = _VALID_FRONTMATTER.replace(
        "---\n",
        _TYPED_FIELDS,
        1,
    )
    result = run_validate(write_skill(tmp_path / "fixture-skill", frontmatter))
    assert result.returncode == 0, result.stdout


@pytest.mark.parametrize(
    "line",
    [
        "metadata: &a {author: *a}",
        "metadata: &m {author: a}",
        "disable-model-invocation: !!bool yes",
        "disable-model-invocation: !!bool maybe",
        "<<: {compatibility: x}",
        "metadata: {<<: [{author: a, author: b}]}",
    ],
)
def test_anchors_tags_and_merge_keys_fail(tmp_path: Path, line: str) -> None:
    """Features harness parsers resolve differently fail cleanly, never crash."""
    frontmatter = _VALID_FRONTMATTER.replace("---\n", f"---\n{line}\n", 1)
    result = run_validate(write_skill(tmp_path / "fixture-skill", frontmatter))
    assert result.returncode == 1
    assert "Traceback" not in result.stderr
    assert "Invalid YAML in frontmatter" in result.stdout


def test_impossible_date_fails_without_traceback(tmp_path: Path) -> None:
    """Constructor errors outside YAMLError become validation failures."""
    frontmatter = _VALID_FRONTMATTER.replace(
        "---\n", "---\ncompatibility: 2025-02-30\n", 1
    )
    result = run_validate(write_skill(tmp_path / "fixture-skill", frontmatter))
    assert result.returncode == 1
    assert "Traceback" not in result.stderr


def test_nested_non_string_key_names_its_line(tmp_path: Path) -> None:
    """A numeric key inside metadata is reported at its own line."""
    frontmatter = _VALID_FRONTMATTER.replace("---\n", "---\nmetadata:\n  2: foo\n", 1)
    result = run_validate(write_skill(tmp_path / "fixture-skill", frontmatter))
    assert result.returncode == 1
    assert "non-string key '2' at line 3" in result.stdout


def test_null_compatibility_fails(tmp_path: Path) -> None:
    """A present compatibility key must hold a string."""
    frontmatter = _VALID_FRONTMATTER.replace("---\n", "---\ncompatibility: null\n", 1)
    result = run_validate(write_skill(tmp_path / "fixture-skill", frontmatter))
    assert result.returncode == 1
    assert "compatibility" in result.stdout.lower()


def test_non_utf8_skill_md_fails_without_traceback(tmp_path: Path) -> None:
    """Undecodable bytes are a validation failure."""
    skill = tmp_path / "fixture-skill"
    skill.mkdir()
    _ = (skill / "SKILL.md").write_bytes(b"---\nname: \xff\n---\n")
    result = run_validate(skill)
    assert result.returncode == 1
    assert "not UTF-8" in result.stdout
