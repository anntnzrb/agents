---
name: sysdiag
description: "Use when diagnosing a slow, hot, crashing, or full Mac, Linux, Windows, or WSL machine, or cleaning caches, duplicate files, build junk, and apps."
license: AGPL-3.0-or-later
---

# Sysdiag skill

Diagnose with the bundled evidence-first audit CLI, and clean up with it plus Mole, Czkawka, and RBU. This skill contains the executable CLI and its implementation guidance; the other three are external tools. Collect the smallest useful evidence, explain likely causes and confidence, and show the next safe action.

## Public entrypoint

```text
bun run <skill-dir>/src/main.ts <command>
```

Report-producing commands emit JSON, including runtime errors. Framework help, shell-completion, and command-line parse error output is not JSON report data. Unknown subcommands print usage text before the runtime-error JSON object and exit 1.

## Support boundary

- Treat Darwin/macOS as the primary tested target. Treat generic Linux and Windows 10/11 as secondary targets.
- Native Windows collection uses Windows PowerShell 5.1 when present, otherwise PowerShell 7. Inside WSL, host collection requires Windows interop and the host `powershell.exe` on a drvfs mount.
- Do not present BSD as supported. A future port requires a new capability matrix and tests.
- Unsupported, unavailable, permission-denied, stale, or not-applicable capabilities produce explicit skipped/limited results, not a fabricated value or an overall failure.
- Read `references/platform-matrix.md` before adding a probe or changing OS behavior.

## Operating loop

1. Use the bounded, read-only `snapshot` report as the broad baseline; use a focused alias when only one collector is needed.
2. Detect platform/runtime facts and collect only the runtime, read-only OS sources selected by the command.
3. Run the selected collectors with bounded subprocesses and output; `snapshot` and `doctor` run their independent collectors together.
4. Normalize observations into typed facts with source, timestamp, units, freshness, confidence, and redaction metadata.
5. Correlate probe data into ranked hypotheses and safe next actions; expose observations, limitations, and confidence without asserting a root cause from a point-in-time report.
6. Emit the JSON report and keep skipped, limited, and collection-error results distinct.
7. Read `references/operations.md` for the supported command contract, safety rules, evidence schema, correlation rules, and future-scope routing.

## Supported commands and unsupported scope

The executable currently exposes only these commands:

- `snapshot`: a bounded, read-only report using the baseline and all implemented collectors.
- `doctor`: the same bounded collector set presented for diagnosis; it does not remediate, run active network checks, or claim a root cause.
- `capabilities`: a read-only registry of available, partial, and unavailable measurement capabilities. A registry entry is not an additional command.
- `explain <input>`: reads a supplied JSON report file up to 1 MiB and returns an explanation wrapper without recollecting the host.
- `cpu`, `memory`, `storage`, `network`, `battery`, and `processes`: focused aliases that collect the corresponding implemented collector together with the baseline. On native Windows, `storage` also collects system-file and physical-disk evidence.
- `pagefile`, `power`, `startup`, `services`, `updates`, `security`, `reliability`, `devices`, `registry`, and `wsl`: focused Windows aliases for the corresponding `windows.*` collector. They run natively on Windows or against the Windows host through WSL interop; elsewhere they report skipped rather than fabricating data.
- `disk-usage`: an opt-in, high-cost, bounded depth-1 scan of fixed disk-consumption roots. It never runs inside `snapshot` or `doctor`; invoking the command is the consent.
- `permissions`: macOS only, read-only list of the apps and files with Accessibility, Input Monitoring, Screen Recording, and Full Disk Access grants, marking uninstalled apps, missing files, and allowed interpreters. The terminal needs Full Disk Access.
- `clean stale-permissions`: revokes the grants of uninstalled apps. It runs only by name, never through `all`; run `permissions` first and show the user what it would remove. Missing files need the user's own click in System Settings.
- `clean [target]`: explicit remediation over curated cache and maintenance targets. With no target it is the dry-run plan: measures applicable path targets, checks command-target availability, and deletes nothing. With a target id or `all`, it executes. Path deletions must resolve inside the user home. Store-manager targets run their owning tool rather than hand-deleting managed paths. Execution output is the audit record. Clean is never part of any report.

The executable has no sysdiag-specific shared collection flags. Framework-provided global flags are not collection controls.

`watch`, `system`, `load`, `filesystem`, `io`, `interfaces`, `addresses`, `routes`, `sockets`, `dns`, `latency`, `thermal`, `resources`, and `where-to-look` are future/unsupported command names, not available behavior. Route requests for them as unsupported or to the nearest supported command. Do not instruct users to invoke them.

Do not describe aspirational shared options such as `--json`, `--pretty`, `--timeout`, `--since`, `--interval`, `--duration`, `--max-items`, `--offline`, `--redact`, `--verbose`, or `--quiet` as accepted CLI flags.

Some of the unsupported names may appear as probe or capability identifiers inside a `snapshot`, `doctor`, or `capabilities` report. That report data does not make the name an invocable subcommand.

## Clean up

Diagnosis never deletes. "Why is my disk full" and "my computer is slow" end with findings and, at most, a preview.

