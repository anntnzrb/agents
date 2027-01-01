---
name: clankctl
description: "Use when delegating parallel coding tasks to headless agent workers (Devin SWE, Pi on any model): spawn, steer, message, wait on, and collect results."
license: AGPL-3.0-or-later
metadata:
  author: anntnzrb
---

# clankctl

Run headless coding-agent CLIs as unattended background workers and control them from another agent. Each worker is a detached runner process that drives one agent session through a backend. The parent agent writes the briefs, reads the results, and verifies them. The control surface, state, and records are the same for every backend.

## Backends

| Backend | Agent | Models | Pick it for |
| --- | --- | --- | --- |
| `devin` (default) | `devin acp` | SWE-2.1 only, pinned by a model gate | Work that should not spend quota: SWE-2.1 at standard speed is free |
| `pi` | `pi --mode rpc` | Any model Pi can reach; `--model provider/id`, else Pi's default | Work that needs a specific model or provider |

- Choose with `run --backend devin|pi`. A worker keeps its backend for life.
- `--effort` maps to each backend's reasoning control: Devin's SWE-2.1 effort variant, Pi's `--thinking` level.
- `--model` applies to `pi` only. Devin rejects it, because the gate allows only SWE-2.1 and most other Devin models consume quota.
- Workers never wait for approval: Devin runs in bypass mode, Pi has no approval prompts, and the runner dismisses Pi extension dialogs.
- Backend specifics, including the Devin model gate and Pi session files, are in `references/backends.md`.

## Orchestrator mode

When the user invokes this skill, prefer clankctl workers for delegated work for the rest of the session. Devin workers save the parent's quota; Pi workers let you pick the model. clankctl adds an option; it does not replace your harness's subagents.

- When a task suits delegation, weigh clankctl workers ahead of built-in subagents that run on quota-consuming models. Use a built-in subagent when it fits the task better, for example when it needs tools or context that only your harness provides.
- Good worker tasks are ones a written brief can carry: codebase exploration, research in files, implementation, tests, builds, log digging, reviews, and second opinions.
- Keep the judgment yourself: understanding the request, splitting the work, writing briefs, reviewing results, integration, and reporting to the user.
- Launch one worker per independent task, but run at most 2 Devin workers at once. Devin rate-limits its free models, and 4 to 5 parallel agents have hit that limit. Launch the next Devin worker when one finishes. Your harness's own subagent caps do not apply, because workers run outside the harness.
- Do not block on workers. Launch them, keep working, and collect results when they finish.
- Verify each result against the real files or command output before you report it or build on it.

Do not delegate work that depends on the conversation. A worker sees only its brief and the files in its working directory.

## Prerequisites

- `bun` is installed.
- The backend's CLI is on `PATH` and logged in. Check with `doctor --backend devin` or `doctor --backend pi`.

## Public entrypoint

```text
bun run <skill-dir>/src/main.ts <command> [options]
```

The CLI is built for agents. Every command prints compact JSON lines on stdout, and each line starts with a `type` field, such as `worker`, `status`, `delivery`, `removed`, `event`, or `error`. `schema` prints the JSON Schema of every record type. For plain text, use `result` without `--json` or `status --format tsv`. `tail --raw` prints the underlying event log.

- On a non-zero exit, the last stdout line is `{"type":"error","code":...,"message":...}`. Branch on `code`.
- To save tokens, pass `--fields` to `status` and `inspect`, or use `status --format tsv` for a table.

## Commands

```text
run --backend devin|pi [--model provider/id] --cwd <repo> --prompt-file <brief.md>   launch; repeat --effort to fan out; --mesh links siblings
wait <id>... [--all] [--timeout 600]              block until any (or all) finish; 124 on timeout
result <id> [--json]                               last finished turn
status [<id>...] | inspect <id> | watch [<id>...] --until-done | tail <id> --follow | logs <id> | stats
send <id>... | --all | parent --prompt "<text>"    steer a running turn or start the next one
set <id> --effort xhigh | cancel <id>... | --all | retry <id> | close <id>... | --all | rm <id>... [--force]
resume <id>... | --all | adopt <id>... | --all | messages --to parent --follow | doctor [--backend pi] [--full] | schema
```

