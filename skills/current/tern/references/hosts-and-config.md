# Remote hosts, configuration, plugins, and the manual

Read this before using remote hosts, transferring files, configuring or restarting Tern, managing plugins, searching the manual, or running scenarios.

## Contents

- [Remote hosts](#remote-hosts)
- [Files between machines](#files-between-machines)
- [Configuration](#configuration)
- [Plugins](#plugins)
- [Restart and the daemon](#restart-and-the-daemon)
- [Manual map](#manual-map)
- [Sources and issues](#sources-and-issues)
- [Developer tooling](#developer-tooling)

## Remote hosts

A Tern window can show sessions of another machine. Their programs run there. The host runs Tern's remote service on UDP 8376, or connects through Stencil's relay when that port is unreachable.

```text
tern remote hosts                     saved hosts, one "address<TAB>name" line each
tern remote discover                  find hosts nearby
tern remote windows HOST              list the host's windows and sessions
tern remote doctor [user@]HOST        test each connection step from here
tern remote doctor --host             on the host: test the service side
tern whoami [--json]                  the identity chain of this pane
tern ssh [SSH ARGUMENTS...]           ssh that carries Tern's terminfo entry
```

- Only when asked to show a remote window, run `tern remote attach HOST WINDOW` with the chosen window number (`1` for the first). Without `WINDOW`, Tern picks the only window running sessions or asks which one.
- `tern remote pair` prints a phone pairing code. Run it only at the user's request and keep the code out of logs and chat.
- `doctor` prints `ok`, `warn`, `FAIL` with a fix, or `skip` for each step: address, keys, UDP, relay, pinned host key, login. Run it first when a host does not connect.
- `tern remote host-key [--user]` prints the host's `{"endpoint_id", "fingerprint"}` and changes nothing. Use `sudo tern remote host-key` for the system service. Compare it with a fingerprint before `trust`.
- Hosts move to new keys. While a host keeps its old key, `host-key` also prints `legacy_endpoint_id` and `legacy_fingerprint`. Devices that pinned the old key migrate when they connect. From January 7, 2027, old keys are refused. If a device has not connected since then, it needs the new endpoint id or the new fingerprint, pinned with `trust` at the user's request. See `tern docs guide/remote`.
- `whoami --json` returns `{"hops": [{principal, method, from, host, user}]}`, with one hop for a local pane, more for a pane reached through remote hosts.
- In a block on a remote host, `tern` talks to that host's daemon, and `TERN_PANE` names a pane there.
- The following commands change machines or saved hosts. Run them only when the user asks: `tern remote setup [user@]HOST[:SSH-PORT]` (installs Tern on the host over ssh and pins its key), `tern remote update [HOST]`, `tern remote forget ADDRESS`, `tern remote trust HOST[:PORT] SHA256:...`, `tern remote install`, `tern remote serve`, `tern web serve`. A host's Tern may be managed by the user's own provisioning; ask before changing it.
- `tern ssh --help` is passed to ssh. It is not Tern's help.

## Files between machines

In a shell on a remote host:

```text
tern download PATH...       copy to the Downloads folder of the machine the user sits at
tern upload [DIR]           the user picks files on their machine; copied into DIR here
```

- `download` never overwrites. A taken name gets a number. It prints where each file went.
- `upload` opens a picker in the user's window and waits for them. Run it only when the user is present and asked. It exits 1 when nothing was picked.

## Configuration

- `tern perf [DAYS]` reports background profiling data as Markdown (1 to 30 days, default 7). Check Settings › Advanced › Background profiling if data is missing.
- `tern themes import SOURCE [--name NAME]` saves a terminalcolors.com theme page or a Ghostty or Alacritty scheme (URL or file). Confirm the name before import: reimporting replaces the theme. Select it in Settings › Appearance.
- Settings live in `settings.json` in Tern's configuration directory: `$TERN_CONFIG_DIR` when set, else the platform default (on macOS, `~/Library/Application Support/Tern`). `tern plugin dir` prints `<config>/plugins`, which locates it.
- Settings › Advanced › Open logs opens the logs folder. `tern.log` there has every launch's startup line.
- The user's own provisioning may write `settings.json`. Change settings only when the user asks, and tell them which keys you changed.
- Environment variables: `TERN_CONFIG_DIR` (configuration directory), `TERN_DAEMON_SOCKET` (session daemon socket). Tern sets `TERN_PANE`, `TERN_WINDOW_KEY`, `TERN_EXE`, and `TERN_PANE_SOCKET` in its panes.

## Plugins

Plugins are Luau packages with a `plugin.toml` manifest: blocks, command lenses, hooks, themes, and window chrome.

```text
tern plugin list [--json]        installed plugins, status, folder problems
tern plugin reload [ID]          reload all plugins, or ID; exit 1 when one failed
tern plugin dir                  the plugins folder
tern plugin link DIR             use a package in place (development)
tern plugin unlink ID
tern plugin install SRC [--force]   copy from a directory or git source
tern plugin remove ID
tern plugin types DIR            write DIR/tern.d.luau for luau-lsp
```

- `reload` rereads settings and restarts affected plugin blocks from saved state across windows. Ask before reloading.
- `list` and `dir` are read-only. `install`, `remove`, `link`, and `unlink` change what runs in every window, and a plugin runs with the user's access. Run them only when the user asks.
- Check `tern plugin list` after a change. A successful change can exit 0 even if the subsequent reload failed.
- Exit codes: 0 success, 1 failure, 2 usage error, 124 when the daemon did not answer `reload` within 60 s.
- To write a plugin, start with `tern docs guides/getting-started`, then the guide for the part you build (see the map below). `tern docs reference/cli` documents every plugin verb.

## Restart and the daemon

- `tern restart [--json]` restarts every Tern window as installed now. Programs keep running in the session daemon, which takes over a newly installed build in place. It interrupts the user's view; run it only when asked.
- `tern daemon` runs the session daemon. Windows start it themselves.
- `tern register` and `tern unregister` change the user's URL scheme and file type handlers.

## Manual map

Use the installed manual for the current build. The [web manual](https://docs.stencil.so/tern/) can describe a different build.

- `tern docs search WORD... --limit 5 --json` returns ranked hits. An empty array means no match even though the command exits 0.
- Pass a hit's `path` to `tern docs PAGE` for the full page. An unknown page exits 2. Run `tern docs` to list valid paths.
- Use `tern docs --pane PAGE` only when the user asks to see the page. It can open a window. Omit `--json` in this mode.

Useful pages:

| Topic | Page |
| --- | --- |
| Tabs, panes, sessions | `guide/tabs-panes-sessions` |
| Agent blocks, ACP chats, Carly | `guide/agents` |
| Browser and other blocks | `guide/blocks` |
| Files and the editor, Git | `guide/files`, `guide/git` |
| Remote hosts and phones | `guide/remote` |
| Mobile pairing and hosts | `guides/mobile` |
| Custom themes | `guides/themes` |
| Settings and shortcuts | `guide/settings` |
| Troubleshooting | `guide/troubleshooting` |
| Shell integration, `?` questions | `guides/shell` |
| tmux inside Tern | `guides/tmux` |
| Plugin hooks and the spawn filter | `guides/hooks` |
| Command lenses | `guides/lenses` |
| Plugin events | `reference/events` |
| Plugin API | `reference/api`, `reference/api-host`, `reference/api-window` |
| Plugin and docs command line | `reference/cli` |
| Scenario syntax, input and screenshots | `scripts/index`, `scripts/harness` |
| Control endpoint commands | `scripts/control` |
| Native views from terminal programs | `protocol/index`, `protocol/sdks` |
| Program status reports (OSC 7501) | `scripts/terminal` |
| Security and trust | `concepts/security` |

## Sources and issues

Tern itself is closed source. The app, its session daemon, and the remote service ship as one binary, and Stencil publishes no source for them. Never search GitHub or code indexes for Tern internals. Answer from `tern COMMAND --help`, the installed manual, and live behavior.

[`stencil-hq/tern-sdk`](https://github.com/stencil-hq/tern-sdk) is the only public Tern repository. It holds the MIT-licensed Surface Protocol SDKs (Rust, Python, Go, TypeScript), the example plugins under `plugins/examples/`, and `plugins/tern.d.luau`. Its commits arrive as automated syncs from Stencil. For the `tern.d.luau` that matches the installed build, run `tern plugin types DIR`.

Issues for the app go to that repository's issue tracker:

- Search before filing: `gh issue list -R stencil-hq/tern-sdk --state all --search "WORDS"`. Closed issues show which build fixed a problem.
- Titles follow `[app][PLATFORM] VERSION: summary` (`macOS`, `Linux`, `Windows`, `iOS`, `Android`) or `[app][feature] summary`.
- Include `tern --version`, the platform, steps to reproduce, and the log of the process that misbehaved. `tern docs guide/troubleshooting` lists the log folders. Remove paths, hostnames, and tokens that are not needed.
- Filing an issue or comment publishes under the user's account. Draft it, and file it only when the user asks.

Stencil also builds omp, Tern's default agent, whose open-source repository is [`can1357/oh-my-pi`](https://github.com/can1357/oh-my-pi). Reports land on both trackers whichever product is at fault: Tern's rendering, browser, and daemon problems appear in omp's tracker, and omp TUI problems appear in tern-sdk. For agent blocks, `?` questions, `tern ask`, OSC 7501, or the omp composer, search both before you conclude anything or draft a report:

```text
gh issue list -R stencil-hq/tern-sdk --state all --search "WORDS"
gh issue list -R can1357/oh-my-pi --state all --search "tern WORDS"
```

File against the product whose code is at fault. If a problem reproduces with omp in another terminal, it belongs to omp. If it only appears in Tern's native chat, panes, or daemon, it belongs to Tern. omp's source can answer questions about its own behavior. It does not explain Tern internals.

The opt-in crash reporter is under Settings › Advanced › Diagnostics. Stencil's contact address is help@stencil.so.

## Developer tooling

Use `tern capture` for an existing terminal block. For a reproducible offscreen view, use a [scenario](https://docs.stencil.so/tern/scripts/index.html). Headless runs use default settings and do not restore the user's sessions. Review scripts before running them. A `run` line can execute shell commands.

Save this as `smoke.txt`:

```text
size 800 600
ready
shot check
```

Run `tern shot smoke.txt --out DIR --theme light` with a fresh output directory. Check for `DIR/smoke/check.png` and `DIR/smoke/check.layout.json`. Inspect warnings too. Tern can skip unsupported commands or stop a scenario early without failing.

For interactive control, `tern serve --control EP` runs a headless window until `quit`. Use a private socket path for `EP`. Send `tern ctl --control EP COMMAND` or `tern ctl --control EP --file SCENARIO` only to the intended endpoint. Omitting `--control` inside Tern can target the user's live window. Check each JSON reply for `ok: true`.