| Need | Tool | Read first |
| --- | --- | --- |
| General cleanup: caches, app leftovers, project build output, installers | Mole (`mo`) | `references/mole.md` |
| Uninstall a Mac or Linux app | Mole | `references/mole.md` |
| Sizes under any path | `mo analyze --json <path>`; for fixed roots, `disk-usage` | `references/mole.md` |
| Duplicates, similar media, empty items, dead links, broken files | Czkawka (`czkawka_cli`) | `references/czkawka.md` |
| Uninstall Windows apps and clean their leftovers | RBU (`rbu.exe`) | `references/rbu.md` |
| One named cache, Nix garbage on Linux, Windows component store or Delivery Optimization, stale macOS permissions, or a cleanup that Mole cannot limit to what was approved | `clean`, then `clean <id>` | `references/operations.md` |

For a full cleanup, run them in this order: Mole, then uninstalls, then Czkawka. On macOS and Linux `mo clean` empties the Trash, which would destroy the undo for anything Czkawka moved there.

### Deletion rules

1. Preview with the tool's own dry run in this session and read all of its output. Save it as the record. A failed, partial, or older preview does not count.
2. Show the total, the largest groups, and what each costs: permanent, recoverable from the Trash, or downloaded again.
3. Remove only what the user approved from that preview. A request that leaves the choice to you, such as "clean up the safe stuff", approves caches, downloaded packages, old logs in the home folder, and build output that tools recreate. It does not approve system logs, personal files, duplicates, apps, app data, the Trash, registry keys, or `mo optimize`. When a tool cannot leave those out, use a narrower one.
4. Real runs scan again and most start without a prompt when no terminal is attached. Preview again right before a real run if anything changed since the approval, and stop if the list differs.
5. Prefer the Trash or Recycle Bin whenever the tool offers it.
6. When a tool skips or refuses a path, leave that path alone. Never fall back to `rm`, `find -delete`, or `Remove-Item`.
7. Never run `sudo` or elevate for a cleanup. Give the user the exact command. Mole adopts passwordless `sudo` by itself; check for that first, as `references/mole.md` describes.
8. Registry keys: only RBU may delete them, and only leftovers of an app the user chose to uninstall in the same run. Registry cleaners stay forbidden.
9. Report what was removed, skipped, and failed, from the tool's output or by checking the approved paths. Measure free space before and after yourself. Files moved to the Trash free nothing yet.

### Get a missing tool

When a cleanup request needs a tool that is missing, install it for the task without asking, then remove it. Diagnosis alone installs nothing. A tool that was already installed stays.

| System | Mole | Czkawka | RBU |
| --- | --- | --- | --- |
| Homebrew | `brew exec --formulae=mole -- mo <args>` | `brew exec --formulae=czkawka -- czkawka_cli <args>` | Not available |
| Nix without Homebrew | Linux: release archive. macOS: use `clean` targets | `nix shell nixpkgs#czkawka -c czkawka_cli <args>` | Not available |
| Windows | `scoop install mole` | `winget install qarmin.czkawka.cli` | Release archive |

- The first `brew exec` installs the formula and can exit `1` without running the command. Run it once more only if the output shows no sign of the command itself, and never repeat a real cleanup that way.
- `brew exec` leaves the formula installed. Compare `brew list --formula` before and after, and uninstall what you added.
- Mole's Homebrew formula is for macOS. On Linux, use the release archive tagged `-linux`.
- For a release archive, download it from the tool's GitHub releases into `<temp-dir>`, check it against the published SHA-256 file, run it there, and delete it.
- An older packaged version can lack a flag. Trust its `--help`.

## Reading the evidence

The CLI exists for agent consumers. Output is pretty-printed JSON and remains valid for jq. Read output in this order: `summary`, `hypotheses` and `actions`, `observations`, then raw `probes` data. Use summary and hypothesis text for human-readable sizes instead of re-deriving magnitudes from raw integers.

- ps CPU percentages are per-process lifetime averages, not current samples. High values on multi-hour processes are sustained drains; high values on minute-old processes are noise. Correlation only cites long-lived processes for CPU hypotheses. Windows process CPU percentages are derived with the same lifetime-average semantic.
- RSS sums across one application's processes overcount shared memory. Treat per-application group totals as relative rankings, not exact footprints.
- On Darwin use `pressureFreePercent` (kern.memorystatus_level) plus swap usage for memory pressure. `os.freemem`-style free bytes are not pressure. On Linux use MemAvailable-derived percentage. On Windows use commit charge versus commit limit. `FreePhysicalMemory` is not availability, and `availableBytes` includes reusable standby memory.
- Windows has no Unix load average. Runtime load averages are zero there by design and are never a health measurement. Use `processorQueueLength` as one instantaneous queue sample instead.
- Windows session 0 contains system and service processes. Correlation uses it as the ownership signal because Windows rows do not expose Unix uids.
- Windows sub-sources recorded as missing make the probe `limited` and name the missing source. Do not escalate privileges or treat the missing source as a clean result.
- With Fast Startup enabled, Windows Shut down hibernates the kernel, so uptime can survive repeated shutdowns. Restart is the full-boot reset path.
- Inside WSL, generic Windows host evidence uses the `windows-host.` probe prefix and Windows-only probes keep their `windows.*` ids, so Linux VM facts and Windows host facts never mix.
- Windows registry evidence is diagnosis only. Never run or recommend registry cleaners. Never edit the registry as a cleanup step, except as deletion rule 8 allows. Route stale program entries to Settings, the owning installer, or a reinstall.
- Hypotheses cite supporting observation ids. Prefer them over re-deriving facts from raw probe data.

