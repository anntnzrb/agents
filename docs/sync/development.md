# Develop the sync application

Sync is a Bun TypeScript application under `sync/`. See the [sync architecture](../../sync/ARCHITECTURE.md) for the Effect design, source layout, and module rules, and [Manage shared skills](../skills.md) for the shared-skill workflow.

## Run sync from source

From the repository root, install dependencies and invoke the public entrypoint:

```bash
bun install --cwd sync --frozen-lockfile
bun run --cwd sync sync
```

Sync reads its sources from `~/src/agents`, not the current directory. From another checkout or worktree, the command runs that checkout's code against `~/src/agents`; its local skill, harness, and tool changes are not published. After the changes merge, each host's [background updater](sync.md#background-updates) fast-forwards the source checkout.

See the [sync reference](sync.md#installed-runtime) for the installed executable.

## Run checks

Run the complete contributor gates from the repository root:

```bash
bun install --cwd sync --frozen-lockfile
bun run --cwd sync gates
```

Use `bun run --cwd sync check` for static checks or `bun run --cwd sync test` for tests alone. Let the gate runner sequence compilation-heavy suites. Give concurrent tests independent fixtures and wait for all users before cleanup.

To run a focused test, pass its path relative to `sync/`; the `#domain/*`-style imports resolve from `sync/package.json`:

```bash
bun test --cwd sync test/domain/ImportScan.test.ts
bun test --cwd sync test/jobs/Wrappers.test.ts
```

On native Windows, run `bun test --cwd sync test/integration/Windows.test.ts` with Node.js and npm on `Path`. This test compiles the runtime, installs npm packages from a loopback registry and a harness release from a loopback GitHub stand-in, changes releases, and launches a cached wrapper without the checkout. The full Unix suite also exercises POSIX signals and shell fixtures.

## Write useful tests

Test each contract at the lowest layer that can observe a regression. Cover shared behavior once and test only the wiring in consumers. Coverage is diagnostic.

- Add process-level integration coverage when a change creates a generated target or crosses a runtime boundary. Use harness names and paths as fixtures or adapter boundaries.
- Keep skill and harness tests beside their owning source. `sync/test/` covers sync behavior only.
- Process-tree tests must not race child startup. Publish readiness from the child and gate the cancelling assertion on that signal. Use wall-clock ceilings as hang detectors derived from the configured timeout, not latency budgets. A ceiling below the fixture's own sleep duration must still detect an unenforced timeout.
- Isolate test homes and external services. A temporary home alone does not isolate `systemctl --user` from the host user manager; isolate its runtime directory and D-Bus environment when exercising it.

## Change sync behavior

Start with a failing contract test. Run that test, the complete gates, and `git diff --check` after the fix. Preserve unmanaged files and make retries safe. Update the relevant sync reference when behavior changes.

## Change harness configuration

1. Edit the matching source under `harnesses/` and run the checks documented beside it, if any.
2. Run `bun run --cwd sync sync` from `~/src/agents`.
3. Inspect the generated root derived from the adapter's `homeSegments` and `runtimeSubdir` fields.
4. Run the wrapper with `--version`.
5. Commit as `<harness>: ...` (see the Git Contract in `AGENTS.md`).

Keep harness-specific tests and documentation beside the owning source under `harnesses/`. Do not edit a generated harness home; sync replaces managed files on the next run.

## Add a harness adapter

1. Append the adapter to `HARNESS_ADAPTERS` in `sync/src/domain/HarnessAdapters.ts` and add its source directory under `harnesses/<id>/`.
2. Resolve adapter metadata through `harnessFromAdapter` in `sync/src/domain/Harness.ts`.
3. Add wrapper tests for every supported platform and integration coverage for generated files and hooks.
4. Run the full checks and update the [harness adapter reference](harnesses.md) when the shared workflow or a harness-specific user action changes.

Keep launcher metadata in the adapter. Do not duplicate package names, target homes, hook rules, or the supported-harness roster in user configuration or documentation. Append adapters rather than reordering them: registry order determines discovery and planning order.

## Add a managed tool

Tool sources live under `tools/<tool>/`. Sync reads them from `~/src/agents` and does not publish that directory itself.

- Add an npm launcher to `TOOL_LAUNCHERS` in `sync/src/domain/ToolLaunchers.ts` for a wrapper and versioned cache.
- Add configuration publication jobs in `sync/src/services/Planner.ts`.
- Add maintenance commands to the sync job programs. The machine configuration owns long-running services and their update logic.

Document tool operation on a focused page under `docs/` and link it from `docs/index.md`. Commit tool sources as `tools(<tool>): ...` and sync changes as `sync: ...`.

## Parsing and filesystem contracts

`sync/src/domain/ImportScan.ts` extracts runtime JavaScript and TypeScript imports, including literal dynamic imports and CommonJS `require` calls. Preserve comment and string immunity and type-only import handling; cover adversarial cases in `sync/test/domain/ImportScan.test.ts`. Package validation excludes relative paths, built-in modules, and `data:` URLs.



Preserve deterministic fingerprint bytes and matching destination inode and modification time when changing filesystem work. See the [runtime release id](sync.md#installed-runtime) and the [extension hook fingerprint](sync.md#extension-hook-state).
