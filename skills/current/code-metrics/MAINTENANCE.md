# code-metrics maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when updating the pinned tools.

The pins live in `PINS` in `scripts/cli.py`. No workflow tracks them: `UPSTREAM.json` follows one repository, and these pins span several.

To update, read the upstream log since each pin, smoke-test `crapper --no-coverage`, `mutator --scan`, and one `mutator` run on a scratch copy of a project, then replace the full commit hashes. `GRAMMARS` caps `tree-sitter-language-pack` because the tools do not; remove the cap when their `pyproject.toml` declares a compatible range.
