#!/usr/bin/env -S uv run --script
# Copyright (c) 2026 agents-sync. SPDX-License-Identifier: AGPL-3.0-or-later
# /// script
# requires-python = ">=3.14"
# dependencies = ["PyYAML>=6.0"]
# ///
"""Skill Packager - Creates a distributable .skill file of a skill folder.

Follows the packaging specification from packaging.md:
- .skill files are zip archives containing the skill folder
- Excludes version-control, dependency, cache, environment, and eval artifacts
- Rejects symlinks and non-regular files without dereferencing them
- Collects the full file list before opening the archive and removes partial
  archives when writing fails
- Validates the skill folder before packaging
"""

import contextlib
import fnmatch
import io
import os
import stat
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import Final

from scripts.quick_validate import validate_skill

if isinstance(sys.stdout, io.TextIOWrapper):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if isinstance(sys.stderr, io.TextIOWrapper):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
# Patterns to exclude when packaging skills.
EXCLUDE_DIRS: Final[set[str]] = {
    ".git",
    ".hg",
    ".pytest_cache",
    ".ruff_cache",
    ".svn",
    ".venv",
    "__pycache__",
    "node_modules",
}
EXCLUDE_GLOBS: Final[set[str]] = {"*.pyc"}
EXCLUDE_FILES: Final[set[str]] = {".DS_Store"}
# Directories excluded only at the skill root (not when nested deeper).
ROOT_EXCLUDE_DIRS: Final[set[str]] = {"evals"}
# A root child's archive path is <skill-name>/<child>.
_ROOT_CHILD_PARTS: Final[int] = 2


class _PackageTreeError(Exception):
    """Raised when the skill tree contains a file that cannot be packaged."""


def _is_env_file(name: str) -> bool:
    """Return True for dotenv files other than the distributable example."""
    return name == ".env" or (name.startswith(".env.") and name != ".env.example")


def should_exclude(rel_path: Path) -> bool:
    """Check if a path should be excluded from packaging."""
    parts = rel_path.parts
    if any(part in EXCLUDE_DIRS for part in parts):
        return True
    # rel_path is relative to skill_path.parent, so parts[0] is the skill
    # folder name and parts[1] (if present) is the first subdir.
    if len(parts) > 1 and parts[1] in ROOT_EXCLUDE_DIRS:
        return True
    name = rel_path.name
    if name in EXCLUDE_FILES or _is_env_file(name):
        return True
    return any(fnmatch.fnmatch(name, pat) for pat in EXCLUDE_GLOBS)


def _excluded_dir(rel_path: Path) -> bool:
    """Return True for a directory pruned from the archive, by name only."""
    parts = rel_path.parts
    return parts[-1] in EXCLUDE_DIRS or (
        len(parts) == _ROOT_CHILD_PARTS and parts[1] in ROOT_EXCLUDE_DIRS
    )


def _check_tree_entry(path: Path) -> None:
    """Reject a tree entry that cannot be safely represented in a zip.

    Uses lstat only, so a link is classified without following it.
    """
    mode = path.lstat().st_mode
    if stat.S_ISLNK(mode):
        msg = f"symlink is not allowed in the skill tree: {path}"
        raise _PackageTreeError(msg)
    if stat.S_ISDIR(mode) or stat.S_ISREG(mode):
        return
    msg = f"non-regular file is not allowed in the skill tree: {path}"
    raise _PackageTreeError(msg)


def _raise_walk_error(error: OSError) -> None:
    """Surface os.walk errors instead of silently omitting files."""
    raise error


def _collect_files(skill_dir: Path, skill_filename: Path) -> list[tuple[Path, Path]]:
    """Collect every includable regular file before opening the archive."""
    files: list[tuple[Path, Path]] = []
    for root, dirnames, filenames in os.walk(
        skill_dir,
        onerror=_raise_walk_error,
        followlinks=False,
    ):
        root_path = Path(root)
        # Prune excluded trees before inspecting them: dependency and virtualenv
        # directories legitimately hold links that never ship.
        dirnames[:] = [
            dirname
            for dirname in dirnames
            if not _excluded_dir((root_path / dirname).relative_to(skill_dir.parent))
        ]
        for dirname in dirnames:
            _check_tree_entry(root_path / dirname)
        for filename in filenames:
            file_path = root_path / filename
            _check_tree_entry(file_path)
            arcname = file_path.relative_to(skill_dir.parent)
            if file_path == skill_filename or should_exclude(arcname):
                print(f"  Skipped: {arcname}")
                continue
            files.append((file_path, arcname))
    return files


