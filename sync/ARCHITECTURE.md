# Sync architecture

Sync is a Bun + TypeScript + Effect v4 command-line application. It reconciles the agents SSOT
(`~/src/agents`) into harness homes, launch wrappers, and package caches.

## Layout

```
sync/src/
  main.ts            process boundary: assemble Layers and run the CLI
  cli/               command parsing, help text, and exit-code mapping
  domain/            domain values, Schemas, and pure transformations
  platform/          operating-system capability services and live Layers
  services/          application services: environment, planning, state, HTTP, output
  packages/          npm and static release preparation, refresh, pruning, and launch
  jobs/              reconciliation job handlers and dispatch
  programs/          sync, launch, update, and maintenance programs
sync/test/           bun:test suites organized by source area
```

Internal cross-directory imports use the `#*` aliases declared in `package.json`; CI enforces this boundary.

## Rules

- `domain/` is pure. Values are `Schema.Class` / `Schema.TaggedClass` / `Schema.Struct`; unions are
  `Schema.Union` of tagged members. Pure functions only.
- Every on-disk or network payload is decoded exactly once with `Schema` at the service boundary.
- Every expected failure is a `Schema.TaggedError` declared in the module that owns the capability, with
  the context needed to print the same message the user sees (`sync: <message>` on stderr).
- I/O uses Effect services and platform layers. The forbidden host API boundary is enforced by `.github/scripts/ci.py sync-architecture` and `.oxlintrc.json`.
- Resources use `Effect.acquireRelease` and `Scope`; cleanup behavior is covered by the owning tests.
- Effectful operations use configured timeouts and named `Effect.fn` wrappers.

## Platform services (`src/platform/`)

| Service              | Capability                                                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `Lock`               | scoped, non-blocking exclusive lock with a PID record. Uses `flock` on Unix and a kernel handle on Windows                               |
| `Links`              | publish and read links. Windows uses directory junctions for runtime and package pointers                                                |
| `Exec`               | restore signal dispositions and replace the Unix process, or wait for an attached Windows child and return its status                    |
| `Proc`               | resolve commands on PATH, capture output with a timeout and a combined 10 MiB cap, or share the terminal with an attached child          |
| `RunningExecutables` | real paths of executables the current user runs: `/proc/*/exe` on Linux, `lsof` on macOS, `None` when unknown; callers scan once per run |
| `Host`               | platform (`darwin`, `linux`, `win32`), arch, pid, uid, home, environment snapshot, clock, process liveness                               |

## Persisted formats

Formats under `~/.local/share/agents/` and `~/.cache/npm-tools/` are part of sync's contract with
wrappers, the machine configuration, and running processes. `domain/` declares each one as a Schema.
