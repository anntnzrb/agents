# Background Bash

The initial exit code acknowledges a background job. Only its completion report gives the command's exit code. A wait and automatic delivery must never report the same result twice.

Jobs and logs belong to one session. Reloading stops managed jobs. Print and JSON sessions can exit before delivery, so they reject explicit background execution. Nested calls need the actual result and stay in the foreground.

The reaper relies on POSIX process groups and the inherited `PI_BG_OWNER` tag. A descendant that both leaves its group and clears its environment can escape cleanup.

## Live check

Drive the installed Pi CLI in RPC mode (`--mode rpc --no-session`) with this
extension loaded via `-e <absolute path to index.ts>` and keep stdin open until the background
completion has been delivered. Check three scenarios in the JSONL events:

1. A wasteful command, such as a per-line `grep` loop over a multi-million-line file, returns after
   the threshold; the agent stops it with `jobs kill` and runs a faster command.
2. A legitimately slow command keeps running while the agent completes other calls.
3. A `background: true` command whose agent ended its turn produces one `bg-result` message that
   starts a new turn.

Afterwards confirm with `pgrep` that no job processes remain.