def _write_archive(
    files: list[tuple[Path, Path]], output_path: Path, skill_filename: Path
) -> bool:
    """Write the archive atomically; return False after reporting a failure.

    Writes a sibling temp archive and renames it over the target only on
    success: a failure keeps any previous archive, and the rename swaps an
    existing link or hard link instead of writing through it.
    """
    temp_path: Path | None = None
    try:
        output_path.mkdir(parents=True, exist_ok=True)
        fd, temp_name = tempfile.mkstemp(
            dir=output_path, prefix=f".{skill_filename.stem}.", suffix=".skill.tmp"
        )
        os.close(fd)
        temp_path = Path(temp_name)
        with zipfile.ZipFile(temp_path, "w", zipfile.ZIP_DEFLATED) as zipf:
            for file_path, arcname in files:
                zipf.write(file_path, arcname)
                print(f"  Added: {arcname}")
        _ = temp_path.replace(skill_filename)
    except (OSError, zipfile.LargeZipFile) as e:
        if temp_path is not None:
            with contextlib.suppress(OSError):
                temp_path.unlink(missing_ok=True)
        print(f"❌ Error creating .skill file: {e}")
        return False
    return True


def package_skill(
    skill_path: str | Path, output_dir: str | Path | None = None
) -> Path | None:
    """Package a skill folder into a .skill file.

    Args:
        skill_path: Path to the skill folder.
        output_dir: Optional output directory for the .skill file
            (defaults to current directory).

    Returns:
        Path to the created .skill file, or None if error.

    """
    raw_skill_dir = Path(skill_path)
    if raw_skill_dir.is_symlink():
        print(f"❌ Error: symlink is not allowed in the skill tree: {raw_skill_dir}")
        return None
    skill_dir = raw_skill_dir.resolve()

    # Validate skill folder exists
    if not skill_dir.exists():
        print(f"❌ Error: Skill folder not found: {skill_dir}")
        return None

    if not skill_dir.is_dir():
        print(f"❌ Error: Path is not a directory: {skill_dir}")
        return None

    # Determine output location
    skill_name = skill_dir.name
    output_path = Path(output_dir).resolve() if output_dir else Path.cwd()

    skill_filename = output_path / f"{skill_name}.skill"

    try:
        files = _collect_files(skill_dir, skill_filename)
    except _PackageTreeError as e:
        print(f"❌ Error: {e}")
        return None
    except OSError as e:
        print(f"❌ Error scanning skill files: {e}")
        return None

    # Checked after the lstat walk, so a linked SKILL.md is rejected unread.
    if not (skill_dir / "SKILL.md").is_file():
        print(f"❌ Error: SKILL.md not found in {skill_dir}")
        return None

    # Run validation before packaging
    print("🔍 Validating skill...")
    valid, message = validate_skill(skill_dir)
    if not valid:
        print(f"❌ Validation failed: {message}")
        print("   Please fix the validation errors before packaging.")
        return None
    print(f"✅ {message}\n")

    if not _write_archive(files, output_path, skill_filename):
        return None

    print(f"\n✅ Successfully packaged skill to: {skill_filename}")
    return skill_filename


_MIN_ARGV_LEN: Final[int] = 2
_PACKAGE_CLI: Final[str] = "uv run --script <skill-dir>/scripts/cli.py package"


def main() -> None:
    """Package a skill from command-line arguments."""
    if len(sys.argv) < _MIN_ARGV_LEN:
        print(f"Usage: {_PACKAGE_CLI} <path/to/skill-folder> [output-directory]")
        print("\nExample:")
        print(f"  {_PACKAGE_CLI} skills/public/my-skill")
        print(f"  {_PACKAGE_CLI} skills/public/my-skill ./dist")
        sys.exit(1)

    skill_path = sys.argv[1]
    output_dir = sys.argv[2] if len(sys.argv) > _MIN_ARGV_LEN else None

    print(f"📦 Packaging skill: {skill_path}")
    if output_dir:
        print(f"   Output directory: {output_dir}")
    print()

    result = package_skill(skill_path, output_dir)
    sys.exit(0 if result is not None else 1)


if __name__ == "__main__":
    main()