- `inspect`: the running turn's tools and text so far, queued inbox items, the last turn, and recent events.
- `watch`: one line per state change, tool call, finished turn, message, or long silence. `--until-done` exits when every watched worker finishes.
- `set --effort`: changes a worker's effort from its next turn on.
- `retry`: sends the prompts of the last finished turn again as a new turn.
- `resume`: continues `suspended` workers in the same session, with the instructions that were pending when they stopped. `adopt`: makes the current harness the owner of workers that are still running.
- `doctor`: starts the backend without a prompt, then reports its version, login, current model, and gate result. `--full` lists every Devin model option.

## Workflow

1. Write a brief that stands alone: the goal, the files the worker owns, the acceptance criteria, the verification command, and the expected report. The runner adds a preamble that tells the worker no human will answer and that it must end with a report. At high efforts, workers research and prototype for a long time; for build tasks, tell the worker to write the deliverable first and then iterate on the checks.
2. Give each worker that writes files its own git worktree or directory through `--cwd`. A writing worker can edit files, run commands, and commit in its directory. State in the brief whether the worker may commit.
3. Launch with `run`. It returns at once with one `worker` line per worker (`id`, `backend`, `effort`, `model`, `dir`). Keep the ids.
4. Block with `wait`, or poll `status` between other work. `wait` returns when any target finishes; add `--all` for every target.
5. Read the outcome with `result <id>` and check it against the real files, diffs, or command output.
6. Continue a worker with `send`. A message sent during a running turn steers that turn; after the turn it starts the next turn in the same session. If the runner has exited, `send` starts a new runner that reloads the session.
7. Stop the current turn with `cancel`. Shut the worker down with `close`, then delete its state with `rm`.

## Lifetime and recovery

Each worker belongs to the harness process that launched it. The runner checks that owner every few seconds; when the owner exits, the runner cancels the turn, stops the agent, and marks the worker `suspended`. Every command first cleans up without model calls: it stops agent processes whose runner died, frees their concurrency slots, and marks those workers `suspended`.

After a harness restart, crash, connection loss, or quota stop: run `status`, then `resume --all` (or `close` what you no longer need), and `adopt` workers that are still running. Connection errors are retried 3 times with backoff before a worker fails.

## Access, messaging, and recursion

- `--access write` (default) gives the worker its backend's full tool set. `--access read` tells the worker not to change files and removes its write tools: Devin runs plan mode, Pi drops `edit` and `write`. Read access is advisory, not a sandbox, because shell tools stay: point a read-only worker at a throwaway worktree when files must stay untouched.
- `--talk none|parent|mesh` (default `parent`) limits who a worker may message. `--mesh` implies `mesh` and lists the siblings of that launch in the first prompt. A blocked send returns an error record with code `forbidden`.
- Inside a worker, only `send`, `messages`, `status`, `inspect`, `tail`, `result`, and `schema` are allowed. A worker spawns workers only with `--allow-spawn`, and nesting stops at depth 2.
- `send` reports how each message arrived: `injected` into a running turn, `woken` to start a turn on an idle worker, `revived` with a new runner, or `failed`. Worker messages arrive framed as `[message <id> from <sender>]`. `send --all` is a broadcast that workers do not reply to. Read messages to the parent with `messages --to parent` or in `watch`.

## Wait without blocking your harness

Run `wait` or `watch --until-done` through your harness's background tool so you keep working:

