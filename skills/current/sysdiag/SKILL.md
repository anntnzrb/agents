---
name: sysdiag
description: "Use when diagnosing a slow, hot, crashing, or full Mac, Linux, Windows, or WSL machine: CPU, memory, processes, disk, startup, updates."
license: AGPL-3.0-or-later
---

# Sysdiag skill

Use this evidence-first, read-mostly system audit CLI for diagnosis. This skill contains the executable CLI and its implementation guidance. Collect the smallest useful evidence, explain likely causes and confidence, and show the next safe action.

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
- Windows registry evidence is diagnosis only. Never run or recommend registry cleaners. Never edit the registry as a cleanup step. Route stale program entries to Settings, the owning installer, or a reinstall.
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
| Effect services, layers, schemas, concurrency, or runtime boundaries       | `skill://effect`                | When changing Effect implementation details                                                                 |
| TypeScript, Bun, types, or tooling                                         | `skill://typescript`            | When changing TypeScript/Bun implementation details                                                         |

If a reference conflicts with this file, preserve the narrower safety rule and current support boundary, then reconcile the reference in the same patch.
