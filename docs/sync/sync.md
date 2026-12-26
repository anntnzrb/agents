# Sync reference

The repository at `~/src/agents` declares the desired state for files that sync manages. Sync reconciles harness homes and the installed runtime with that state on macOS, Linux, and Windows. The source entrypoint is `sync/src/main.ts`, run with Bun.

On [native Windows](../quickstart.md#set-up-on-windows), `~` denotes the user profile unless `HOME` overrides it. Use `& "$HOME\.local\share\agents\sync-current\sync.exe"` in PowerShell for the installed commands below. Windows file permissions follow the directory ACLs rather than Unix mode bits.

## Command syntax

| Invocation | Behavior |
| --- | --- |
| `bun run --cwd sync sync` | Applies the local SSOT, including uncommitted edits, then updates managed harnesses and tools |
| `bun run --cwd sync sync sync` | Runs the same manual sync |
| `~/.local/share/agents/sync-current/sync launch <name> -- <arguments>` | Executes the valid cached package immediately; syncs and installs only when no valid cache exists |
| `~/.local/share/agents/sync-current/sync update` | Fast-forwards the repository and reconciles a new commit; see [Background updates](#background-updates) |
| `~/.local/share/agents/sync-current/sync job refresh-packages` | Refreshes harness and tool packages; see [Maintenance jobs](#maintenance-jobs) |
| `~/.local/share/agents/sync-current/sync job npm-cache-clean` | Runs the scheduled npm cache cleanup; see [Maintenance jobs](#maintenance-jobs) |
| `~/.local/share/agents/sync-current/sync agent` | Prints a Markdown briefing for AI agents: this machine's SSOT, generated harness homes with their source directories, wrappers, and the command reference |

Help and `agent` print to stdout and exit `0`. The `agent` briefing is generated from the harness adapters, tool launchers, and help text compiled into the runtime, so it matches the installed sync. Unknown commands and invalid arguments print usage to stderr and exit `2`. Neither needs a working checkout or `.env`. Manual sync reports when configuration is applied and when all packages are up to date. Startup and reconciliation errors print a diagnostic to stderr and exit `1` without starting the package refresh.

## Reconciliation stages

A manual sync runs these stages in order:

1. Build and validate the sync plan and managed cleanup plan before any bootstrap effects. Invalid plan inputs, such as malformed `agents.toml`, fail before managed writes. Adapter-declared bootstraps run only when their adapter is enabled.
2. Remove stale top-level harness entries that earlier sync runs owned.
3. Install the sync runtime and reconcile source files, managed JSON configuration, shared assets, skills, and generated configuration.
4. Reconcile harness and tool launch wrappers.
5. Record managed harness entries.
6. Run extension-dependency hooks.
7. Refresh managed harness and tool packages, even when configuration is unchanged. Only the final runtime performs this step after a [runtime handoff](#runtime-handoff).

Manual sync does not pull Git changes. It uses the same package sources and checks as [scheduled refreshes](#maintenance-jobs), but exits `1` if any package fails or its cache lock is busy. Other packages still refresh. Applied configuration and working cached versions remain available. Rerun the same command to retry.

The process lock is `~/.local/share/agents/sync-managed/sync.lock`. If another sync holds the lock, manual sync reports the conflict and exits `1` without changing targets. `sync update` skips the round silently.

A manual sync requests cancellation after 15 minutes and exits with status `124` on timeout. Cancellation gives scoped cleanup (process-group kills, stage removal) 30 seconds; when cleanup outlasts that window, the process still exits `124`. Pre-launch sync runs only without a valid package cache and uses the same budget; a timeout warns and continues to package preparation only if cleanup finished within the grace period. The launched harness session is never killed by an expired sync timer. An interrupted sync (`SIGINT` or `SIGTERM`) gives cleanup the same grace period and exits `130`.

## File reconciliation

Sync compares a managed file with its source before replacing it. Every copy stamps the source modification time onto the destination, so a destination with the source's size, permission bits, and modification time (to the millisecond) is that copy and is left alone. Any other destination, including one edited in place, is compared by content and replaced when it differs. An unchanged run leaves matching files in place (inode and mtime preserved). Secrets and new state files use mode `0600`; existing state files keep their regular-file mode; executable wrappers use `0755`. Subprocess stdout/stderr share a 10 MiB retained-byte limit; overflow terminates the process group and fails explicitly without parsing partial stdout.

Directory jobs use one of two scopes:

- A tree job makes the destination tree match its source.
- A children job reconciles managed top-level entries inside an existing harness home, preserving unrelated top-level entries while making each managed subdirectory match its source.

Managed JSON configuration starts with the source file. Sync can retain values from the previous generated file at adapter-declared dot-paths. See the [Harness adapter reference](harnesses.md#preserved-json-keys) for precedence and merge rules.

Sync uses its ownership records to remove stale top-level entries in harness homes. It checks each recorded name before using it as a cleanup path. Sync preserves unmanaged wrapper conflicts and reports each conflict.

## Missing sources and errors

Missing optional files and directories produce diagnostics but do not fail the run. An absent harness directory disables that harness. Discovery errors, including broken harness or skills links, stop reconciliation before stale entries are removed. Source files declared in `preserveJsonKeys` must exist before cleanup. Invalid committed configuration and hook failures are fatal.

Cold-launch sync treats reconciliation failures as warnings and continues to package preparation. A first launch without a valid package cache fails if preparation cannot install the package.

## Shared settings and gateway endpoints

`agents.toml` holds settings that several harnesses and tools read. Sync validates it before reconciliation and copies it to `~/.local/share/agents/agents.toml` for tools, such as the `autommit` skill, that run outside a sync launch. Unknown keys fail validation.

The readiness job checks `gateway.base_url` + `/models` without authentication. The response must contain a non-empty `data` array. When the endpoint is unavailable, sync preserves the existing harness endpoint files.

Endpoint publication replaces the `${CLIPROXY_CLIENT_BASE_URL}` and `${CLIPROXY_CLIENT_ORIGIN}` placeholders in every configured harness target as one transaction. Each adapter's `cliproxyPreserveTopLevels` names the TOML tables publication keeps from the existing target, such as tables the harness itself owns. A write failure restores every target's previous content and mode.

## Installed runtime

Sync stages `sync/src/`, `sync/package.json`, and `sync/bun.lock` under `~/.local/share/agents/sync-releases/`. It runs `bun install --frozen-lockfile --production`, then `bun build --compile src/main.ts --outfile sync`, and smoke-checks the executable with `--help`. The compiled executable embeds its sources and dependencies, so sync then removes the build inputs. A complete release at `~/.local/share/agents/sync-releases/<releaseId>/` contains only the `sync` executable and the `.release-complete` marker. New and cached executables must exit `0` and print sync usage to stdout for `--help`. Sync rebuilds a cached release that fails this check instead of republishing it.

On Unix, sync atomically replaces the `~/.local/share/agents/sync-current` symlink. Windows uses directory junctions for `sync-current` and package cache links. Windows wrappers launch `sync-current\sync.exe` and return the child process's exit status.

The `<releaseId>` is a SHA-256 digest computed over the runtime sources:

- Traverses `sync/src/` recursively, ordering directory entries in deterministic Unicode code-point order.
- Uses forward slashes (`/`) for all relative paths.
- Subdirectories are hashed as `dir:<relativePath>\n` before recursive descent.
- Regular files and symlinks pointing to regular files are hashed as `file:<relativePath>\n` followed by the file content bytes and a trailing `\n`. Directory symlinks are rejected.
- Appends the file contents of `sync/package.json` and `sync/bun.lock` in sequence. The tree traversal skips names listed in `sync/src/domain/EntryNames.ts`.

Releases are staged in `~/.local/share/agents/sync-releases/.stage-<pid>-<nonce>` before publication. Scoped cleanup removes a failed or interrupted stage, leaving active releases intact. Pruning removes unreferenced releases and stale recognized stages without deleting unrecognized user directories or the active release.

## Runtime handoff

When manual sync, `sync update`, or cold-launch sync replaces an existing `sync-current` release, it releases the process lock and reconciles again with the new runtime:

- Manual sync reruns `sync`; its exit status becomes the command's exit status.
- `sync update` reruns `update`, which records the commit once the new runtime reconciles it.
- A cold launch repeats reconciliation without refreshing unrelated packages. A failed rerun warns and still launches.

If the rerun dies from a signal, its status is `128` plus the signal number. When interrupted, the parent sends `SIGTERM` to the rerun and waits up to 30 seconds before sending `SIGKILL`.

The rerun logs `sync runtime changed; reconciling again with the new runtime` and sets `AGENTS_SYNC_HANDOFF` to identify the caller. A process started with that variable never hands off again, so one change costs at most one extra reconcile. When `sync update` itself runs as a handoff and the runtime changes again, it logs `update: sync runtime changed; reconciling again on the next run` and leaves the commit unrecorded for the next round.

The release fingerprint skips the names listed in `sync/src/domain/EntryNames.ts`; see `sync/src/jobs/RuntimeRelease.ts` for the exact traversal.

## Extension hook state

Extension dependency hooks fingerprint their source tree to skip redundant installation when inputs have not changed. `sync/src/services/HookState.ts` walks the tree and `sync/src/domain/Fingerprint.ts` hashes it. This fingerprint is separate from the runtime release id:

- Produces a SHA-256 digest over the directory tree. A missing root hashes the UTF-8 bytes of `missing`.
- Traverses directory entries in deterministic Unicode code-point order.
- Uses forward slashes (`/`) for all relative paths.
- Subdirectories are hashed as `dir:<relativePath>\n` before recursive descent.
- Regular files and symlinks to regular files are hashed as `file:<relativePath>\n` followed by file content bytes and a trailing `\n`.
- Broken symlinks are hashed as `broken:<relativePath>\n`. Symlinks pointing to directories are rejected with a diagnostic error.
- Skips hidden entries and names ignored by `isIgnoredSyncEntry`, including `node_modules` and bytecode files. Unreadable files have a distinct `file:<relativePath>\nbroken:<relativePath>\n` encoding.

## Launch behavior

Harness and tool wrappers execute a valid `current` cache immediately. Cached launches do not reconcile the SSOT, resolve npm versions, fetch static release manifests, install packages, prune caches, or acquire package locks. An installer holding the package lock does not delay them.

Local SSOT edits to managed configuration, skills, and instructions take effect after an explicit `bun run --cwd sync sync` from the repository or a scheduled `sync update` reconciliation, rather than on the next cached launch. `sync update` reconciles new commits; uncommitted local edits require manual sync. Host-local `.env` defaults are still read at launch. Manual sync updates packages directly. The machine schedules `sync job refresh-packages` independently of the Git checkout, even when local edits block `sync update`.

When no valid cache exists, launch runs best-effort sync if the SSOT is available, then resolves and installs the package synchronously under its cache lock. A failed sync, a busy sync lock, or an unavailable repository does not prevent package preparation. If preparation cannot produce a valid executable, launch fails.

On Windows, sync starts the harness as a child with inherited terminal streams. It runs npm package entry points directly rather than passing launch arguments through npm's batch shims. Windows skips old package pruning because sync cannot reliably identify every running package.

On Unix, the harness replaces the wrapper process (`execve`). It keeps the wrapper's PID, session, process group, and controlling terminal. Sync restores default `SIGPIPE` and `SIGXFSZ` handling and blocking stdio before launch. Captured subprocesses run in their own session so timeouts can kill the whole process group.

Cold launches and package refreshes resolve npm's `latest` tag and install the resolved version into a versioned cache. The cache keeps the current and previous known-good versions, plus any older version whose executable a running process still uses: a long-lived process such as the Amp runner keeps running the version it started from until it restarts, so an update never deletes it underneath that process. Running executables come from `/proc` on Linux and `lsof` on macOS; when they cannot be determined, pruning is skipped for that preparation. Each install stages into `versions/.stage-<pid>-<token>` and removes it on exit; a stage survives only when its installer was killed, and the next prune removes it once that PID is no longer alive. Failed resolution, installation, or smoke checks leave the current known-good cache available.

Cold launches and package refreshes for static releases resolve the adapter's release source, verify the asset SHA-256, smoke-check the executable with `--version`, and install the version under the adapter's home-relative install root. The cache keeps the current and previous versions, plus any older version a running process still executes, under the same running-executable rule as npm packages. An installed version is reused without re-downloading. Failed preparation leaves the current cached install available.

## Maintenance jobs

The machine configuration schedules jobs and owns every long-running service, including the update logic of services that run sync-managed wrappers. Run jobs with the installed `~/.local/share/agents/sync-current/sync` executable:

- `sync job refresh-packages`: refreshes npm and static release packages for host-supported harnesses enabled in the SSOT or represented by installed managed wrappers, plus every registered tool launcher. It resolves npm packages from `latest`, verifies and smoke-checks npm installs, verifies static archive checksums and executables, rotates `current`/`previous`, and prunes using the same preparation functions as cold launch. Each package holds its own cache lock across resolution and installation; a busy lock logs a skip without waiting or making a network request. Per-package failures log and continue, keeping the cached version available. The job exits `0` for a successful or skipped round, including no work and partial failures; it exits nonzero only when every package fails or the job itself breaks.

  Per run, the job reads the npm registry configuration once (`npm config get`, so npmrc files, `npm_config_*` variables, and `@scope:registry` overrides apply) and scans running executables once. It refreshes up to four packages concurrently. Each npm package resolves `latest` from the registry's `<registry>/<package>/latest` document, a few kilobytes. On any registry failure, such as authentication, a proxy, or an outage, it falls back to `npm view`, which applies the complete npm configuration. Cold launches resolve with `npm view`. Installation always uses `npm install`.
- `sync job npm-cache-clean`: cleans npm cache (`npm cache clean --force`) while holding exclusive locks on every `<cache>/npm-tools/*/lock` (`<cache>` is `$XDG_CACHE_HOME` or `~/.cache`); skips when busy or if npm is not installed. It exits `0` when there is nothing to do. If it cannot enumerate the locks, it fails without running npm. A timeout exits `124`; exceeding the output limit exits `1`. Static releases lock `<install root>/lock` under their home-relative install root instead.

## Background updates

Every machine converges on `origin/main`: commit and push from any machine, and the others pick the change up on their own. Pushing stays manual; pulling and reconciling are automatic. The git hooks stay pure quality gates, so only commits that passed the `pre-push` tests reach `origin/main`.

The machine configuration schedules `sync update` on each host; this repository installs no updater of its own and assumes nothing about the interval. Each run:

1. Skips the round if another sync holds the process lock; it never waits.
2. Fast-forwards only a clean checkout on `main`. Uncommitted tracked changes, another branch, or local commits missing from `origin/main` mean someone is working there: the checkout is left as is and nothing is merged, stashed, or reset. A failed fetch (offline) keeps the local checkout. Each of these cases logs a `sync: warning: update: …` line naming the blocker (the changed files, the branch, or the local and upstream commit counts), so a host that stops converging shows why in its updater log; an up-to-date run logs nothing. An up-to-date checkout costs one fetch and one `rev-parse`; merge checks run only when `origin/main` moved.
3. Resolves the checked-out commit and compares it with the last successfully reconciled commit (`sync-managed/update.json`). For a new commit, sync discovers harnesses and reads configuration from the checkout after the fast-forward. A revision lookup or reconciliation failure exits nonzero and leaves the previous record intact for retry.

The updater runs from the installed runtime, so a pulled change to sync's own code is reconciled first by the previous runtime, which cannot know about anything the new code adds or removes, such as a new harness adapter. When that reconcile installs a new runtime, the updater does not record the commit and reruns `update` with the new runtime in the same round; see [Runtime handoff](#runtime-handoff).

The schedule needs no credentials because `origin` is public over HTTPS.

Inspect or trigger it through the machine configuration's scheduler; see its source-checkout documentation for unit names and logs.

A host stuck behind `origin/main` repeats the same warning on every run. Commit and push the local work, or discard it, and the next run fast-forwards.

## Tool launchers

`TOOL_LAUNCHERS` in `sync/src/domain/ToolLaunchers.ts` lists npm tools that sync launches like harnesses: a wrapper under `~/.local/bin/`, a versioned package cache, and immediate cached launch with best-effort sync only on a cold launch. Tools have no harness home, instruction file, or skills.

`configJobs` in `sync/src/services/Planner.ts` declares the tool configuration files sync publishes and which of them receive the endpoint placeholders.
