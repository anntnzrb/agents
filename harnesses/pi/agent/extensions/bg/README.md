# Background Bash

Overrides `bash` using Pi's own definition and result formatter so the main agent is never blocked
by a long command. A command still running after the threshold (default ten seconds) moves to the
background with its process group intact; fast commands return the ordinary Bash result. No
widgets, dependencies, persistent PID adoption, or polling loop are involved.

The short threshold is deliberate. A command that runs long is often the wrong approach (a per-line
shell loop, a scan of a binary); handing control back lets the agent judge it and replace it instead
of blocking on it. A much shorter one backfires: commands that finish within a few more seconds then
cost an extra `jobs wait` turn, because the agent's next step usually needs their result.

## Use

Let Bash run normally, or add `background: true` to start immediately. A backgrounded call returns
Bash's normal result shape: the output so far, the session-local job ID, the full log path, and
the output size. An automatic move also tells the agent to stop the command if a faster approach
exists, unless it writes, pushes, or deploys. A `timeout` set on the call still applies in the
background. The exit code describes the acknowledgement, not the still-running command.

When a job exits, its report is sent as a `bg-result` steering message: it reaches a working agent
at its next turn boundary and starts a new turn when the agent is idle. While the agent works, the
extension holds the report until `turn_end`, just before Pi polls steering, because a queued message
cannot be withdrawn: a `jobs wait` in the same turn can still claim it. A result held by an aborted
or failed turn is delivered at `agent_settled`. Reports that settle together are coalesced. A report
carries the actual exit code, whether the call's timeout or the job limit killed it, the duration,
and head/tail output with exact omitted byte and newline counts; it reads only both ends of the log,
never the whole file. Process output is fenced as untrusted data, with terminal escape sequences and
control bytes removed.

`jobs` accepts `action: "list" | "output" | "kill" | "wait"` and an optional `id`:

- `list`: running and settled jobs with their runtime, output size, command, and log path.
- `output`: requires an ID; optional byte `offset` starts a bounded read. The result's
  `details.offset` and text report the next byte offset. Advance it to read only new bytes.
- `kill`: requires an ID; sends SIGTERM to the process group, then SIGKILL once the group exits or
  after three seconds.
- `wait`: blocks without inference until the named job, or any unconsumed job, settles. Optional
  `timeout` is in seconds, default 30, at most 270, just under a five-minute prompt cache lifetime;
  on timeout it returns each job's runtime, output size, and last lines written since the previous
  look so the agent can re-judge it, and tells an agent with nothing else to do to end its turn.
  Without an ID it also covers Bash calls from the same batch that have not moved to the background
  yet. It returns early when a steering message is
  queued; the jobs keep running. A follow-up does not end a wait: Pi holds it until the run settles,
  so waking for it would end every later wait at once. Pi exposes only whether any message is
  pending, so the extension counts steering from the `input` event's `streamingBehavior` and
  resets the count at each `turn_start`, when Pi folds queued steering into the turn. A wait ends
  early only while that count is positive and a message is pending. Cancellation does not consume a
  result.

Each result reaches the agent once: a result returned by `wait`, or a job stopped with `kill`, is
not also delivered automatically, and `wait` on an already delivered job returns a short notice
instead of the report.

Foreground commands beginning with `sleep` of five seconds or longer (including `s`, `m`, `h`, and
`d` suffixes) are rejected: use `jobs wait` when blocked, or do other work while the result is
pending.

To wait on an external condition such as CI, run a watcher with `background: true` that exits when
the condition holds (`gh pr checks <pr> --watch --fail-fast >/dev/null; gh pr checks <pr>`, or
`until <check>; do sleep 30; done`) and end the turn. The shell polls; the agent spends tokens only
when the watcher exits.

## Settings and lifetime

Pi's merged settings supply optional `bg.thresholdMs` (how long a command runs in the foreground
before it moves to the background) and `bg.maxJobMs` (hard limit per job). The defaults live in
[`index.ts`](index.ts). Set only values that differ from the defaults; a project
`.pi/settings.json` can override them in trusted projects. Each call reads the merged settings, so a
change applies after sync and `/reload`. This extension never writes settings. Pi's shell path and
command prefix remain respected.

Commands are captured from launch into private temporary logs. Eight live managed commands fill
capacity; further calls use Pi's ordinary foreground executor. Print/JSON/no-UI sessions also use
the ordinary executor, and reject explicit background requests because those sessions may exit
before completion delivery (upstream #10029). Nested calls, such as Bash run from a codemode
script, stay in the foreground because the caller needs the command's own result. Background
execution requires POSIX process groups and an interactive or RPC context with UI support.

Output is written to the log with backpressure, so a fast producer waits on the disk instead of
growing Pi's memory. The hard maximum kills the process group. Session shutdown kills active
groups, waits for them, and removes the log directory. Logs and IDs are session-local;
reload/resume never adopts old PIDs. A job whose shell exited settles once its pipes go quiet, even
if a detached descendant still holds them.

No job outlives Pi. The first background job starts [`reaper.sh`](reaper.sh), a small `/bin/sh`
process whose stdin Pi holds open. However Pi exits (quit, Ctrl+C, closed terminal, SIGTERM,
SIGHUP, or SIGKILL), the kernel closes that pipe, and the reaper sends SIGTERM and then, after one
second, SIGKILL to every live job group, then removes the log directory and exits. Every job also
carries `PI_BG_OWNER=<tag>` in its environment, so the reaper also kills processes that left their
group with `setsid`. A process that clears its own environment and leaves its group is the only
remaining escape.
After publishing, `/reload` or restart Pi to load changes; reload stops existing managed jobs.

## Validate

Run the Pi harness tests from the repository root:

```sh
uv run --script .github/scripts/ci.py harness pi
```

For a live check, drive the installed Pi CLI in RPC mode (`--mode rpc --no-session`) with this
extension loaded via `-e <absolute path to index.ts>` and keep stdin open until the background
completion has been delivered. Check three scenarios in the JSONL events:

1. A wasteful command, such as a per-line `grep` loop over a multi-million-line file, returns after
   the threshold; the agent stops it with `jobs kill` and runs a faster command.
2. A legitimately slow command keeps running while the agent completes other calls.
3. A `background: true` command whose agent ended its turn produces one `bg-result` message that
   starts a new turn.

Afterwards confirm with `pgrep` that no job processes remain.

The test suite also kills a host process with SIGKILL and checks that its jobs, including a
`setsid` escapee, and its log directory are gone.
