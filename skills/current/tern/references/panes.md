# Sessions, panes, and commands

Read this before scripting Tern blocks beyond the core recipe in `SKILL.md`: layout changes, key input, process inspection, event streams, or output in other formats. Behavior marked "observed" was verified on Tern 0.9.54, and `MAINTENANCE.md` lists how to re-check it.

## Contents

- [Model and selectors](#model-and-selectors)
- [Window targeting](#window-targeting)
- [Create blocks](#create-blocks)
- [Drive a block](#drive-a-block)
- [Wait](#wait)
- [Read output and state](#read-output-and-state)
- [Arrange what the user sees](#arrange-what-the-user-sees)
- [Close and clean up](#close-and-clean-up)
- [Event stream](#event-stream)
- [JSON shapes](#json-shapes)

## Model and selectors

A window shows one session at a time. A session holds tabs, and a tab holds blocks (panes) in a split tree. The session daemon keeps every program running while no window shows it, between windows, and across `tern restart`.

`BLOCK` is an id, `@focused`, a title, or a program name, optionally scoped as `SESSION/BLOCK`. Titles and program names change as programs run, and `@focused` is whatever the user focused last. Use `SESSION/ID` with the id a `--json` command returned. `SESSION` is a session name.

`--json` on any scripting command prints what it found or did.

## Window targeting

Every command acts on one window's sessions: `--window KEY`, else the window whose sessions hold `$TERN_PANE`, else the window of `$TERN_WINDOW_KEY`, else the first window. The first window's key is the empty string (`--window ""`). `tern inspect` shows each window's key.

## Create blocks

```text
tern new session NAME [LAUNCH]          a session with one tab
tern new tab [SESSION] [LAUNCH]         a tab; default: the session shown
tern split BLOCK right|down [LAUNCH]    a block beside BLOCK
LAUNCH = [--cwd DIR] [--keep-open] [--end-on-success] [-- COMMAND...]
```

- Without `-- COMMAND`, the block runs the user's default shell with Tern's shell integration.
- `COMMAND` runs without a shell. Write `-- sh -c 'A | B > FILE'` for pipes, redirects, `&&`, and globs. An unquoted `|` after `--` pipes the output of `tern` itself.
- A block whose program exits with status 0 closes unless `--keep-open` is set. A `wait` or `capture` on a closed block fails with status 1 (`no block is called`). Set `--keep-open` whenever you will wait on or read the block.
- With `--end-on-success`, exit status 0 ends the whole session, and windows showing it go back to their previous session. Any other status leaves the block to read.
- `new session` returns `{"session", "tab", "block"}` and does not change what any window shows (observed as `shown: false`).
- `new tab` without `--cwd` starts in the caller's working directory (observed), not the session's.
- `new tab` and `split` into a session a window shows appear on the user's screen. Create them in your own session.
- Blocks of a session no window shows run at 80x24 (observed). Wide output wraps there. Prefer commands that print one record per line or JSON.

## Drive a block

```text
tern run BLOCK COMMAND...                 types COMMAND, then Enter
tern send BLOCK text TEXT                 types TEXT without Enter
tern send BLOCK paste TEXT                pastes TEXT as a bracketed paste
tern send BLOCK keys COMBO...             key presses, such as Enter or ctrl+c
tern send BLOCK mouse press|release|move COL ROW [--button B] [--mods M]
tern keep-open BLOCK on|off
```

- `run` types into whatever has the terminal: a shell prompt, a REPL, or a running program. It returns at once, so follow it with `wait`.
- Key names: `ctrl+c` and `Ctrl+C` work. `C-c` fails with `unknown key` and exit 1 (observed).
- In a shell with Tern's ACP setting on, a typed `claude`, `codex`, `copilot`, or `agy` line opens a chat instead of the CLI. See `references/agents.md`.

## Wait

```text
tern wait BLOCK [--until exit|prompt|idle=MS] [--timeout SECONDS]
```

| Mode | Returns when | Exit status |
| --- | --- | --- |
| `exit` | The block's program exits | The program's status |
| `prompt` | The shell reports a prompt (OSC 133) | 0, or the finished command's status |
| `idle=MS` | No output for MS milliseconds | 0 |

Every mode exits 124 when `--timeout` runs out.

- `exit` is exact. Launch one-shot work as the block's own command (`new tab ... -- COMMAND`) and wait with `exit`.
- `prompt` times out when the prompt spans two lines, that is, when a newline sits between its OSC 133;A and 133;B marks (observed with raw marks from `sh`, a plain bash `PS1`, and starship's default two-line prompt). One-line prompts work in any shell. The user's prompt decides the outcome, so use `prompt` only when the probe reports `"prompt_wait_usable": true`.
- `idle` is a heuristic, so a quiet command such as `sleep` or a slow network call looks finished. Use it for REPLs and interactive programs, with an MS that exceeds their pauses, and confirm the result in the captured text.
- To get an exit status from a command in a long-lived shell, print it: `run BLOCK 'COMMAND; echo "rc=$?"'`, wait, then capture and read `rc=`.

## Read output and state

```text
tern capture BLOCK [--html|--ansi] [--scrollback] [--surfaces]
tern process BLOCK [--json]
tern ls [--json]
tern inspect [--json]
tern whoami [--json]
```

- `capture` prints the visible screen as text. `--scrollback` adds history, `--json` wraps the text as `{"block", "text"}`, `--ansi` keeps escape sequences raw, and `--html` renders styled HTML. `--surfaces` adds the main-region text of native surfaces, such as an agent chat, to text and HTML.
- `capture` works on an exited block kept open.
- `process --json` returns `{pane, child, group, foreground}`. `child` is the block's own program and `foreground` the process that has the terminal, each with `pid`, `name`, `argv`, and `cwd`. `foreground.pid == child.pid` means the shell is back at its prompt or reading input.
- `ls` lists sessions, tabs, blocks, and the split tree. `inspect` adds every pane (`cols`, `rows`, `working`, `quiet_ms`, `exited`) and every connected client.
- `whoami` prints the identity chain of the current pane, with one hop per local login or remote connection.

## Arrange what the user sees

Run these only when the user asked to see or rearrange something.

```text
tern focus BLOCK                              its window shows it
tern rename SESSION|BLOCK NAME                a session, or a block's tab
tern move BLOCK below|above|left-of|right-of BLOCK
tern move BLOCK tab N|new-tab
tern move BLOCK window KEY [--whole-tab]      into a new tab of that window
tern pip BLOCK [--over BLOCK] [--corner tl|tr|bl|br]
tern dock BLOCK [left|right|up|down]          a picture in picture back into the split
tern open [--split right|down|--tab|--preview] [--wait] PATH[:LINE[:COL]]...
```

- `open` shows files in file blocks beside the calling block. `--wait` returns when every opened block closes: 0 when each was saved or clean, 1 when unsaved changes were discarded. `EDITOR='tern open --wait'` makes Tern the editor for `git commit`.
- `move ... window` keeps programs running.

## Close and clean up

```text
tern close BLOCK
tern kill session SESSION
```

- `kill session` ends every program in it. Kill only sessions you created.
- Kept-open blocks and their sessions stay until closed. A probe or task session left behind keeps its programs alive in the daemon.

## Event stream

```text
tern events [--filter KIND,...]       JSON lines until interrupted
```

- The stream covers every session of the window, including the user's. Filter to your pane ids and do not record other panes' titles or paths.
- Kinds observed: `client_connected`, `client_left`, `layout_changed`, `pane_spawned`, `pane_exited` (with `status`), `pane_closed`, `pane_resized`, `title_changed`. Command start and finish did not appear (observed); use `wait` for completion.
- Run it as a background process with a bound, such as `timeout 10 tern events`, and parse lines as they arrive.

## JSON shapes

These shapes were observed. Fields may grow.

```json
{"session": 81604378625, "tab": 81604378626, "block": 81604378627}
```

`new session --json`. `new tab --json` and `split --json` return the same keys, and `run --json` returns `{"block"}`.

```json
{"sessions": [{"id": 1, "name": "Default", "shown": true, "tabs": [{"id": 3, "number": 1, "shown": true, "blocks": [{"id": 2, "title": "~", "cwd": "/home/me", "program": "/bin/bash", "exited": null, "keep_open": false, "focused": true, "live": true}], "splits": {"Leaf": 2}}]}], "detached": []}
```

`ls --json`. `exited` holds the exit status once the program ends.
