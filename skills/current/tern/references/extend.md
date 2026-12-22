# Extend Tern: plugins, lenses, and native UI

Read this before writing or debugging a Tern plugin or command lens, or before making a program draw native views in a Tern pane. The installed manual is the full reference; this page is the working path through it.

## Contents

- [Choose the mechanism](#choose-the-mechanism)
- [Plugin package](#plugin-package)
- [Develop loop](#develop-loop)
- [Command lenses](#command-lenses)
- [Debug a plugin](#debug-a-plugin)
- [Native UI from a program](#native-ui-from-a-program)
- [Manual pages](#manual-pages)

## Choose the mechanism

| Goal | Use |
| --- | --- |
| Show an existing command's output as a table, tree, or badges | A plugin lens (Luau, host half) |
| Add a palette command, key bind, block, widget, theme, or style | A plugin (Luau, window or host half) |
| React to commands or shape new shells | Plugin host hooks and the spawn filter (`tern docs guides/hooks`) |
| Make your own CLI or app draw cards, forms, tables, or a full-screen UI | A Surface Protocol SDK (Rust, Python, Go, TypeScript) |

Plugins run in a sandboxed Luau VM, and what the API allows they do with the user's access. SDK programs are ordinary processes that print plain text outside Tern.

Use `tern docs reference/api-window` for window callbacks:

- Mount floating panels at `overlay.panel`. Scope a command's keys to a plugin block with `block`.
- Add Git actions with `tern.git.button`, `tern.git.file_item`, or `tern.git.line_item`.
- Set split shares with `cx.layout:set_ratio`. Listen for `split_resized` and `zoom_changed`. Read pane `kind` from `cx.session:layout()`.
- For `tern.tools`, request `tools` for reads and add `tools.write` for mutations. The user approves capabilities in Settings › Plugins. `cx.lsp` needs `lsp` for definitions, references, and hover text.
- `cx.agents:list()` exposes `omp_session_file` for omp and `pid` for local agent panes. `cx.agents:try_ask` reports prompt admission, not completion. Do not resend a queued prompt.

## Plugin package

A plugin is a folder with a `plugin.toml` and the Luau files it names. It can live anywhere:

```toml
schema = 1
id = "first"
name = "First"
version = "0.1.0"
description = "A seq lens and a hello command."
host = "host.luau"
window = "window.luau"

[[lenses]]
id = "seq"
match = ["seq *"]
```

- `id` is lowercase letters, digits, and `-`, starting with a letter, at most 32 characters. `tern docs concepts/packages` lists every manifest key.
- `host.luau` runs where the panes run, normally the session daemon: lenses, blocks, hooks. `window.luau` runs in every Tern window on the machine: palette commands, keys, routing, chrome. `tern docs reference/api`, section "Contexts", says which API members exist in which half.
- The API is the global `tern`. Start files with `--!strict` and annotate definitions with `LensDef<State>` or `BlockDef<State>`.
- A window `cx` is valid only during the call that received it. Timer, process, and fetch callbacks get a fresh `cx`; use that one.

The [example plugins](https://github.com/stencil-hq/tern/tree/main/sdk/plugins/examples) are complete packages to copy from.

## Develop loop

```text
tern plugin link DIR             register the folder in place
tern plugin types DIR            write DIR/tern.d.luau for luau-lsp
tern plugin list                 what loaded, with problems and failures
tern plugin reload [ID]          reload by hand; exit 1 when a plugin failed
tern plugin unlink ID            stop using it
tern plugin test DIR [SCENARIO...] [--out DIR]
                                 run the package's scenarios headless
```

- Review the plugin and scenarios before running them. `tern plugin test` loads the package in a headless Tern with separate plugin data. Pass scenario files or directories, or omit them to run `DIR/tests/*.txt` in name order. Omit `plugins load` from each scenario. For a counter plugin that focuses its new block:

  ```text
  palette "New Counter"
  key Enter
  plugins expect "Count: 0"
  shot counter
  ```

  Output and exit code are `tern shot`'s: 0 when every scenario passed, 1 with the scenario, line, and reason when a step failed. Shots go to `--out DIR` or a temporary directory the output names; keep `--out` outside the package, since a linked package reloads on any file change in its folder.

- Ask before `link`, `reload`, or `unlink`. They change what runs in every window. A build request alone does not authorize them.
- Tern watches linked folders and reloads a plugin about 300 ms after a save, so `reload` is rarely needed.
- Type-check from a shell: `luau-lsp analyze --platform=standard --definitions=@tern=tern.d.luau host.luau window.luau`. Regenerate `tern.d.luau` after a Tern update.
- Check `tern plugin list` after every change. A manifest error shows as `problem DIR: ERROR`, and a load error as `failed: FIRST LINE`.

## Command lenses

A lens claims commands with `match` globs and renders their output. Implement it in `host.luau` with `tern.lens.define(id, def)`, where `def` has `open`, `line`, `finish`, and `view`. `view` returning `nil` leaves the raw output.

- Lenses see only command lines that the shell integration reports, and only simple commands. Pipelines, lists (`a; b`, `a && b`), stdout redirections, subshells, heredocs, and command substitution in the program word are never lensed.
- Tern skips leading `VAR=value`, wrappers such as `sudo`, `env`, `time`, `npx`, and `uvx`, the program's directory, and stderr or stdin redirections before matching.
- A glob covers the program and its arguments joined by single spaces. `du *` does not match a bare `du`; list `["du", "du *"]` for both.
- A command that turns interactive (alternate screen, input modes, cursor queries) or passes 16 MiB of output drops its lens and replays into the terminal.
- Test a lens by running a matching command in a Tern shell. `tern capture` reads the command's text, not the view; check the view with `tern shot` or the control endpoint below.
- If a `jj` lens shows raw output through `less` or `delta`, check for `jj` 0.41 or later.

## Debug a plugin

- A failing handler loses only that call and shows a toast. A handler over its time budget is skipped for 5 s or longer.
- `print` and `tern.log` go to Tern's log under `tern::plugin`, which the default filter drops. Start the process with `STENCIL_LOG=warn,stencil=info,tern::plugin=debug`, and set `STENCIL_LOG_DIR` to keep the log apart. Changing the daemon's log level needs a daemon restart, which only the user may approve.
- To test a plugin without touching the user's windows, prefer `tern plugin test` above. To drive a headless window by hand:

  ```text
  tern serve --control /tmp/PRIVATE.sock --out DIR &
  tern ctl --control /tmp/PRIVATE.sock plugins load DIR
  tern ctl --control /tmp/PRIVATE.sock plugins run plugin.ID.ACTION
  tern ctl --control /tmp/PRIVATE.sock plugins expect '"TEXT"'
  tern ctl --control /tmp/PRIVATE.sock shot NAME
  tern ctl --control /tmp/PRIVATE.sock quit
  ```

  `plugins load DIR` replaces the plugins folder with the package in `DIR` (or every package when `DIR` is a plugins folder) and loads it, host half included, with every plugin on and `TERN_PLUGIN_DATA` kept apart from the user's; it fails when a daemon runs the machine's panes. `plugins expect` waits for text in the focused pane's main surface, dock, or native lens view. Without `--control`, `tern ctl` inside a Tern pane drives the user's window.

## Native UI from a program

The Tern Surface Protocol (TSP) lets a process in a pane describe its UI as a node tree that Tern draws natively, locally or over ssh. The SDKs speak it and fall back to plain text outside Tern:

| Language | Package | Import |
| --- | --- | --- |
| Python (3.11+, standard library only) | `tern-sdk` | `import tern_sdk` |
| TypeScript | `@stencil-hq/tern` | TSX builders |
| Rust | crate `tern-sdk` | `tern_sdk::ui` |
| Go | `github.com/stencil-hq/tern/sdk/go/tern` | `tern` |

```python
import tern_sdk
from tern_sdk import ui

tern_sdk.show(
    ui.card(ui.md("All **42** tests pass."), head="cargo test", status="done")
)
```

- `print` (`show` in Python) leaves a static view in the scrollback, `ask` shows a form and returns the submitting action with its `values` (raising `Unsupported` outside Tern, so keep a text fallback), and `plain` renders any view as text. `connect` and `open(mode="screen")` build a live app.
- Each SDK ships the examples `table`, `ask`, `progress`, `chat`, and `dashboard` in its `examples/` folder under `sdk/`.
- The SDKs are released with Tern and carry its version number.
- `TERN_TSP=0` forces the plain-text fallback. `TERN_TSP_RECORD=FILE` records every message as JSONL for debugging.
- Read `tern docs guides/design` before building an app, so it looks like Tern's own views without a stylesheet.

## Manual pages

| Topic | Page |
| --- | --- |
| First plugin, both halves | `guides/getting-started` |
| Manifest keys and package rules | `concepts/packages`, `reference/manifest` |
| Lenses | `guides/lenses` |
| Plugin blocks and views | `guides/blocks`, `guides/views` |
| Commands, keys, routing | `guides/commands`, `guides/routing` |
| Hooks and the spawn filter | `guides/hooks` |
| Logs, budgets, common mistakes | `guides/debugging` |
| Testing scenarios, `plugins load` | `guides/debugging`, `reference/cli` section "`tern plugin test`" |
| Publishing | `guides/distribution` |
| API and events | `reference/api`, `reference/api-host`, `reference/api-window`, `reference/events` |
| Surface Protocol and SDKs | `protocol/index`, `protocol/sdks`, `guides/design` |
