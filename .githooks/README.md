# Git hooks

Enable the hooks once per clone with `git config --local core.hooksPath .githooks`. They require Bun and uv.

- [pre-commit](pre-commit) checks staged whitespace. Only staged sync changes trigger dependency installation and static checks.
- [pre-push](pre-push) installs frozen sync dependencies and runs [local CI](../docs/ci.md#run-checks-locally).
