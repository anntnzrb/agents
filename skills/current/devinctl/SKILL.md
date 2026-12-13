---
name: devinctl
description: "Use when delegating work to headless Devin CLI workers: spawn, steer, cancel, wait on, and collect parallel coding tasks."
license: AGPL-3.0-or-later
metadata:
  author: anntnzrb
---

# devinctl

Run Devin CLI agents as unattended background workers and control them from another agent. Each worker is a detached runner process that drives one `devin acp` session over the Agent Client Protocol. The parent agent writes the briefs, reads the results, and verifies them.

Workers run only on SWE-2.1 models. SWE-2.1 does not consume plan quota, so delegation saves the parent's quota. Every other model in the Devin catalog consumes quota, and the CLI cannot select one.

By default, workers run in bypass permission mode: full tool access, and they never wait for approval or answers.

## Orchestrator mode

When the user invokes this skill, prefer Devin workers for delegated work for the rest of the session. Your own tokens consume quota, and workers do not. devinctl adds an option; it does not replace your harness's subagents.

- When a task suits delegation, weigh devinctl workers ahead of built-in subagents that run on quota-consuming models. Use a built-in subagent when it fits the task better, for example when it needs tools or context that only your harness provides.
- Good worker tasks are ones a written brief can carry: codebase exploration, research in files, implementation, tests, builds, log digging, reviews, and second opinions.
- Keep the judgment yourself: understanding the request, splitting the work, writing briefs, reviewing results, integration, and reporting to the user.
- Maximize throughput. Launch one worker per independent task, whether that is 1 worker or 32. Your harness's own subagent caps do not apply, because workers run outside the harness.
- Do not block on workers. Launch them, keep working, and collect results when they finish.
- Verify each result against the real files or command output before you report it or build on it.

## When to use

- The user invokes the skill or asks to delegate to Devin.
- You want to offload bounded tasks with clear acceptance criteria, such as exploration, reviews, test runs, and refactors.
- You want to race several reasoning efforts on one brief, or split a task into slices that run in parallel.
- You want workers to keep running after your turn ends, so you can steer or cancel them later.

Do not delegate work that depends on the conversation. A worker sees only its brief and the files in its working directory.

## Prerequisites

- `devin` is on `PATH` and logged in. Check with `devin auth status`.
- `uv` is installed.

## Public entrypoint

```text
uv run --script <skill-dir>/scripts/cli.py <command> [options]
```

The CLI is built for agents. Every command prints compact JSON lines on stdout, and each line starts with a `type` field, such as `worker`, `status`, `delivery`, `removed`, `event`, or `error`. `schema` prints the JSON Schema of every record type. The exception is `result` without `--json`, which prints the worker's final text.

- On a non-zero exit, the last stdout line is `{"type":"error","code":...,"message":...}`. Branch on `code`.
- To save tokens, pass `--fields` to `status` and `inspect`, or use `status --format tsv` for a table.

## Commands

Launch and collect:

```text
cli.py run --cwd <repo> --prompt-file <brief.md>
cli.py run --effort high --effort xhigh --mesh --prompt "<brief>"
cli.py wait <id> <id> --all --timeout 1800
cli.py result <id>
```

Observe:

```text
cli.py status [<id>...]
cli.py inspect <id>
cli.py watch [<id>...] --until-done
cli.py tail <id> --follow
cli.py logs <id>
cli.py stats
```

Control:

```text
cli.py send <id> [<id>...] --prompt "<follow-up or steer>"
cli.py set <id> --effort high
cli.py cancel <id>... | --all
cli.py retry <id>
cli.py close <id>... | --all
cli.py rm <id>... [--force]
cli.py resume <id>... | --all
cli.py adopt <id>... | --all
```

Messages and setup:

```text
cli.py send --all --prompt "<broadcast>"
cli.py messages --to parent --follow
cli.py doctor
cli.py schema
```

- `inspect`: one worker in detail, with the running turn's tools and text so far, queued inbox items, the last turn, and recent events.
- `watch`: one line per state change, tool call, finished turn, message, or long silence. `--until-done` exits when every watched worker finishes.
- `stats`: token totals by effort and state, summed from every finished turn.
- `set --effort`: changes a worker's effort from its next turn on. The model gate checks the change.
- `retry`: sends the prompts of the last finished turn again as a new turn.
- `resume`: continues `suspended` workers in the same Devin session, with the instructions that were pending when they stopped.
- `adopt`: makes the current harness the owner of workers that are still running.
- `doctor`: starts a Devin session without a prompt, then reports the Devin version, login status, the model values the gate allows, and the gate result. `--full` adds every option Devin offers.

## Workflow

