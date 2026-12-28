# Amp configuration traps

- Keep `amp.updates.mode` at `warn`. Automatic updates can replace the managed installation. Disabling updates also disables runner updates, leaving long-lived runners on their startup build.
- Any chord starting with `ctrl+c` delays the bare clear binding. Rebinding `amp.quit` removes the default chords.
- Bare names in `amp.tools.disable` cover matching MCP tools. The `builtin:` prefix limits the ban to built-ins. Amp bills non-model tools separately.
- Omit `amp.defaultVisibility` outside Enterprise workspaces. Manage remote MCP servers and skill repositories in Amp's personal or workspace settings.
- The launcher enables terminal access for thread viewers. Use `amp --no-remote-control-terminal` to disable it for a run.

## Runner lock

Interactive instances serving remote threads lock their working directory. Starting a supervised runner there can cause a restart loop. Start it in an unused directory and add checkouts with `--dir` or `--discover-dirs`. Only the working directory must be exclusive. Include `~/src/agents` explicitly if it lies outside the discovery root.
