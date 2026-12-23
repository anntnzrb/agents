# Global Options

Key flags available on every `vercel` command:

- `--help` / `-h`: show help for the command
- `--debug` / `-d`: enable debug output
- `--cwd DIR`: override working directory
- `--scope SCOPE` / `-S`: run against a team without switching the current one
- `--project NAME_OR_ID`: select the project without relying on the linked directory
- `--token TOKEN`: auth token (prefer `VERCEL_TOKEN` env var instead)
- `--non-interactive`: suppress interactive prompts; the default when the CLI detects an agent

Many commands also accept `--yes` / `-y` to skip setup prompts. It does not approve removals for agents: those need `--confirm-name <name>` after a person approves.

Prefer `VERCEL_TOKEN` env var over `--token` to avoid leaking secrets in shell history.
