---
name: sysdiag
description: "Use when diagnosing a slow, hot, or full Mac/Linux machine: CPU, memory pressure, processes to kill, disk usage."
license: AGPL-3.0-or-later
---

# Sysdiag skill

Build an evidence-first, read-mostly cross-platform Unix audit CLI. This skill guides diagnosis and contains the executable CLI, including its implementation and patching guidance. Keep the user's question visible: collect the smallest useful evidence, explain likely causes and confidence, and show the next safe action.

## Public entrypoint

```text
bun run <skill-dir>/src/main.ts <command>
```

The CLI emits JSON only, including errors. Supported commands are `snapshot`, `doctor`, `capabilities`, `explain <input>` (a JSON report file), `clean [target]`, and the focused aliases `cpu`, `memory`, `storage`, `network`, `battery`, `processes`, and `disk-usage`.

## Support boundary

- Treat Darwin/macOS as the primary tested target, generic Linux as secondary, and portable Unix APIs as the baseline.
- Do not present BSD or Windows as supported. A future port requires a new capability matrix and tests.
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
- `explain <input>`: reads the supplied JSON report file and returns an explanation wrapper without recollecting the host.
- `cpu`, `memory`, `storage`, `network`, `battery`, and `processes`: focused aliases that collect the corresponding implemented collector together with the baseline.
- `disk-usage`: an opt-in, high-cost, bounded depth-1 `du` scan of well-known hot spots. It never runs inside `snapshot` or `doctor`; invoking the command is the consent.
- `clean [target]`: explicit remediation over a curated registry of regenerable-cache targets. With no target it is the dry-run plan: measures every applicable target and deletes nothing. With a target id or `all` it executes: path deletions are verified to resolve inside the user home, and store-manager targets (nix garbage collection, Homebrew cleanup) run the proper tool rather than hand-deleting store paths. The output is the audit record. Clean is never part of any report.

There are no shared flags documented or implemented by this CLI. `watch`, `system`, `load`, `filesystem`, `io`, `interfaces`, `addresses`, `routes`, `sockets`, `dns`, `latency`, `power`, `thermal`, `services`, `security`, `resources`, and `where-to-look` are future/unsupported command names, not available behavior. Route requests for them as unsupported (or to the nearest supported command); do not instruct users to invoke them. Likewise, do not describe aspirational shared options such as `--json`, `--pretty`, `--timeout`, `--since`, `--interval`, `--duration`, `--max-items`, `--offline`, `--redact`, `--verbose`, or `--quiet` as accepted CLI flags.

Some of the unsupported names may appear as probe or capability identifiers inside a `snapshot`, `doctor`, or `capabilities` report. That report data does not make the name an invocable subcommand.

## Reading the evidence

The CLI exists for agent consumers, not human eyeballs. Output is pretty-printed JSON, valid for jq. Read it in this order: `summary` for the headline facts, then `hypotheses` and `actions` for pre-digested, evidence-cited findings, then `observations`, and only then raw `probes` data. Raw byte counts live in probe data for precision; the summary and hypothesis text already carries human-readable sizes, so prefer them over re-deriving magnitudes from raw integers.

- ps CPU percentages are per-process lifetime averages, not current samples. High values on multi-hour processes are sustained drains; high values on minute-old processes are noise. Correlation only cites long-lived processes for CPU hypotheses.
- RSS sums across one application's processes overcount shared memory. Treat per-application group totals as relative rankings, not exact footprints.
- On Darwin the honest memory-pressure signal is `pressureFreePercent` (kern.memorystatus_level) plus swap usage; `os.freemem`-style free bytes are not pressure. On Linux use MemAvailable-derived percentage.
- Hypotheses cite supporting observation ids. Prefer them over re-deriving facts from raw probe data.

## Safety and consent

Never write system files, kill processes, change routes/DNS/power settings, install software, or expose secrets as part of diagnosis. Avoid passwords, tokens, full command arguments, private addresses, file contents, and user names unless requested; redact by default. Numeric process uids are not user names and are collected to distinguish root-owned services from user processes. Do not infer security compromise from one weak signal. Bound subprocesses, output bytes, process count, recursion, and wall time. Use argv arrays (never shell interpolation), environment allowlists, and platform-specific command allowlists. Require confirmation immediately before any future active probe, and make offline/read-only mode the default.

## Evidence and report contract

Every fact has `id`, `kind`, `value`, `unit`, `source`, `observedAt`, `freshUntil` or `freshness`, `scope`, `confidence`, and `redactions`; preserve raw source only when safe. Every probe records `status: ok | skipped | limited | error`, reason, duration, and resource impact. Reports contain `summary`, `observations`, `hypotheses` (with supporting and contradicting evidence), `actions` ranked by impact/safety, `limitations`, and `sources`. JSON is stable and versioned; human output uses units, timestamps, uncertainty, and "not measured" rather than zero. Never turn a missing metric into a healthy result.
After the runtime refactor, JSON reports are runtime-encoded and runtime-decoded with Effect Schema at the process boundary, and `explain <input>` decodes its supplied JSON input through Effect Schema before wrapping it. Keep this validation explicit; it does not add commands or capabilities beyond those listed above.

## TypeScript/Effect implementation conventions

Use stable Effect v4 with `effect`, `@effect/platform-bun`, `effect/cli`, Schema, and Bun's runtime integration. Use `BunRuntime.runMain` only at the process edge. Keep collectors and correlation as plain, runtime-independent TypeScript; Effect owns the CLI boundary, schema coding, and process exit. Model probe failures and unsupported capabilities as typed errors/results; do not throw strings or catch-all and suppress failures. Use Effect structured concurrency, scopes, cancellation, and per-operation timeouts inside Effect code. Use Context.Service and Layers only at replaceable boundaries (clock, process runner, filesystem, network, platform facts), keeping pure normalization/correlation functions independent. Prefer Bun/Node `os` APIs for the universal baseline, then read-only `sysctl`, procfs/sysfs, and machine-readable OS tools. Parse locale-independent formats, validate units, and preserve provenance. Keep adapters narrow and testable; avoid shell pipelines and text scraping when a structured API exists.

## Evolution and documentation workflow

Before a change, identify the user-visible question, affected capability, platform evidence, safety class, and fallback. Update the matrix and operation contract with the implementation in the same change. Add a fixture or deterministic probe test for each new parser and a per-platform capability case; do not require unsupported platforms to pass. Review performance, permissions, privacy, and stale-data behavior. Keep docs routed: platform probes and fallbacks belong in `references/platform-matrix.md`; command semantics, evidence, safety, resources, and where-to-look guidance belong in `references/operations.md`; SKILL.md contains only routing and invariant policy. Record tested OS/tool versions and evidence freshness in release notes or the project changelog when the host project provides one.

## Required follow-up reads

| Need                                                                       | Read                            | When                                                                                                        |
| -------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Platform probes, fallbacks, and support claims                             | `references/platform-matrix.md` | Before platform-specific implementation, parser changes, or support claims                                  |
| Command semantics, evidence, safety, resources, and where-to-look guidance | `references/operations.md`      | Before command design, diagnosis correlation, output/schema changes, active probes, or operational guidance |
| Effect services, layers, schemas, concurrency, or runtime boundaries       | `skill://effect`                | When changing Effect implementation details                                                                 |
| TypeScript, Bun, types, or tooling                                         | `skill://typescript`            | When changing TypeScript/Bun implementation details                                                         |

If a reference conflicts with this file, preserve the narrower safety rule and current support boundary, then reconcile the reference in the same patch.
