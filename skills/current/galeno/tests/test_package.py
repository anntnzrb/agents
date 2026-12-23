# Copyright (c) 2026 agents-sync. SPDX-License-Identifier: AGPL-3.0-or-later
"""Regression tests for skill package archive assembly."""

import os
import zipfile
from textwrap import dedent
from typing import TYPE_CHECKING

import pytest

from scripts.package_skill import package_skill

if TYPE_CHECKING:
    from pathlib import Path


def write_file(path: Path, content: str = "fixture\n") -> None:
    """Write one fixture file, creating its parent directories."""
    path.parent.mkdir(parents=True, exist_ok=True)
    _ = path.write_text(content, encoding="utf-8")


def valid_skill(tmp_path: Path) -> Path:
    """Create a minimal valid skill directory under tmp_path."""
    skill = tmp_path / "demo-skill"
    skill.mkdir()
    write_file(
        skill / "SKILL.md",
        dedent(
            """\
            ---
            name: demo-skill
            description: Use when testing package fixtures.
            ---

            # Demo skill
            """
        ),
    )
    write_file(skill / "scripts" / "tool.py", 'print("fixture")\n')
    return skill


def archive_members(archive: Path) -> set[str]:
    """Return the member names in one zip archive."""
    with zipfile.ZipFile(archive) as zip_file:
        return set(zip_file.namelist())


def test_package_excludes_development_artifacts_and_output_archive(
    tmp_path: Path,
) -> None:
    """Development artifacts never enter the archive, even when pre-existing."""
    skill = valid_skill(tmp_path)
    excluded_files = (
        ".git/config",
        ".hg/config",
        ".svn/entries",
        "__pycache__/tool.cpython-314.pyc",
        "node_modules/package/index.js",
        "nested/node_modules/package/index.js",
        ".venv/bin/python",
        ".pytest_cache/v/cache/lastfailed",
        ".ruff_cache/cache",
        ".env",
        ".env.local",
        ".DS_Store",
        "compiled.pyc",
        "evals/evals.json",
    )
    for relative in excluded_files:
        write_file(skill / relative)
    write_file(skill / ".env.example", "EXAMPLE=value\n")
    output_dir = skill / "dist"
    write_file(output_dir / "demo-skill.skill", "stale archive\n")

    result = package_skill(skill, output_dir)

    archive = output_dir / "demo-skill.skill"
    assert result == archive
    assert archive_members(archive) == {
        "demo-skill/.env.example",
        "demo-skill/SKILL.md",
        "demo-skill/scripts/tool.py",
    }


def test_package_rejects_a_symlink_without_creating_an_archive(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """A symlink is rejected by name before the output archive is opened."""
    skill = valid_skill(tmp_path)
    write_file(skill / "target.txt")
    link = skill / "linked.txt"
    link.symlink_to("target.txt")
    output_dir = tmp_path / "dist"

    result = package_skill(skill, output_dir)

    output = capsys.readouterr().out
    assert result is None
    assert "symlink" in output.lower()
    assert str(link) in output
    assert not (output_dir / "demo-skill.skill").exists()


@pytest.mark.skipif(not hasattr(os, "mkfifo"), reason="requires FIFO support")
def test_package_rejects_a_non_regular_file(tmp_path: Path) -> None:
    """A filesystem object that is neither a directory nor regular file fails."""
    skill = valid_skill(tmp_path)
    fifo = skill / "fixture.pipe"
    os.mkfifo(fifo)
    output_dir = tmp_path / "dist"

    result = package_skill(skill, output_dir)

    assert result is None
    assert not (output_dir / "demo-skill.skill").exists()


def test_package_deletes_a_partial_archive_when_a_write_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A mid-write failure does not leave a truncated .skill artifact behind."""
    skill = valid_skill(tmp_path)
    write_file(skill / "extra.txt")
    output_dir = tmp_path / "dist"
    real_write = zipfile.ZipFile.write

    def fail_after_first_write(
        zip_file: zipfile.ZipFile,
        filename: str | os.PathLike[str],
        arcname: str | os.PathLike[str] | None = None,
        compress_type: int | None = None,
        compresslevel: int | None = None,
    ) -> None:
        if zip_file.namelist():
            msg = "simulated write failure"
            raise OSError(msg)
        real_write(zip_file, filename, arcname, compress_type, compresslevel)

    monkeypatch.setattr(zipfile.ZipFile, "write", fail_after_first_write)

    result = package_skill(skill, output_dir)

    assert result is None
    assert not (output_dir / "demo-skill.skill").exists()


def test_package_skips_links_inside_excluded_directories(tmp_path: Path) -> None:
    """Bun bin links and virtualenv links are excluded, not rejected."""
    skill = valid_skill(tmp_path)
    write_file(skill / "node_modules" / "pkg" / "cli.js")
    (skill / "node_modules" / ".bin").mkdir()
    (skill / "node_modules" / ".bin" / "pkg").symlink_to("../pkg/cli.js")
    (skill / ".venv" / "bin").mkdir(parents=True)
    (skill / ".venv" / "bin" / "python").symlink_to("/usr/bin/python3")

    result = package_skill(skill, tmp_path / "dist")

    assert result is not None
    assert not any(
        "node_modules" in name or ".venv" in name for name in archive_members(result)
    )


def test_package_keeps_previous_archive_when_writing_fails(tmp_path: Path) -> None:
    """A failed write never deletes an archive it did not create."""
    skill = valid_skill(tmp_path)
    output_dir = tmp_path / "dist"
    output_dir.mkdir()
    previous = output_dir / "demo-skill.skill"
    _ = previous.write_text("previous\n", encoding="utf-8")
    output_dir.chmod(0o555)
    try:
        assert package_skill(skill, output_dir) is None
    finally:
        output_dir.chmod(0o755)
    assert previous.read_text(encoding="utf-8") == "previous\n"


def test_package_replaces_an_output_link_instead_of_writing_through(
    tmp_path: Path,
) -> None:
    """An output path that is a link never redirects the write to its target."""
    skill = valid_skill(tmp_path)
    output_dir = tmp_path / "dist"
    output_dir.mkdir()
    victim = tmp_path / "victim.txt"
    _ = victim.write_text("original\n", encoding="utf-8")
    (output_dir / "demo-skill.skill").symlink_to(victim)

    result = package_skill(skill, output_dir)

    assert result is not None
    assert not result.is_symlink()
    assert victim.read_text(encoding="utf-8") == "original\n"


def test_package_ships_directories_whose_names_match_file_globs(
    tmp_path: Path,
) -> None:
    """File globs such as *.pyc do not prune whole directories."""
    skill = valid_skill(tmp_path)
    write_file(skill / "assets.pyc" / "data.txt")
    result = package_skill(skill, tmp_path / "dist")
    assert result is not None
    assert "demo-skill/assets.pyc/data.txt" in archive_members(result)


def test_package_reports_an_output_directory_that_is_a_file(tmp_path: Path) -> None:
    """Output setup failures return None instead of raising."""
    skill = valid_skill(tmp_path)
    blocker = tmp_path / "dist"
    _ = blocker.write_text("not a directory\n", encoding="utf-8")
    assert package_skill(skill, blocker) is None