## Safety and consent

- Never write system files, kill processes, change routes/DNS/power settings, install software, or expose secrets as part of diagnosis.
- Avoid passwords, tokens, full command arguments, private addresses, file contents, and user names unless requested. Redact by default.
- Numeric process uids are not user names. They are collected to distinguish root-owned services from user processes.
- Do not infer security compromise from one weak signal.
- Bound subprocesses, output bytes, process count, recursion, and wall time.
- Use argv arrays, never shell interpolation. Use environment allowlists and platform-specific command allowlists.
- Require confirmation immediately before any future active probe. Make offline/read-only mode the default.

## Evidence and report contract

Every fact has `id`, `kind`, `value`, `unit`, `source`, `observedAt`, `freshness`, `scope`, `confidence`, `redactions`, and `probeId`. Preserve raw source only when safe. Every probe records `status: ok | skipped | limited | error`, reason, duration, and resource impact. Reports contain `summary`, `observations`, `probes`, `hypotheses` with supporting and contradicting evidence, `actions` ranked by impact and safety, `limitations`, and `sources`. JSON is stable and versioned. Human output uses units, timestamps, uncertainty, and "not measured" rather than zero. Never turn a missing metric into a healthy result.
JSON reports are runtime-encoded and runtime-decoded with Effect Schema at the process boundary. `explain <input>` decodes its supplied JSON input through Effect Schema before wrapping it. Keep this validation explicit. It does not add commands or capabilities beyond those listed above.

## TypeScript/Effect implementation conventions

- Use stable Effect v4 with `effect`, `@effect/platform-bun`, `effect/cli`, Schema, and Bun's runtime integration.
- Use `BunRuntime.runMain` only at the process edge.
- Keep collectors and correlation as plain, runtime-independent TypeScript. Effect owns the CLI boundary, schema coding, and process exit.
- Model probe failures and unsupported capabilities as typed errors or results. Do not throw strings or catch and suppress failures.
- Use Effect structured concurrency, scopes, cancellation, and per-operation timeouts inside Effect code.
- Use Context.Service and Layers only at replaceable boundaries: clock, process runner, filesystem, network, and platform facts. Keep pure normalization and correlation functions independent.
- Prefer Bun/Node `os` APIs for the universal baseline, then read-only `sysctl`, procfs/sysfs, and machine-readable OS tools.
- Parse locale-independent formats, validate units, and preserve provenance.
- Keep adapters narrow and testable. Avoid shell pipelines and text scraping when a structured API exists.

## Evolution and documentation workflow

Before a change, identify the user-visible question, affected capability, platform evidence, safety class, and fallback.

- Update the matrix and operation contract with the implementation in the same change.
- Add a fixture or deterministic probe test for each new parser and a per-platform capability case. Do not require unsupported platforms to pass.
- Review performance, permissions, privacy, and stale-data behavior.
- Keep docs routed. Platform probes and fallbacks belong in `references/platform-matrix.md`. Command semantics, evidence, safety, resources, and where-to-look guidance belong in `references/operations.md`. SKILL.md contains only routing and invariant policy.
- Record tested OS and tool versions and evidence freshness in release notes or the project changelog when the host project provides one.

## Required follow-up reads

| Need                                                                       | Read                            | When                                                                                                        |
| -------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Platform probes, fallbacks, and support claims                             | `references/platform-matrix.md` | Before platform-specific implementation, parser changes, or support claims                                  |
| Command semantics, evidence, safety, resources, and where-to-look guidance | `references/operations.md`      | Before command design, diagnosis correlation, output/schema changes, active probes, or operational guidance |
| Mole commands, editions, and what each run removes                           | `references/mole.md`            | Before any `mo` command                                                                                      |
| Czkawka scans, delete methods, and JSON shapes                             | `references/czkawka.md`         | Before any `czkawka_cli` command                                                                            |
| RBU uninstalls, leftovers, and exit codes                                  | `references/rbu.md`             | Before any `rbu` command                                                                                    |
| Updating the cleanup-tool guidance                                         | `MAINTENANCE.md`                | A documented command is rejected, or the user asks to update the cleanup tools                              |
| Effect services, layers, schemas, concurrency, or runtime boundaries       | `skill://effect`                | When changing Effect implementation details                                                                 |
| TypeScript, Bun, types, or tooling                                         | `skill://typescript`            | When changing TypeScript/Bun implementation details                                                         |

If a reference conflicts with this file, preserve the narrower safety rule and current support boundary, then reconcile the reference in the same patch.
