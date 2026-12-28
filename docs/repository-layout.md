# Repository layout

See the [repository scope](../AGENTS.md#scope) for committed sources and [sync architecture](../sync/ARCHITECTURE.md) for module boundaries.

## Local inputs

`.env` contains host-local default environment variables forwarded to launched harnesses. The repository ignores it. Create it from `.env.example` and restrict permissions with `chmod 600`.

## Generated targets

[Harness adapters](sync/harnesses.md) determine the generated homes. Other jobs own the following paths.

| Path | Owner |
| --- | --- |
| `~/.local/share/agents/sync-releases/<releaseId>/` | Installed sync runtime releases |
| `~/.local/share/agents/sync-current` | Link to the current installed sync runtime (directory junction on Windows) |
| `~/.local/share/agents/sync-managed/` | Managed ownership and hook state |
| `~/.local/share/agents/agents.toml` | Installed copy of `agents.toml` |
| `~/.local/bin/` | Harness and tool wrappers |
| `~/.mcporter/mcporter.json`, `~/.summarize/config.json` | Tool configuration copied from `tools/`; see [Tool launchers](sync/sync.md#tool-launchers) |

Sync replaces managed content in these targets. Make durable changes in the matching committed source.

## Runtime state

Credentials, OAuth files, sessions, logs, databases, and HTTP caches remain outside the repository.

Sync changes only paths owned by a job, a wrapper marker, or recorded managed state.

The main caches use these default paths. `XDG_CACHE_HOME` replaces `~/.cache` for npm packages when the variable is set:

| Path | Contents |
| --- | --- |
| `<cache-home>/npm-tools/` | Versioned tool npm packages |
| `~/.local/share/agents/releases/<id>/` | Versioned harness release binaries |