1. Write a brief that stands alone. State the goal, the files the worker owns, the acceptance criteria, the verification command, and the expected report. The runner adds a preamble that tells the worker no human will answer and that it must end with a report. At high efforts, workers tend to research and prototype for a long time before they write anything. For build tasks, tell the worker to write the deliverable first and then iterate on the checks.
2. Give each worker that writes files its own git worktree or directory through `--cwd`. In bypass mode a worker can edit files, run commands, and commit in its directory. State in the brief whether the worker may commit.
3. Launch with `run`. The command returns at once and prints one line per worker with `id`, `effort`, `model`, and `dir`. Keep the ids.
4. Block with `wait`, or poll `status` between other work. By default `wait` returns when any target finishes. Add `--all` to wait for every target. Exit code `124` means the timeout passed and the workers are still busy.
5. Read the outcome with `result <id>`. Check it against the real files, diffs, or command output before you build on it.
6. Continue a worker with `send`. A message sent during a running turn steers that turn. A message sent after the turn starts the next turn in the same Devin session. If the runner has exited, `send` starts a new runner that reloads the session.
7. Stop the current turn with `cancel`. Shut the worker down with `close`, then delete its state with `rm`.

## Lifetime and recovery

Each worker belongs to the harness process that launched it, such as Claude Code, Codex, oh-my-pi, or pi. The runner checks that owner every few seconds. When the owner exits, gracefully or not, the runner cancels the turn, stops Devin, and marks the worker `suspended`. No worker keeps running without its harness.

Every devinctl command also cleans up first, without model calls. It stops Devin processes whose runner died, frees concurrency slots of dead runners, and marks workers whose runner died as `suspended`.

After the harness restarts, or after a crash, a connection loss, or a quota stop:

1. Run `status` and look for `suspended` workers.
2. Run `resume --all` to continue them, or `close` the ones you no longer need.
3. Run `adopt` on workers that are still running, so that the new harness session owns them.

Devin connection errors are retried 3 times with backoff before a worker fails.

## Access, messaging, and recursion

Set each worker's reach at launch; the parent is never restricted.

- `--access write` (default) runs Devin in bypass mode. `--access read` runs it in plan mode, which removes the Devin subagent tool and tells the worker not to change files. Plan mode is advisory, not a sandbox: in a tested run, a `low` worker still wrote a file through the shell. When files must stay untouched, point the worker at a throwaway worktree or copy.
- `--talk none|parent|mesh` (default `parent`) limits who a worker may message. `--mesh` implies `mesh` and lists the sibling workers of that launch in the first prompt. A blocked send returns an error record with code `forbidden`.
- Inside a worker, devinctl allows only `send`, `messages`, `status`, `inspect`, `tail`, `result`, and `schema`. A worker can spawn workers only when launched with `--allow-spawn`, and nesting stops at depth 2. Devin's own subagents stay behind the model gate and `inspect` counts them.

`send` reports how each message reached its target: `injected` into a running turn, `woken` to start a turn on an idle worker, `revived` with a new runner, or `failed` for an unknown id. Messages from workers arrive framed as `[message <id> from <sender>]`. `send --all` sends a broadcast that workers do not reply to. Read messages to the parent with `messages --to parent` or follow them in `watch`.

## Wait without blocking your harness

`wait` and `watch --until-done` can run for a long time. Use your harness's background or streaming tool so you can keep working while workers run:

- Claude Code: stream `watch --until-done` through the `Monitor` tool to get one notification per worker event. For a single completion notice, run `wait` with `Bash` and `run_in_background: true`.
- Codex: start `watch --until-done` in a shell session. When the command yields, read new output with `write_stdin` and the returned session id.
- oh-my-pi: run `wait` or `watch --until-done` with `bash`. A long command becomes a background job, and the `wait` tool blocks on it.
- opencode: run the command with `shell`. A command that passes its timeout moves to the background, and the `wait` tool blocks on it for up to 270 seconds.
- pi and other harnesses without background commands: call `wait --timeout` with a timeout below the shell tool's limit, and repeat until the workers finish.

## Choose an effort

`--effort` accepts `low`, `medium`, `high`, `xhigh`, or `max` and sets the SWE-2.1 reasoning level. The default is `xhigh`. No effort consumes plan quota. Cognition trains every effort in one run with a cost penalty per level, and a higher effort plans, explores, and verifies more. A higher effort therefore spends more turns and more time, so match the effort to the task's complexity:

| Task | Effort |
| --- | --- |
| Lookups, file searches, listing call sites, running one command | `low` |
| A change the brief fully specifies: named files, exact behavior, a test command | `medium` |
| Exploration that traces code, summarizing logs, routine fixes | `high` |
| Open-ended feature work, multi-file refactors, reviews, debugging | `xhigh` |
| A task that failed at `xhigh`, or an unusually hard bug or investigation | `max` |

When you cannot judge the complexity, use `xhigh`. Use `max` rarely. It spends many more turns and tends to over-explore simple work. Do not use `low` for code changes: in a measured run it called more tools, took longest, and wrote the most convoluted fix. A precise brief buys more speed than a lower effort: spell out the files, behavior, and verification command, then use `medium` or `high`.