- Claude Code: stream `watch --until-done` through `Monitor`, or run `wait` with `Bash` and `run_in_background: true`.
- Codex: start `watch --until-done` in a shell session and read new output with `write_stdin`.
- oh-my-pi: run `wait` with `bash`; a long command becomes a background job that the `wait` tool blocks on.
- opencode: run the command with `shell`; past its timeout it moves to the background and a completion notification arrives.
- pi and harnesses without background commands: call `wait --timeout` below the shell tool's limit and repeat.

## Choose an effort

`--effort` accepts `low`, `medium`, `high`, `xhigh`, or `max` (default `xhigh`). A higher effort plans, explores, and verifies more, so it spends more turns and time. On `pi`, the effort also scales token cost, and Pi clamps it to what the model supports.

Choose between two levels. Use another one only when the user asks for it.

| Task | Effort |
| --- | --- |
| Lookups, searches, running commands, summarizing logs, and small changes the brief fully specifies: named files, exact behavior, a test command | `medium` |
| Everything else, and any task whose complexity you cannot judge | `xhigh` |

- When a worker's result is wrong, take over instead of relaunching the task. A precise brief buys more speed than a lower effort.
- Watch for workers that run far longer than the task warrants: compare `age` in `status` with the task size and check that `last_tool` keeps changing. An agent can emit no events while it generates a long file write, so check the worker's directory before calling it stalled. Each steer makes the worker re-read its context, so do not steer a worker that is writing. Split a large build into workers that own separate files.

## States

| State | Meaning |
| --- | --- |
| `pending` | The runner is starting or waits for a concurrency slot. |
| `running` | A turn is in progress. |
| `parked` | A rate limit stopped the turn. The worker resumes after `park_until`. |
| `idle` | The last turn finished. The worker accepts `send`. |
| `failed` | The last turn ended in an error, a stall, or a timeout. The worker accepts `send`. |
| `closed` | The runner exited after `close`. |
| `suspended` | The owning harness exited, or the runner died. Continue with `resume`. |

`wait` treats `idle`, `failed`, `closed`, and `suspended` as finished. `stop_reason: "cancelled"` means `cancel` stopped the turn; `error: "stalled"` means no events for `--idle-timeout` seconds (default 600); `error: "timeout"` means the turn passed `--timeout` seconds (default 3600).

## Limits and state

- Concurrency adapts to rate limits: up to `CLANKCTL_MAX_ACTIVE` turns run at once across all backends (default 32), the shared limit halves on a rate limit and grows by one after a quiet period. Workers above the limit wait in `pending`. The default does not enforce the cap of 2 Devin workers, so keep to it when you launch. After 5 consecutive rate-limit parks, a worker fails with `rate limited`.
- Workers load the rules and `AGENTS.md` files that the backend agent is configured to read.
- `CLANKCTL_HOME` holds all state (default `$XDG_STATE_HOME/clankctl`, then `%LOCALAPPDATA%\clankctl`, then `~/.local/state/clankctl`). Each worker has `runs/<id>/` with `status.json`, `turns.jsonl`, `events.jsonl` (every protocol message), and `runner.log`. `messages.jsonl` logs every `send`.
- `CLANKCTL_DEVIN` and `CLANKCTL_PI` override the backend commands, as shell-quoted command lines.
- Exit codes: `0` success, `1` runtime error, `2` usage error or unknown id, `124` wait timeout, `127` agent executable missing, `130` interrupted.

## Required follow-up reads

| Need | Read | When |
| --- | --- | --- |
| Backend launch flags, the Devin model gate, Pi sessions and models | `references/backends.md` | Before choosing `--model`, when a backend behaves unexpectedly, or when `doctor` reports a gate failure |
| Evidence behind the Devin efforts, model gate, and rate limits | `references/devin-snapshot-2026-12-12.md` | Before you change Devin effort guidance, the gate, or rate-limit handling |
| Moving to a new SWE model, Devin CLI, or Pi release, or adding a backend | `MAINTENANCE.md` | A backend releases a change, or `doctor` reports a gate failure on a fresh install |
