# Operations, evidence, and diagnosis

Read this reference before designing commands, orchestrating diagnosis, changing output schemas, adding active probes, or writing user-facing operational guidance. It defines the safe operating contract and where a user should look next.

## Supported operating modes

- **snapshot**: one bounded, read-only collection using the baseline and all implemented collectors. It is the default broad report; it does not generate network traffic, recurse through user files, or invoke privileged tools.
- **doctor**: the same bounded, read-only collector set as `snapshot`, presented for diagnosis. It does not silently add expensive probes, remediate, or run active network checks.
- **explain**: reads a supplied JSON report file and wraps it for interpretation without recollecting the host.
- **capabilities**: shows the current registry of implemented, partial, and unavailable measurements. Registry identifiers are not necessarily invocable commands.
- **focused aliases**: `cpu`, `memory`, `storage`, `network`, `battery`, and `processes` collect one implemented collector together with the baseline.
- **disk-usage**: an opt-in, high-cost, bounded depth-1 `du` scan of well-known hot spots (home, Library/caches on Darwin, home/XDG caches on Linux). It runs depth-1 scans in parallel with per-root timeouts, keeps partial output on timeout, and marks incomplete scans instead of fabricating completeness. It never runs inside `snapshot` or `doctor`; invoking the command is the consent.
- **clean**: explicit remediation, never part of any report. With no target argument it is the dry-run plan: it measures each applicable registry target and deletes nothing. With a target id or `all` it executes. Two target kinds exist: home-relative cache paths deleted after verification that the resolved parent stays inside the user home (symlink escapes are refused), and store-manager commands (nix garbage collection, Homebrew cleanup) executed as the proper tool because hand-deleting store paths corrupts them. Output is the audit record: per-target status, verified freed bytes when measurable, and tool output tails. The registry contains only regenerable targets; arbitrary user paths are never accepted, and there is no flag that widens the set.

The executable does not currently implement shared flags. Do not document `--json`, `--pretty`, `--timeout`, `--since`, `--interval`, `--duration`, `--max-items`, `--offline`, `--redact`, `--verbose`, or `--quiet` as accepted command-line options. JSON is the CLI's only output format, including errors.

`watch`, `system`, `load`, `filesystem`, `io`, `interfaces`, `addresses`, `routes`, `sockets`, `dns`, `latency`, `power`, `thermal`, `services`, `security`, `resources`, and `where-to-look` are future/unsupported commands. Route a request for one of these as unsupported or to a supported nearest command; do not present its guidance below as executable behavior.

## Safety and consent matrix

| Probe class                                                                             | Default               | Consent/guardrail                                                                                             |
| --------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------- |
| OS/runtime, CPU count, uptime, load, memory totals                                      | allowed               | bounded timeout                                                                                               |
| Memory pressure sources (kern.memorystatus_level, vm.swapusage, vm_stat, /proc/meminfo) | allowed               | bounded timeout                                                                                               |
| Process list, filesystem/mount metadata, interface metadata                             | allowed               | redact names/addresses as configured; numeric uid only, never user names; top-N ranked rows                   |
| Depth-1 `du` scans of well-known hot spots                                              | explicit command only | the `disk-usage` command itself is consent; bounded depth/bytes, per-root timeout, partial results on timeout |
| Recursive `du` beyond depth 1, arbitrary-path file scans, detailed disk inventory       | off                   | explicit user path, max depth/bytes, cancellation; not implemented                                            |
| Ping, DNS query, route trace, network-quality, throughput                               | off                   | explain destination/data/traffic and require consent                                                          |
| `powermetrics`, sustained thermal/frequency sampling                                    | off                   | explain privilege/CPU cost; bounded duration and consent                                                      |
| Logs, journal, service-manager inspection                                               | off unless asked      | narrow source/time window, bounded lines, redact                                                              |
| Remediation (kill, write, route/DNS/power changes)                                      | never in diagnosis    | the `clean` command implements cache remediation: dry-run plan by default, explicit target selection as consent, audit-record output; process/system mutation remains unimplemented |

An unavailable permission is not permission to escalate. Do not use `sudo` automatically. If an operation could reveal credentials, private addresses, user names, command arguments, or file contents, ask for a narrower scope or redact it.

## Evidence model

A report is versioned and has `reportId`, `schemaVersion`, `startedAt`, `completedAt`, `hostScope`, `platform`, `mode`, `observations`, `hypotheses`, `actions`, `limitations`, and `sources`. Keep raw evidence separate from interpretation.

Each observation should include:

```text
id, kind, value, unit, source, observedAt, freshness, scope,
confidence, redactions, probeId
```