Watch for workers that take far longer than the task warrants. In `status`, compare `age` with the size of the task, and check that `last_tool` keeps changing. Devin emits no events while it generates a long file write, so several minutes of `idle_for` can mean steady output: check the files in the worker's directory before you call it stalled. Each steer makes the worker re-read its context, so do not steer a worker that is writing. If a simple task runs for minutes without progress, steer it with `send`, or `cancel` it and relaunch it with a lower effort or a smaller brief. Split a large build into several workers that own separate files; one worker writing thousands of lines is slow at any effort. If a low-effort worker returns a shallow or wrong result, relaunch it with a higher effort.

The runner pins the model to SWE-2.1 at standard speed. The faster speed tier and every other model consume quota, so the CLI has no option for them. If Devin reports any other model or speed, the worker fails with an error that starts with `model gate`.

## States

| State | Meaning |
| --- | --- |
| `pending` | The runner is starting or waits for a concurrency slot. |
| `running` | A turn is in progress. |
| `parked` | Devin's rate limit stopped the turn. The worker resumes after `park_until`. |
| `idle` | The last turn finished. The worker accepts `send`. |
| `failed` | The last turn ended in an error, a stall, or a timeout. The worker accepts `send`. |
| `closed` | The runner exited after `close`. |
| `suspended` | The harness that owned the worker exited, or the runner died. The turn was stopped. Continue it with `resume`. |

`wait` treats `idle`, `failed`, `closed`, and `suspended` as finished. Read `stop_reason` and `error` in `status` to learn why a turn ended:

- `stop_reason: "cancelled"`: a `cancel` stopped the turn.
- `error: "stalled"`: Devin sent nothing for `--idle-timeout` seconds.
- `error: "timeout"`: the turn ran longer than `--timeout` seconds.

## Limits

- Devin rate-limits SWE-2.1. When Devin reports the limit, the runner parks the worker until the reset time in the message and then tells the worker to continue. After 5 consecutive parks, the worker fails with `rate limited`.
- Concurrency adapts to Devin's rate limit. Up to `DEVINCTL_MAX_ACTIVE` turns run at once, default 32. When Devin rate-limits a worker, the shared limit halves. After a quiet period, it grows by one again. Workers above the limit wait in `pending` and start on their own, so launch every task at once and let the CLI pace them. `status` reports the current limit in a `throttle` record.
- Each worker's Devin session runs inside its runner's `devin acp` process. If a runner dies, its turn stops too, so no orphaned turn keeps editing files. `send` restarts the runner and reloads the session.
- Each turn has a wall-time limit of `--timeout` seconds, default 3600, and a silence limit of `--idle-timeout` seconds, default 600.
- Workers load the rules and `AGENTS.md` files that Devin is configured to read. Their reply style follows that configuration.
- Devin can start its own subagents. General subagents use the worker's model. Explore subagents and custom subagents without a `model` field use Devin's `agent.subagent_model` setting. Set that setting to a SWE-2.1 model. If Devin starts a subagent on any other model, the runner cancels the turn and the worker fails with `model gate: subagent=<model>`.

## State files

`DEVINCTL_HOME` holds all state. The default is `$XDG_STATE_HOME/devinctl`, then `%LOCALAPPDATA%\devinctl` on Windows, then `~/.local/state/devinctl`. Each worker has a `runs/<id>/` directory with these files:

- `status.json`: the current state, session id, token counts, last tool, and error.
- `turns.jsonl`: one record per finished turn with the prompt, final text, stop reason, and usage.
- `events.jsonl`: every protocol message in both directions.
- `runner.log`: runner and Devin stderr.

`messages.jsonl` in `DEVINCTL_HOME` logs every message sent with `send`.

## Exit codes

- `0`: success.
- `1`: runtime error, or `result` before any turn finished.
- `2`: usage error, such as an unknown id, an invalid name, or a missing prompt.
- `124`: `wait` timed out.
- `130`: `watch` or `messages --follow` was interrupted.
- `127`: the `devin` executable was not found.

## Required follow-up reads

| Need | Read | When |
| --- | --- | --- |
| Evidence behind the efforts, the model gate, and the rate limits | `references/model-snapshot-2026-12-12.md` | Before you change effort guidance, the gate, or rate-limit handling, or when Devin behaves differently from this file |
| Moving to a new SWE model or Devin CLI release | `MAINTENANCE.md` | Devin releases a new SWE model, or `doctor` reports a gate failure on a fresh install |

## Maintenance

Run these checks from the agents repository checkout after you change the skill:

```text
uv run --script skills/current/skill-creator/scripts/cli.py gates skills/current/devinctl --tests
uv run --script skills/current/skill-creator/scripts/cli.py quick-validate skills/current/devinctl
uv run --script skills/current/skill-creator/scripts/cli.py lint skills/current/devinctl
```

The end-to-end tests replace Devin with `tests/fakes/fake_devin.py` through `DEVINCTL_DEVIN`. They need no Devin account and no network.
