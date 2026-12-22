# Sessions, panes, and commands

Read this before scripting Tern blocks beyond the core recipe in `SKILL.md`: layout changes, key input, process inspection, event streams, or output in other formats.

## Contents

- [Model and selectors](#model-and-selectors)
- [Windows and WSL](#windows-and-wsl)
- [Window targeting](#window-targeting)
- [Create blocks](#create-blocks)
- [Drive a block](#drive-a-block)
- [Wait](#wait)
- [Read output and state](#read-output-and-state)
- [Arrange what the user sees](#arrange-what-the-user-sees)
- [Close and clean up](#close-and-clean-up)
- [Parked blocks](#parked-blocks)
- [Sleeping panes](#sleeping-panes)
- [Clipboard, databases, windows, and recordings](#clipboard-databases-windows-and-recordings)
- [Event stream](#event-stream)
- [JSON shapes](#json-shapes)

## Model and selectors

A window shows one session at a time. A session holds tabs, and a tab holds blocks (panes) in a split tree. The session daemon keeps every program running while no window shows it, between windows, and across `tern restart`.

`BLOCK` is an id, `@focused`, a title, or a program name, optionally scoped as `SESSION/BLOCK`. Titles and program names change as programs run, and `@focused` is whatever the user focused last. Use `SESSION/ID` with the id a `--json` command returned. `SESSION` is a session name.

`--json` on any scripting command prints what it found or did.

## Windows and WSL

- From WSL with Tern installed on Windows, `tern` is not on the Linux `PATH`; call `tern.exe`, which talks to the Windows daemon (observed).
- Blocks run Windows programs through the Windows default shell, such as `pwsh.exe -c`. Reach Linux with `-- wsl.exe -e sh -c 'COMMAND'`.
- Through PowerShell, a failing program's exit status reaches `wait --until exit` as 1, not its own value (observed). When the exact status matters, print it inside the command (`...; echo "rc=$?"`) and read it from `capture`.
- With `cmd.exe` as the shell, words containing spaces or operators go to the program as separate arguments, without `cmd` interpreting them.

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
- Tern quotes the `COMMAND` words for the user's login shell and runs them as `SHELL -c 'LINE'`, so each word reaches the program literally while the shell's startup files still set `PATH` and the environment. The block reports the shell's exit status, which POSIX shells pass through unchanged. Write `-- sh -c 'A | B > FILE'` for pipes, redirects, `&&`, and globs. An unquoted `|` after `--` pipes the output of `tern` itself.
- Set `--keep-open` whenever you will wait on or read a block. A window can close it after exit 0 even though a daemon alone retains it. A `wait` or `capture` on a closed block fails with status 1 (`no block is called`).
- With `--end-on-success`, exit status 0 ends the whole session, and windows showing it go back to their previous session. Any other status leaves the block to read.
- `new session` returns `{"session", "tab", "block"}`. It leaves an existing session selected (`shown: false` on the new one). On an empty daemon the first session is selected instead.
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
| `prompt` | The shell reports a prompt (OSC 133) | 0 on prompt detection, even after a failed command in bash |
| `idle=MS` | No output for MS milliseconds | 0 |

Every mode exits 124 when `--timeout` runs out.

- `exit` is exact. Launch one-shot work as the block's own command (`new tab ... -- COMMAND`) and wait with `exit`.
- `prompt` detects OSC 133;A and 133;B on one line or across a newline (observed). Use it in the default shell only when the probe reports `"prompt_wait_usable": true`.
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
- A command that a command lens renders as a native view, such as `git status` typed at a shell prompt, still captures as the text a plain terminal would show; `--ansi` gives its raw bytes.
- With `--surfaces`, a block whose program draws a full-page surface (an omp or ACP chat) captures that surface's text instead of the terminal grid.
- `process --json` returns `{pane, child, group, foreground}`. `child` is the block's own program and `foreground` the process that has the terminal, each with `pid`, `name`, `argv`, and `cwd`. `foreground.pid == child.pid` means the shell is back at its prompt or reading input.
- `ls` lists sessions, tabs, blocks, and the split tree. Each block carries `cols`, `rows`, `exited`, `keep_open`, `hibernated`, `keep_awake`, `focused`, and `live`. `inspect` adds every pane (`working`, `quiet_ms`) and every connected client.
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

## Parked blocks

```text
tern park BLOCK                           out of its tab, its program running
tern unpark BLOCK [SESSION] [--no-focus]  back in a new last tab of SESSION
```

- Parking keeps the program running. If you park the last block in a tab, Tern removes the tab. Blocks that require a dedicated tab, such as a Workplane, cannot be parked.
- `unpark` brings it back in a new last tab of SESSION (id or name), else of the session it was parked from, and the window shows it there. `--no-focus` leaves the tab and focus as they are.
- Both act through the window on this machine that shows the session, and fail when none is open. Both change what the user sees; run them only when asked.
- `ls --json` lists parked blocks in their session's `parked` array, quiet ones oldest first.

## Sleeping panes

```text
tern hibernate BLOCK                  stop its program, keep its screen
tern wake BLOCK                       run it again
tern keep-awake BLOCK on|off          exempt it from automatic hibernation
```

- With Settings › Agents › Hibernate idle panes on (experimental, off by default), the daemon stops idle panes to free memory. Only a pane whose program can provably resume sleeps: an omp session, an ACP chat, or a program that reported a resume command (OSC 7577). A plain shell never sleeps. Quick terminal sessions never hibernate.
- A sleeping pane shows its last screen, and `capture` still reads it. Typing into it or `wake` restarts the program, which finds `TERN_HIBERNATE_RESUME` set.
- Set `keep-awake on` on an agent chat you drive, so it does not sleep between your calls. `ls --json` reports `hibernated` and `keep_awake` per block.
- A long-lived program of your own can become resumable with the [Program Resume Protocol](https://www.superlogical.com/rex/docs/build/program-resume) (OSC 7577). Tern sets the authentication token in `OSC7577_TOKEN` for the first process on each pane.

## Clipboard, databases, windows, and recordings

```text
tern copy [TEXT...]                   TEXT, else standard input, to the clipboard
tern db PATH|--project FILE [--read-only] [--sql FILE]... [--table T] [--import-csv FILE]...
tern reopen [KEY...] [--json]         reopen windows whose sessions Tern keeps
tern quick                            show or hide the quick terminal
tern record [DIR] | tern record stop  record this window's session into DIR
```

- `copy` writes the clipboard of the machine whose window shows the pane: from a remote host or over ssh, the machine the user sits at. It replaces what the user copied, so run it only when asked.
- `db` opens a SQLite database or `.sqbpro` project in a database block. Each `--sql` file runs against it in order. `--split right|down` or `--tab` places it. Use `--read-only` unless the user asked for changes.
- `reopen`, `quick`, and `db` change what the user sees. Run them only when asked.
- `record` captures everything each daemon sends the window, every pane's scrollback, and every key typed, passwords included. Run it only when the user asks, and treat the recording as private. `tern film DIR` renders a recording as video (`references/hosts-and-config.md`, section "Developer tooling").

## Event stream

```text
tern events [--filter KIND,...]       JSON lines until interrupted
```

- The stream covers every session of the window, including the user's. Filter to your pane ids and do not record other panes' titles or paths.
- Kinds: `client_connected`, `client_left`, `pane_spawned`, `pane_resized`, `pane_closed`, `pane_exited` (with `status`), `layout_changed`, `title_changed`, `cwd_changed`, `bell`, `pane_hibernated`, and `pane_woke`; `--filter all` selects every kind. The stream carries no command start, command finish, or agent state events; use `wait` for completion.
- Run it as a background process with a bound, such as `timeout 10 tern events`, and parse lines as they arrive.

## JSON shapes

These shapes were observed. Fields may grow.

```json
{"session": 81604378625, "tab": 81604378626, "block": 81604378627}
```

`new session --json`. `new tab --json` and `split --json` return the same keys, and `run --json` returns `{"block"}`.

```json
{"sessions": [{"id": 1, "name": "Default", "shown": true, "tabs": [{"id": 3, "number": 1, "name": null, "shown": true, "zoomed": false, "blocks": [{"id": 2, "title": "~", "cwd": "/home/me", "program": "/bin/bash", "cols": 80, "rows": 24, "exited": null, "keep_open": false, "hibernated": false, "keep_awake": false, "focused": true, "live": true}], "splits": {"Leaf": 2}}], "parked": []}], "detached": []}
```

`ls --json`. `exited` holds the exit status once the program ends. Each session's `parked` array holds its parked blocks, and `detached` only panes no tab holds and no session parks. Special blocks add their own keys, and `end_on_success` appears only when set.
