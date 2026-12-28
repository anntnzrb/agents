# AGENTS.md

## Scope

Make durable changes in this repository (`~/src/agents/`). Sync replaces managed files in harness homes and generates launch wrappers. Never edit generated homes unless the user explicitly asks and the impact on the source is clear.

- `HARNESS.md` supplies global instructions to every harness. After editing it, review the result against [Model-facing text](docs/skills.md#model-facing-text) and run `git diff --check`.
- `skills/current/` holds published skills. `skills/legacy/` is archive-only. Follow the [skill gate](docs/skills.md) for every skill change, starting with [Create a skill](docs/skills.md#create-a-skill) for new skills. Keep tests, docs, and validation commands with the skill, outside `sync/test/` and `docs/sync/`.
- `harnesses/<harness>/` enables a supported harness. Keep its behavior, tests, and documentation there. Harness changes must not touch `docs/` or `sync/test/`.
- `sync/` owns reconciliation, wrappers, dependencies, and adapter contracts. Changes to [HarnessAdapters.ts](sync/src/domain/HarnessAdapters.ts) follow the sync workflow. Document sync behavior and adapter boundaries in `docs/sync/`.
- `sync/test/` covers sync behavior only. Harness names and paths may appear as fixtures or adapter boundaries. Never import harness implementations or assert harness-local behavior there.
- `tools/` holds managed tool sources. Sync validates shared settings in `agents.toml` and installs a copy under `~/.local/share/agents/`.
- `docs/` covers repository setup, layout, and workflows.

## Artifact independence

Wrappers, harness configuration, skills, and runtime adapters must consume installed state. Never load runtime code or configuration from this checkout.

Keep shared artifacts, prompts, examples, and defaults independent of this repository's layout and policies, including commit conventions. Respect the target project's conventions and explicit invocation context. Keep harness-specific behavior in its harness and instance settings in documented configuration files.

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

Use TDD. Run `sync/src/main.ts` from the repository root with `bun run --cwd sync sync`. The installed command is `~/.local/share/agents/sync-current/sync`. Never add shell trampolines under `bin/`.

Machine configuration owns long-running services and their updates. It can schedule `sync job` using the installed runtime. Keep service code out of this repository.

## Git Contract

Commits:
- For harness-specific changes use `<harness>: ...`; for example `pi: configure fallback model`
- For generic changes: `docs:`, `sync:`, `ci:`, `deps:`, `skills(<skill>):`, `tools(<tool>):`

Integration and publication:
- Default to local integration into `main` and normal direct pushes after the relevant checks pass. Follow "Integrate and publish a change" in `docs/ci.md`.
- Isolate parallel tasks on short `work/<8-lowercase-hex>` branches, with the suffix generated mechanically. Assign one owner to integrate the final target.
- Preserve other work. Do not force-push, reset, discard changes, or mutate a shared checkout's branch or worktree state to integrate a task.
- Use a pull request when requested or required by server rules; follow "Merge a pull request" in `docs/ci.md`. Never bypass server rules; report blockers.
