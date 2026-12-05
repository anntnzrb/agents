# Operations, evidence, and diagnosis

## Section index

- [Supported operating modes](#supported-operating-modes)
- [Safety and consent matrix](#safety-and-consent-matrix)
- [Evidence model](#evidence-model)
- [Correlation rules](#correlation-rules)
- [Interpretation notes for current collectors](#interpretation-notes-for-current-collectors)
- [Diagnosis guidance for current reports](#diagnosis-guidance-for-current-reports)
- [Resource and human-inspection routing](#resource-and-human-inspection-routing-not-cli-commands)
- [Implementation and evolution guidance](#implementation-and-evolution-guidance)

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

Use "not measured," "unavailable," or "stale" rather than `0`, `false`, or healthy-looking defaults. Machine output must be stable, versioned, deterministic in field names, and suitable for later `explain` without requiring the original host.
After the runtime refactor, report JSON is runtime-encoded and runtime-decoded with Effect Schema at the process boundary, and `explain` decodes its supplied JSON input through Effect Schema before wrapping it. This runtime validation does not expand the supported command or capability set.

## Correlation rules

Correlation is a pure function over collected probe payloads. It derives normalized observations, ranked hypotheses, and safe next actions; it never asserts a root cause. Current rules and their evidence:

- **sustained-cpu-consumers**: a process with lifetime-average CPU at or above 5% over at least one hour of elapsed life. The lifetime-average semantic makes long-lived values meaningful and short-lived ones noise; the rule exists because of that floor, not despite it.
- **idle-memory-cruft**: a non-root process idle (CPU under 0.5%) for 12+ hours while holding 100 MB or more resident memory. Ownership (numeric uid) decides user vs system, because user applications can live in any path, including /nix/store.
- **memory-pressure-elevated**: Darwin `pressureFreePercent` (kern.memorystatus_level) below 30%, or Linux MemAvailable-derived percentage below 30%; swap usage ratio is supporting evidence. Never use os.freemem-style free bytes as a pressure signal.
- **long-uptime-memory-churn**: uptime of 7+ days combined with memory-pressure evidence; low confidence, advisory only.
- **load-exceeds-cores**: 1-minute load average above logical CPU count; low confidence because load is a queue length, not utilization.
- **root-volume-low-space**: root filesystem available bytes below 15% of capacity. On APFS this is shared-container free space; say so.
- **volume-remnant**: a mount under /Volumes, /media, or /run/media not backed by the system disk device, with capacity under 10 GiB; consistent with a leftover installer image or removable device; low confidence.
- **sleep-prevention-active**: Darwin pmset assertions of type PreventSystemSleep, PreventUserIdleSystemSleep, or PreventUserIdleDisplaySleep currently held, with owning process names. Direct measurement, high confidence; it answers "what is keeping this Mac awake" without inference.

Rules emit evidence-cited hypotheses only when their inputs exist; missing probes produce no hypotheses, not healthy silence.

## Interpretation notes for current collectors

### Processes

The process collector ranks by lifetime-average CPU and resident memory, caps each ranked list, and aggregates per-application groups keyed by the first `.app` bundle in the executable path or by executable basename. CPU percentages are lifetime averages per process, not current samples: a 15% value over 30 hours is a sustained drain, while the same value over one minute is startup noise. RSS sums across one application's processes overcount shared memory; treat group totals as relative rankings.

### System identity

The system probe reports `distributionId` (os-release ID machine token), `distributionLike` (os-release ID_LIKE family, omitted when empty), `initSystem` ("launchd" on Darwin, the /proc/1/comm name on Linux), `nixStorePresent`, and `systemManager` ("nixos" or "nix-darwin"). These facts decide which inspection paths are valid: systemd-only tooling (journalctl, systemctl, loginctl) does not exist on sysvinit/runit/OpenRC/busybox systems, and Nix-managed systems keep packages and services in immutable /nix/store paths, so executable-path heuristics never imply ownership or system-ness there; the numeric uid does. Distro families differ in package management and file layout; use `distributionId`/`distributionLike` rather than parsing PRETTY_NAME.

### Memory

On Darwin the collector reads kern.memorystatus_level (`pressureFreePercent`), vm.swapusage, and vm_stat counters. vm_stat counter rows are cumulative since boot; "Pages occupied by compressor" times the page size is current memory held compressed. On Linux the collector reads /proc/meminfo; MemAvailable is the honest availability signal. Never substitute os.freemem for either.

### Storage

`df` capacity rows are observations, not answers. On APFS every volume in one container reports the same shared free space, and purgeable data or snapshots can differ from `df` figures. The `disk-usage` command exists because `df` cannot say what consumes space; prefer it over hand-rolled du pipelines.

## Diagnosis guidance for current reports

Use `snapshot` or `doctor` first, then a focused alias when the question is narrower. Keep each conclusion tied to observed probe data and its status. Do not claim a root cause from one high load, one process row, one full filesystem, or one battery percentage. State the source, timestamp, and limitations.

### Slowness

The CLI does not implement `watch` or sustained sampling. A report can describe only a point in time; it cannot establish a rate, delta, latency, IO wait, thermal throttle, or persistent saturation. Route a request for those measurements as unsupported, or ask for another bounded snapshot rather than documenting an unavailable command.

### Power and battery

The `battery` alias reports battery state when the implemented platform source exposes it. Do not infer battery health, thermal state, power efficiency, cycle wear, or wake causes from the available percentage/status fields. On Darwin, sleep-prevention assertions are collected in `snapshot` and `doctor` through `pmset -g assertions` and surface as the `sleep-prevention-active` hypothesis with owning process names; there is no separate command for them. `power` as a broader command and `thermal` remain unsupported: powermetrics, thermal sampling, and energy-impact attribution are not implemented; route those requests as unsupported. Sustained-CPU hypotheses are the closest available battery-drain evidence.

### Network

The `network` alias reports interface metadata without network traffic. It does not implement addresses, routes, sockets, DNS, latency, throughput, or reachability checks. Redact any private address data exposed by a source, and route requests for those future commands as unsupported. A lack of interface evidence does not prove that the network is down.

## Resource and human-inspection routing (not CLI commands)

The current CLI has no `resources` or `where-to-look` command. When users request either future command, route it as unsupported; this reference only records safe guidance for a future implementation. For current reports, map symptoms to the nearest supported command: `snapshot` or `doctor` for a bounded overview, `processes` for CPU/memory offenders, `memory` for pressure detail, `storage` and `disk-usage` for capacity and consumption, `network` for interface metadata, `battery` for battery state.

Human inspection may use macOS Activity Monitor, Console, Disk Utility, System Settings Battery/Energy, or Linux `top`/`htop`, `free`, `vmstat`, `iostat`, `df`, `/proc`, and `/sys` as applicable. Log and service inspection depends on the init system reported in the system identity evidence: `journalctl`/`systemctl` apply only when pid 1 is systemd; on sysvinit, runit, OpenRC, or busybox systems, inspect `/var/log` files and the init's own service tooling instead. On declaratively managed systems (`systemManager` nixos or nix-darwin) configuration is rebuilt declaratively, not edited in place, and `/run/current-system` points at the active system closure. State which tools are optional and which output may contain sensitive data. Never recommend BSD/Windows-specific paths as current support.

## Implementation and evolution guidance

Collectors must be idempotent, bounded, cancellable, and independently reportable. Correlation should be pure and preserve evidence IDs. Keep platform adapters separate from shared schemas; add a capability entry before wiring a probe. A change is complete only when it documents source, units, permissions, active/noisy classification, timeout, freshness, fallback, redaction, and supported Darwin/Linux fixture coverage. Prefer a small new focused command over expanding `doctor` into an expensive omnibus scan.

For a production incident, capture the report schema version, host platform/version, command and flags, capability results, timestamps, and tool versions. Avoid uploading raw reports by default; if sharing is requested, provide a redaction preview and require explicit destination consent.