Each probe result includes `probeId`, `status` (`ok`, `skipped`, `limited`, `error`), `reason`, `durationMs`, `cost` (`low`, `medium`, `high`), `active`, and safe source metadata. A skipped probe is normal for no battery, unavailable PSI, unsupported OS keys, containers, denied permissions, or an intentionally disabled active mode. `error` means collection failed unexpectedly; it does not erase successful sibling probes.

Human reports should lead with:

1. **Summary**: one or two sentences answering the question, with confidence and time window.
2. **What was observed**: facts and units, not conclusions disguised as facts.
3. **Likely causes**: ranked hypotheses, each citing supporting and contradicting evidence.
4. **What to do next**: safe, reversible checks first; label actions that need consent or privilege.
5. **Limits**: missing/denied/stale metrics, platform caveats, and redactions.

Use “not measured,” “unavailable,” or “stale” rather than `0`, `false`, or healthy-looking defaults. Machine output must be stable, versioned, deterministic in field names, and suitable for later `explain` without requiring the original host.
After the runtime refactor, report JSON is runtime-encoded and runtime-decoded with Effect Schema at the process boundary, and `explain` decodes its supplied JSON input through Effect Schema before wrapping it. This runtime validation does not expand the supported command or capability set.

## Diagnosis guidance for current reports

The current commands produce bounded point-in-time evidence; the guidance below describes interpretation limits, not additional collectors or commands. Use `snapshot` or `doctor` first, then a focused alias when the question is narrower. Keep each conclusion tied to observed probe data and its status.

### General diagnosis

Treat uptime, load average, logical CPU count, runtime memory totals/free memory, interface metadata, storage rows, process rows, and battery rows as observations only when the corresponding probe is present and not skipped. Do not claim a root cause from one high load, low free-memory estimate, process row, full filesystem, or battery percentage. State the source, timestamp, and limitations.

### Slowness

The CLI does not implement `watch` or sustained sampling. A report can describe only a point in time; it cannot establish a rate, delta, latency, IO wait, thermal throttle, or persistent saturation. Route a request for those measurements as unsupported, or ask for another bounded snapshot rather than documenting an unavailable command.

### Power and battery

The `battery` alias reports battery state when the implemented platform source exposes it. Do not infer battery health, thermal state, power efficiency, cycle wear, or wake causes from the available percentage/status fields. `power` and `thermal` are unsupported; route those requests as unsupported.

### Memory and storage

The `memory` alias reports runtime totals/free memory and platform fields when available; free memory is an instantaneous estimate, not pressure or reclaimable memory. The `storage` alias reports bounded filesystem capacity metadata from its source. It does not recursively scan user files, establish inode pressure, inspect snapshots/quotas, or measure storage latency.

### Network

The `network` alias reports interface metadata without network traffic. It does not implement addresses, routes, sockets, DNS, latency, throughput, or reachability checks. Redact any private address data exposed by a source, and route requests for those future commands as unsupported. A lack of interface evidence does not prove that the network is down.
## Resource and human-inspection routing (not CLI commands)

The current CLI has no `resources` or `where-to-look` command. When users request either future command, route it as unsupported; this reference only records safe guidance for a future implementation. For current reports, map symptoms to the nearest supported command: `snapshot` or `doctor` for a bounded overview, and `cpu`, `memory`, `storage`, `network`, or `battery` for a focused collector. Deeper sources remain conceptual routing, not behavior this CLI performs: CPU/load → runtime APIs and bounded process evidence; memory → runtime totals and platform memory sources; storage → `df` and mount metadata; network → interface metadata without traffic; battery → platform battery sources.

Human inspection may use macOS Activity Monitor, Console, Disk Utility, System Settings Battery/Energy, or Linux `top`/`htop`, `free`, `vmstat`, `iostat`, `df`, `journalctl`, `systemctl`, `/proc`, and `/sys` as applicable. State which tools are optional and which output may contain sensitive data. Never recommend BSD/Windows-specific paths as current support.
## Implementation and evolution guidance

Collectors must be idempotent, bounded, cancellable, and independently reportable. Correlation should be pure and preserve evidence IDs. Keep platform adapters separate from shared schemas; add a capability entry before wiring a probe. A change is complete only when it documents source, units, permissions, active/noisy classification, timeout, freshness, fallback, redaction, and supported Darwin/Linux fixture coverage. Prefer a small new focused command over expanding `doctor` into an expensive omnibus scan.

For a production incident, capture the report schema version, host platform/version, command and flags, capability results, timestamps, and tool versions. Avoid uploading raw reports by default; if sharing is requested, provide a redaction preview and require explicit destination consent.
