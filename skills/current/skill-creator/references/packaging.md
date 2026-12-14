# Packaging Details

Read this file when the user wants an installable `.skill` artifact, packaging validation, or package handoff details.

## Entry point

Cross-platform command form:

```text
uv run --script <skill-dir>/scripts/cli.py ...
```

Set `<skill-dir>` to this skill directory. NEVER rely on shell sourcing, executable bits, or shebang dispatch.

## Validation and package commands

```bash
uv run --script <skill-dir>/scripts/cli.py quick-validate <path-to-skill-folder>
uv run --script <skill-dir>/scripts/cli.py package <path-to-skill-folder>
```

## Archive contents

A `.skill` file is a zip archive whose entries are `<skill-name>/...`. The packager collects the complete file list before opening the archive. If validation or collection fails, no archive is created; if writing fails midway, the partial archive is deleted.

Excluded entries: any path component named `.git`, `.hg`, `.svn`, `__pycache__`, `node_modules`, `.venv`, `.pytest_cache`, or `.ruff_cache`; files named `.env` or matching `.env.*` except `.env.example`; `.DS_Store`; `*.pyc`; the root `evals/` directory; and the output `.skill` file itself when its output directory is inside the skill tree.

Packaging fails with the offending path when the skill tree contains a symlink or a non-regular file. Symlinks are detected with metadata-only checks and are never dereferenced.

## Updating an existing skill

When packaging an update, preserve the original skill identity: keep the directory name and `name` frontmatter unchanged so the output replaces the expected skill rather than creating a new sibling skill. If the installed source is read-only, copy it to a writable temp directory, edit the copy, then package from the copy. If direct output writes fail due to permissions, stage the `.skill` in `<temp-dir>` first and copy it to the requested destination.

## Package and present

If the `present_files` tool is unavailable, skip presentation. If it is available, package the skill and present the `.skill` file:

```bash
uv run --script <skill-dir>/scripts/cli.py package <path-to-skill-folder>
```

Tell the user the resulting `.skill` file path so they can install it.
