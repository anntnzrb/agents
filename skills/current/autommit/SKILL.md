---
name: autommit
description: "Use when asked to autommit, split changes into atomic commits, or create unattended git commits from local diffs."
license: AGPL-3.0-or-later
metadata:
  author: anntnzrb
---

# Autommit

Create the smallest honest set of commits from the current repository changes. One command owns the loop: it prepares the staged snapshot, asks a model for a plan, validates that plan against the same snapshot, gates broad plans through an independent atomicity critic, and creates the commits with compare-and-swap. The model plans. The CLI owns every mutation and every safety check.

An explicit request to `autommit`, automatically commit, or run the unattended atomic commit workflow authorizes local commit creation. It never authorizes push, force, reset, clean, stash, amend, or unrelated history edits.

## Public entrypoint

Requires uv and Git 2.36 or newer on Windows, macOS, or Linux.

```text
uv run --script <skill-dir>/scripts/cli.py [options] [context ...]
```

| Option | Meaning |
|---|---|
| `--repo PATH` | Target repository (default: current directory) |
| `--scope auto\|staged\|all` | `auto` reuses an existing staged snapshot and stages everything only when nothing is staged; `staged` requires an existing snapshot and never stages; `all` always stages everything (default: `auto`) |
| `--model`, `--base-url`, `--api-key`, `--timeout`, `--reasoning-effort` | Endpoint overrides that beat environment variables and the built-in defaults |
| `--base REV` | Rewrite mode only: rebuild the commits since this ancestor revision |
| `--smoke CMD` | Run one validation command in the temporary worktree after each commit (default: off) |
| `--dry-run` | Print the inventory and snapshot, call no model, create nothing; the mode's gate still runs |
| `--no-verify` | Skip the mode's gate. `run` checks staged whitespace and the repository pre-commit hook; `rewrite` checks introduced whitespace between the base and frozen tree, without running the hook. Both refuse with `hook_failed` (exit 4) before planning |
| `--json` | Emit one `autommit/v1` object on stdout; exit codes are unchanged |

Positional arguments and repeated `--context` values pass user intent to the planner unchanged.

Other subcommands: `cli.py models [--filter TEXT]` lists the model ids the configured endpoint advertises, so a model can be chosen before a run. `cli.py rewrite --base <rev>` is described under Modes. `run` stays the default when no subcommand is given.

Environment variables: `AUTOMMIT_MODEL`, `AUTOMMIT_FALLBACK_MODELS`, `AUTOMMIT_BASE_URL`, `AUTOMMIT_API_KEY`, `AUTOMMIT_TIMEOUT`, `AUTOMMIT_REASONING_EFFORT`, plus the `OPENAI_*` aliases.

Precedence: CLI flags, then environment variables, then the owner defaults in `lib/autommit/config.py` (`DEFAULT_MODEL`, `DEFAULT_FALLBACK_MODELS`, `DEFAULT_API_KEY`, `DEFAULT_REASONING_EFFORT`, `DEFAULT_TIMEOUT`).

Fallback is opt-in. On quota errors, rate limits, model cooldowns, or HTTP 503, autommit reports the provider error and tries the next configured model, if any. See `references/protocol.md` for retry rules. `AUTOMMIT_FALLBACK_MODELS` replaces the chain with a comma-separated list, and an empty value disables fallback. Use `cli.py models` to see which ids the gateway offers.

The default endpoint is `gateway.base_url` from the `agents.toml` that sync installs under `~/.local/share/agents/`; without it, pass `--base-url` or set `AUTOMMIT_BASE_URL`. With sync installed, a bare `cli.py` run needs no flag or variable. Change a default in the SSOT. Autommit creates no configuration file.

`keyless` is the conventional value for a gateway that accepts any key. Against an endpoint that requires a real key it produces `provider_error` with HTTP 401 or 403, not `missing_api_key`.

## Modes

| Mode | Command | Use it when |
| --- | --- | --- |
| Run | `cli.py [options]` | The staged snapshot is what should become commits |
| Rewrite | `cli.py rewrite --base <rev> [options]` | Committed and uncommitted changes since a revision must become logical commits again |

Rewrite freezes the current worktree, including uncommitted work, into a target tree, rebuilds the commits from `--base` inside a detached temporary worktree, and moves the branch only after the rebuilt tree equals that frozen tree. It never pushes, and the previous tip stays reachable through the reflog.

## Required follow-up reads

| Need | Read | When |
| --- | --- | --- |
| CLI contract, plan shape, exit codes, recovery | `references/protocol.md` | Before every run or recovery |
| Candidate model quality | `references/protocol.md` under “Model quality gate” | Before changing the primary model, fallback models or reasoning effort |
| Planner and critic contracts | `references/prompts.md` | Before changing plan rules or critique behavior |
| Rules, valves, message and inference policy | `references/philosophy.md` | Before changing limits, prompts, or critic behavior |

## Workflow

1. Read the required references the table names for the change.
2. Run the public entrypoint from the target repository. Prefer the default `--scope auto`.
3. Report the command output verbatim: created commits oldest to newest, or the exact structured error with its recovery point.
4. On failure, report the error code and the `operation.lock` or `recovery.json` path when the command names one. Do not repair state by hand.

## Invariants

- Partial hunk and line selections stage exact cumulative content. Detected edited text renames move original content first, then apply selectable edits at the new path; see the protocol for deletion anchors and whole-file limits.
- Never pass `--no-verify` unless the user asks for it. On `hook_failed`, report the gate output; do not repair the staged changes unasked.
- Never bypass `validate-plan`, critic gating, snapshot binding, the operation lock, receipt recovery, the temporary worktree, tree equality, or compare-and-swap creation.
- Never remove a stale lock automatically. Preserve evidence and state on every refusal or failure.
- Never replace this loop with direct `git add`, `git commit`, or `git update-ref` commands.
- Never push unless the user explicitly asks for it.

<critical>
The model plans; the CLI owns all mutation. A created tree must exactly equal the prepared index tree, or nothing is created.
</critical>
