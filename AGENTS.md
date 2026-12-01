# AGENTS.md

## Scope

- `HARNESS.md`: SSOT for global, harness-agnostic agent instructions; sync publishes it to every harness as its instruction file. After editing it, review the final version against `docs/skills.md` section "Model-facing text", then `git diff --check`
- `skills/current/`: SSOT for shared skills synced to every harness
- `skills/legacy/`: archived skills; repo-only, not synced
- `tools/`: repo-only managed-tool sources
- `sync/`: Bun, TypeScript, and Effect sync application; owns sync configuration, launcher wrappers, dependencies, and `sync/test/`
- `sync/test/`: tests sync behavior only; harness names and paths MAY appear as fixtures or adapter boundaries, but tests MUST NOT import harness implementations or assert harness-local behavior; skill and harness changes MUST NOT add tests here
- `docs/`: repository setup, operation, and workflow documentation indexed by `docs/index.md`
- `docs/sync/`: sync application documentation; adapter boundaries MAY be described, but harness-local behavior and configuration belong under `harnesses/`
- Harness-specific tests and documentation stay beside their owning source under `harnesses/`
- `harnesses/<harness>/`: directory presence opts into a supported harness; sync owns its internal adapter metadata
- Agent config root: `~/src/agents/`
- Installed runtime root: `~/.local/share/agents/`
- Synced tool homes (`~/.codex`, `~/.claude`, etc.) and agent launch wrappers are generated targets
- Make durable changes in this repository so sync does not overwrite them

Generated homes are overwritten on every sync, so an edit there is lost and the SSOT stays wrong:

- NEVER edit generated synced homes unless the user asks and the SSOT impact is clear
- Sync reads the SSOT to reconcile installed state. Generated wrappers, harness configuration, skills, and runtime adapters must consume installed state, not load their configuration or code from the checkout.
- The machine configuration owns every long-running service and its update logic, including services that run sync-managed wrappers; this repository ships no service code. It may schedule `sync job` with the installed runtime.
- `agents.toml` holds settings shared by several harnesses and tools; sync validates it and installs a copy under the runtime root.

## Artifact independence

- Shared skills, tool sources, harness sources, prompts, examples, and default configuration are project-independent artifacts.
- Project-independent artifacts MUST NOT depend at runtime on this repository's layout or apply its project policy, including commit-message rules, to target projects.
- Harness sources MAY encode harness-specific behavior.
- Per-instance settings belong in documented configuration files.
- Target projects own project-local conventions.
- Explicit invocation context may refine project-local conventions.

## Skills

Skills are modified here, in the SSOT. Always run against the skill gate: `./docs/skills.md`. New skills follow its "Create a skill" procedure.

## Documentation Gate

Route documentation by owner:

- Sync application behavior, commands, reconciliation, lifecycle, supported platforms, generated paths, and adapter boundaries: `docs/sync/`.
- Repository setup, operation, and workflow documentation, including the repository layout: `docs/`.
- Behavior or configuration owned entirely by one harness: beside the source under `harnesses/<harness>/`; never in `docs/`.

Boundaries:

- A skill change MUST NOT add tests under `sync/test/` or documentation under `docs/sync/`. The skill's own files carry its documentation and validation commands.
- A change under `harnesses/` MUST NOT update `docs/` or `sync/test/`. Adapter-contract changes in `sync/src/domain/HarnessAdapters.ts` are sync changes; they follow the sync workflow and MAY update `docs/sync/`.

Documentation describes the current system, not its history:

- Write procedures, behavior, constraints, and rationale that stays true while the design stands. NEVER record why something was temporarily changed, incidents, account or billing state, or a change log; commits and pull requests carry that.
- Add a README only for what the files themselves cannot express. A harness or tool whose configuration is self-explanatory needs none.

Configuration files are the source of truth for what is set:

- Documentation MUST NOT mirror configuration: no per-key tables, current values, or enabled/disabled lists that a config file already states. Point to the file instead.
- Document only what the file cannot express: procedures, architecture, constraints and traps, deliberately unset keys, ownership, and validation rules. Put one key's rationale in a comment beside it when the consumer accepts comments.

For changes routed to `docs/`:

1. Read `docs/index.md` and every related page completely; follow their cross-references before editing.
2. Update the relevant existing page in the same change. Create a new focused topic page only when no current page fits.
3. Link new pages from `docs/index.md`.
4. Separate procedures, explanation, and reference with clear headings. Use direct language, concrete paths, and copy-pasteable commands.
5. Derive claims from the implementation and validated behavior. Never document guessed behavior, secrets, local credentials, or generated machine-specific values.
6. Validate links, paths, platform claims, and commands. Run `git diff --check` and the relevant code checks before handoff.

Documentation-only changes must still preserve navigation and factual accuracy. Do not generate filler pages, duplicate existing guidance, or cargo-cult documentation templates.

## Sync Contract

- Public sync entrypoint: `sync/src/main.ts`
- Invoke it with `bun run --cwd sync sync` from the repository root; installed runtime: `~/.local/share/agents/sync-current/sync`
- NEVER add `bin/` shell trampolines for sync
- Use TDD

## Git Contract

Commits:
- For harness-specific changes use `<harness>: ...`; for example `pi: configure fallback model`
- For generic changes: `docs:`, `sync:`, `ci:`, `deps:`, `skills(<skill>):`, `tools(<tool>):`

Integration and publication:
- Default to local integration into `main` and normal direct pushes after the relevant checks pass. Follow "Integrate and publish a change" in `docs/ci.md`.
- Isolate parallel tasks on short `work/<8-lowercase-hex>` branches, with the suffix generated mechanically. Assign one owner to integrate the final target.
- Preserve other work. Do not force-push, reset, discard changes, or mutate a shared checkout's branch or worktree state to integrate a task.
- Use a pull request when requested or required by server rules; follow "Merge a pull request" in `docs/ci.md`. Never bypass server rules; report blockers.
