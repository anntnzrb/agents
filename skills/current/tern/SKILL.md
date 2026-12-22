---
name: tern
description: "Use when scripting the Tern terminal: tern CLI sessions, panes, run/wait/capture, Tern browser blocks, ACP agent chats, remote hosts, or plugins."
license: AGPL-3.0-or-later
---

# Tern

Tern is an open-source (MIT) multiplexing terminal with a session daemon, developed at [`stencil-hq/tern`](https://github.com/stencil-hq/tern). Its `tern` command line scripts sessions, tabs, and blocks (panes) in a running Tern, drives its browser blocks, and prints its manual. Use it to run commands in panes you own and collect exact results, to show the user a file or page, and to inspect what runs where.

For multiplexers other than Tern, use their own tools. For a browser outside Tern, use a standalone browser automation tool.

## Preconditions

1. `tern --version` succeeds. After an update, run the probe below before relying on any wait mode.
2. Manual lookups and offscreen scenarios need no live session. Read `references/hosts-and-config.md`. Use plain `tern docs` for lookups because `--pane` can start Tern.
3. Before scripting live sessions, check `tern ls --json`. Report errors. If `sessions` is empty, stop before creating a hidden session. Tern selects the first session and keeps it even after `kill session`. Never start Tern with bare `tern`, `tern DIR`, or `tern -e`, which open windows.
4. For session commands, target the window with `--window KEY`. Otherwise Tern uses the window holding `$TERN_PANE`, then `$TERN_WINDOW_KEY`, then the first window.

The recipes assume macOS or Linux with a POSIX `sh`. On Windows, read `references/panes.md`, section "Windows and WSL", first.

The installed binary is the authority on syntax: `tern COMMAND --help` and `tern docs search WORD...` print the manual of the Tern installed. For internals or behavior the manual leaves open, read the source at the tag of the installed version (`references/hosts-and-config.md`, section "Source and issues").

## Rules

- For live pane automation, create a session with `tern new session NAME --keep-open --json`. It runs hidden and leaves the user's view alone. Pick a NAME unique to the task.
- Address blocks as `SESSION/ID` with the ids `--json` returned. For `tern agents transcript` and `tern agents wait`, use the numeric id alone in the target window. `@focused`, titles, and program names can resolve to the user's panes.
- Type into, close, move, hibernate, or kill blocks and sessions you did not create only when the user asked for that exact action.
- `tern kill session NAME` when done. Kept-open blocks and their programs otherwise stay alive in the daemon.
- Launch one-shot work as the block's command and wait with `--until exit`, which returns the program's exit status. Use `--until prompt` only when the probe reports `"prompt_wait_usable": true`. A prompt means the shell is ready, not that the command succeeded.
- Never start a typed line with `?`: Tern's shell hook sends it to the omp assistant instead of running it.
- A typed interactive `claude`, `codex`, `copilot`, `agy`, or `vibe` may open a Tern ACP chat instead of the CLI. Read `references/agents.md` before starting an agent or using `tern agents`.
- `tern events` streams every session, the user's included. Filter to your own pane ids. Never record other panes' titles or paths.
- `tern record` captures every pane, host, and key typed, passwords included. Run it only when the user asks.
- Ask before commands that change the machine or every window: `tern restart`, `tern daemon stop`, `tern remote setup|update|forget|trust|install|serve|pair`, `tern plugin install|remove|link|unlink|reload`, `tern browser extension add|remove`, `tern themes import`, `tern register|unregister`, `tern web serve`, `tern report`, and edits to Tern's `settings.json`.

## Run and collect

```text
tern new session NAME --keep-open --json             # {"session", "tab", "block"}
tern new tab NAME --cwd DIR --keep-open --json -- sh -c 'COMMAND | FILTER'
tern wait NAME/ID --until exit --timeout SECONDS     # exits with COMMAND's status; 124 on timeout
tern capture NAME/ID --scrollback                    # text output; --json wraps it
tern kill session NAME
```

- Tern quotes the words after `--` and runs them through the user's login shell, so they reach the program literally. Wrap pipes, redirects, `&&`, and globs in `sh -c '...'`. An unquoted `|` pipes the output of `tern` itself.
- Always pass `--keep-open` when you will wait or capture. A window can close a block after exit 0. A later `wait` then fails with status 1 (`no block is called`).
- Hidden sessions run at 80x24. Prefer commands that print line-oriented or JSON output.
- `new tab` without `--cwd` starts in the caller's directory.

## Drive an interactive program

```text
tern run NAME/ID 'COMMAND'                   # types COMMAND, then Enter
tern wait NAME/ID --until idle=MS --timeout SECONDS
tern capture NAME/ID
tern send NAME/ID keys ctrl+c                # key names: ctrl+c, Enter; not C-c
tern process NAME/ID --json                  # foreground.pid == child.pid: back at the shell
```

`idle` returns after MS milliseconds without output, so a quiet command looks finished. For a status from a long-lived shell, run `'COMMAND; echo "rc=$?"'` and read `rc=` from the capture.

## Show the user something

Only when the user asked to see it:

- `tern open [--split right|down|--tab|--preview] [--wait] PATH[:LINE[:COL]]` opens files beside the calling block. With `--wait` it returns when they close: 0 saved or clean, 1 discarded changes.
- `tern focus NAME/ID` brings a block to its window. `tern move`, `tern pip`, and `tern dock` rearrange blocks. See `references/panes.md`.
- `tern browser '{"op":"open","owner":ID,"profile":"agent","url":"URL"}'` floats a page over block ID. Add `"show": false` for a page the user does not watch.

## Public entrypoint

```text
uv run --script <skill-dir>/scripts/cli.py probe [--timeout SECONDS]
```

`probe` creates a hidden session named `tern-probe-<hex>`, checks the behaviors this skill documents (hidden sessions, exit statuses, capture, `ctrl+c`, prompt waits in the user's default shell and from one-line and two-line raw OSC 133 prompts), kills the session, and prints JSON. `prompt_wait_usable` says whether `--until prompt` works in the user's default shell. It exits 0 when every observation matches, 1 on drift or a Tern failure, 2 on Windows, and 127 without `tern`. On drift, trust the probe's `observed` values over this skill.

## Required follow-up reads

| Need | Read | When |
| --- | --- | --- |
| Every session, pane, wait, capture, layout, sleep, and event command | `references/panes.md` | Scripting beyond the two recipes above, hibernated panes, `tern copy`, `db`, `reopen`, `quick`, or `record`, or reading `--json` shapes |
| Browser blocks | `references/browser.md` | Before opening or driving a page, choosing a profile, or managing browser extensions |
| Agents in Tern | `references/agents.md` | Starting or reading a coding agent, `tern agents` transcripts and waits, ACP chats, OSC 7501 status, or `?` questions |
| Updating this skill | `MAINTENANCE.md` | The user says Tern updated or asks to refresh this skill, or the probe reports drift |
| Writing plugins, command lenses, or native UI from a program | `references/extend.md` | Creating or debugging a Tern plugin or lens, or drawing cards, forms, and apps with the Surface Protocol SDKs |
| Hosts, settings, plugins, manual, source and scenarios | `references/hosts-and-config.md` | Another machine, file transfer, configuration, plugins, themes, profiling, `tern restart`, manual searches, reading Tern's source, its issue tracker, filing a bug or `tern report`, `tern shot`, `tern film`, or `tern ctl` |
