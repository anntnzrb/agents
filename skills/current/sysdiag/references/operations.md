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
- **explain**: reads a supplied JSON report file up to 1 MiB and wraps it for interpretation without recollecting the host.
- **capabilities**: shows the current registry of implemented, partial, and unavailable measurements. Registry identifiers are not necessarily invocable commands.
- **portable focused aliases**: `cpu`, `memory`, `storage`, `network`, `battery`, and `processes` collect one implemented collector together with the baseline. On native Windows, `storage` also collects the `windows.storage` system-file and physical-disk probe.
- **Windows focused aliases**: `pagefile`, `power`, `startup`, `services`, `updates`, `security`, `reliability`, `devices`, `registry`, and `wsl` collect the matching `windows.*` probe together with the baseline. They work natively on Windows and against the Windows host through WSL interop. Elsewhere the Windows probe reports skipped. They do not add the generic Windows host probes; use `snapshot` or `doctor` inside WSL when host capacity or generic host evidence matters.
- **disk-usage**: an opt-in, high-cost, bounded scan of fixed disk-consumption roots. It never runs inside `snapshot` or `doctor`; invoking the command is the consent.
- **clean**: explicit remediation, never part of any report. With no target argument it is the dry-run plan: it measures applicable path targets, checks command-target availability, and deletes nothing. Plan output reports measured sizes, command availability, and skip reasons. With a target id or `all` it executes. Execution output is the audit record: per-target status, verified freed bytes when measurable, and tool output tails.

- **permissions**: macOS only and read-only. It lists the system privacy (TCC) grants for Accessibility, Input Monitoring, event posting, Screen Recording, and Full Disk Access, with the home directory shortened to `~`. It never runs inside `snapshot` or `doctor`. Without Full Disk Access for the terminal it returns the error object.

The executable has no sysdiag-specific shared collection flags. Framework-provided global flags are not collection controls. Do not document `--json`, `--pretty`, `--timeout`, `--since`, `--interval`, `--duration`, `--max-items`, `--offline`, `--redact`, `--verbose`, or `--quiet` as accepted command-line options. Report-producing commands use JSON, including runtime errors. Framework help, shell-completion, and command-line parse error output is not JSON report data; unknown subcommands print usage text before the runtime-error JSON object and exit 1.

`watch`, `system`, `load`, `filesystem`, `io`, `interfaces`, `addresses`, `routes`, `sockets`, `dns`, `latency`, `thermal`, `resources`, and `where-to-look` are future/unsupported commands. Route a request for one of these as unsupported or to a supported nearest command; do not present its guidance below as executable behavior.

### Disk-usage roots and walkers

On Darwin the roots are home, `Library`, `Library/Caches`, `Library/Logs`, `Library/Developer`, and `.cache`. On Linux they are home, `.cache`, `.local/share`, and `.local/state`. Both use `du -xkd 1` in parallel with a 60-second timeout per root, keep partial output on timeout, and mark incomplete scans. Each root is capped at 64 entries. A root with no entries and no completed scan is omitted; that case can mean an absent or unreadable root rather than an empty one.

On Windows there is no `du` dependency. A Node filesystem walker scans home, `AppData\Local`, `AppData\Roaming`, `AppData\Local\Temp`, the system-drive root, `ProgramData`, `$Recycle.Bin`, and `%SystemRoot%\SoftwareDistribution` in parallel under one shared 60-second deadline. Entries are depth-1 children: each child directory is sized recursively, and loose files in the root are aggregated into one synthetic `<files>` entry. Results are capped at 64 entries per root. Sizes are logical file lengths. Links and junctions are never followed. Unreadable entries inside an accessible root, files in use, and deadline expiry mark the scan incomplete rather than empty. An unreadable root is omitted. If every root is omitted, the probe is `error`. The `%SystemRoot%\SoftwareDistribution` root is measurement only; it is never a clean target.

### Clean targets

This section covers the `clean` command. For tool choice and the rules for Mole, Czkawka, and RBU, follow "Clean up" in `SKILL.md`.

The registry contains only curated cache and maintenance targets. Most targets regenerate or re-download; exceptions such as crash dumps carry evidence-loss cost in their descriptions. Arbitrary user paths are never accepted, and no flag widens the set. Path deletions must verify inside the user home after path resolution. Symlink or junction escapes are refused. Files that are locked or in use are skipped and reported. The audit record omits `freedBytes` when a path cannot be measured or a command tool does not report them.

Current target groups:

- Cross-platform package caches: `uv-cache`, `pip-cache`, `npm-cache`, and `bun-cache` re-download their contents on demand.
- Browser caches: `firefox-cache` and `chrome-cache` apply on Darwin, Linux, and Windows; `edge-cache` applies on Windows. On Windows, Chrome and Edge targets cover per-profile `Cache` and `Code Cache` directories, while Firefox covers per-profile `cache2` directories. Rebuilding them can slow the next browsing session.
- Darwin/Linux maintenance: `homebrew-downloads`, `updater-caches`, `codex-runtimes`, `nix-garbage`, and `brew-cleanup`. `nix-garbage` runs the Nix collector rather than touching `/nix/store` by hand; `brew-cleanup` runs Homebrew's own cleanup.
- `stale-permissions` (Darwin): revokes grants whose bundle id Launch Services cannot locate. `all` excludes it because a reinstalled app then has to ask again. `tccutil` rejects the id of an uninstalled app, so the target registers a temporary placeholder app with that id in `~/Applications`, resets the grant, and deletes the placeholder. It never edits the database. The outcome is read back from the database: `error` lists each grant that survived. `tccutil` cannot address grants held by plain files; report those for removal in System Settings.
- `windows-temp`: deletes only entries inside `%USERPROFILE%\AppData\Local\Temp` whose modification time is at least 24 hours old. The temp directory itself and recent entries remain.
- `crash-dumps`: deletes entries inside `%USERPROFILE%\AppData\Local\CrashDumps`. This destroys crash evidence a developer may need, so present that cost before execution.
- `shader-caches`: deletes contents of Direct3D, NVIDIA, and AMD shader-cache directories. They regenerate, at the cost of slower first launches or shader-compilation stutter. Running games can hold files open; locked entries are skipped.
- `dism-component-cleanup`: runs `%SystemRoot%\System32\Dism.exe /Online /Cleanup-Image /StartComponentCleanup`. This is the supported WinSxS cleanup path. It never uses `/ResetBase`, so installed updates remain removable. It requires an elevated Windows shell and has a 30-minute timeout.
- `delivery-optimization`: runs `Delete-DeliveryOptimizationCache -Force` through Windows PowerShell. Windows Update re-downloads what it needs. It requires an elevated Windows shell and has a 5-minute timeout.

Admin-only Windows targets appear in plan mode with command availability and carry `skippedReason` without elevation. Execution returns `skipped` for them rather than trying to elevate. `clean` never targets `Windows\SoftwareDistribution`, `Windows.old`, registry hives, registry keys, or arbitrary user paths. Never delete WinSxS by hand; `dism-component-cleanup` is the only supported target for it. Inside WSL, `clean` applies to the Linux home only and does not remediate the Windows host through interop.

## Safety and consent matrix

| Probe class | Default | Consent/guardrail |
| --- | --- | --- |
| OS/runtime, CPU count, uptime, load, memory totals | allowed | bounded timeout |
| Memory pressure sources (kern.memorystatus_level, vm.swapusage, vm_stat, /proc/meminfo, Windows perf memory counters) | allowed | bounded timeout |
| Process list, filesystem/mount metadata, interface metadata | allowed | redact names/addresses as configured; numeric uid only on Unix, never user names; top-N ranked rows |
| Windows CIM, registry-value, service, startup, update, security, and device metadata | allowed | one read-only batched PowerShell plan, fixed sections, bounded lanes/output/timeouts; no writes |
| Windows event log reliability queries | allowed | counts, latest timestamps, and faulting or hanging application names only; never message text or payloads beyond that application-name field |
| Windows registry reads | allowed | selected diagnostic keys and hive file sizes only; the CLI never writes the registry, and registry cleaners are never allowed. The one exception, RBU leftovers, is in `SKILL.md` |
| Depth-1 `du` scans of fixed disk-consumption roots | explicit command only | the `disk-usage` command itself is consent; bounded depth/bytes, per-root timeout, partial results on timeout |
| Windows disk-usage filesystem walk | explicit command only | the `disk-usage` command itself is consent; fixed roots, one deadline, no junction following, incomplete on denial or timeout |
| Recursive `du` beyond depth 1, arbitrary-path file scans, detailed disk inventory | off | explicit user path, max depth/bytes, cancellation; not implemented |
| Ping, DNS query, route trace, network-quality, throughput | off | explain destination/data/traffic and require consent |
| `powermetrics`, sustained thermal/frequency sampling | off | explain privilege/CPU cost; bounded duration and consent |
| Logs, journal, service-manager inspection beyond the implemented Windows event counts | off unless asked | narrow source/time window, bounded lines, redact |
| Remediation (kill, write, route/DNS/power/settings changes) | never in diagnosis | the `clean` command implements only the curated cache and maintenance targets: dry-run plan by default, explicit target selection as consent, audit-record output; other process/system mutation remains unimplemented |
| Windows service or registry mutation, pagefile changes, powercfg overrides, Windows Update control | never automated | the CLI does not perform these changes; route the user to the owning Windows settings or management tool |

An unavailable permission is not permission to escalate. Do not use `sudo` automatically or ask Windows for elevation as a diagnostic shortcut. If an operation could reveal credentials, private addresses, user names, command arguments, event message text, or file contents, narrow the scope or redact the data.

## Evidence model

A report is versioned and has `reportId`, `schemaVersion`, `startedAt`, `completedAt`, `hostScope`, `platform`, `mode`, `summary`, `observations`, `probes`, `hypotheses`, `actions`, `limitations`, and `sources`. Keep raw evidence separate from interpretation.

Each observation should include:

```text
id, kind, value, unit, source, observedAt, freshness, scope,
confidence, redactions, probeId
```

Each probe result includes `probeId`, `status` (`ok`, `skipped`, `limited`, `error`), `reason`, `durationMs`, `cost` (`low`, `medium`, `high`), `active`, and safe source metadata. A skipped probe is normal for no battery, unavailable PSI, unsupported OS keys, containers, denied permissions, or an intentionally disabled active mode. Windows sub-sources that the batch records as missing make a probe `limited`, not skipped. `error` means collection failed unexpectedly; it does not erase successful sibling probes.

Inside WSL the Linux VM keeps normal probe ids. Generic probes that describe the Windows host use the `windows-host.` prefix and `windows-host` scope. Windows-only host probes keep their `windows.*` ids; observations derived only from them keep scope `host`, so use the probe id for their Windows locality. Compare like with like.

Human reports should lead with:

1. **Summary**: one or two sentences answering the question, with confidence and time window.
2. **What was observed**: facts and units, not conclusions disguised as facts.
3. **Likely causes**: ranked hypotheses, each citing supporting and contradicting evidence.
4. **What to do next**: safe, reversible checks first; label actions that need consent or privilege.
5. **Limits**: missing/denied/stale metrics, platform caveats, and redactions.

Use "not measured," "unavailable," or "stale" rather than `0`, `false`, or healthy-looking defaults. Machine output must be stable, versioned, deterministic in field names, and suitable for later `explain` without requiring the original host.
Report JSON is runtime-encoded and runtime-decoded with Effect Schema at the process boundary. `explain` decodes its supplied JSON input through Effect Schema before wrapping it. This runtime validation does not expand the supported command or capability set.

## Correlation rules

Correlation is a pure function over collected probe payloads. It derives normalized observations, ranked hypotheses, and safe next actions; it never asserts a root cause. Rules emit evidence-cited hypotheses only when their inputs exist; missing probes produce no hypotheses, not healthy silence.

### Generic rules

- **sustained-cpu-consumers**: lifetime-average CPU at or above 5% over at least one hour of elapsed life. The lifetime-average semantic makes long-lived values meaningful and short-lived ones noise.
- **idle-memory-cruft**: a non-system process idle below 0.5% CPU for 12+ hours while holding 100 MiB or more resident memory. Unix ownership uses numeric uid 0; Windows ownership uses session 0 before path heuristics.
- **memory-pressure-elevated**: Darwin `pressureFreePercent` below 30%, or available memory below 30% where only the available-memory shape exists; swap usage above 50% is supporting evidence. On Windows this is secondary evidence only, because commit charge is the primary pressure signal.
- **long-uptime-memory-churn**: uptime of 7+ days together with either memory-pressure evidence or swap usage above 25%; low confidence, advisory only.
- **load-exceeds-cores**: 1-minute load average divided by logical CPUs above 1; low confidence because load is a queue length, not utilization. Windows runtime load averages are zero placeholders, and the Windows CPU probe omits load average.
- **root-volume-low-space**: root filesystem or Windows system drive available bytes below 15% of capacity. On APFS this is shared-container free space; say so.
- **volume-remnant.<mount>**: a mount under `/Volumes`, `/media`, or `/run/media` not backed by the system disk device, with capacity under 10 GiB; low confidence.
- **sleep-prevention-active**: Darwin system-sleep prevention is active and blocking assertions of type PreventSystemSleep, PreventUserIdleSystemSleep, or PreventUserIdleDisplaySleep are held, with owning process names.

Inside WSL these generic rules run independently over the Windows host's prefixed probes, so their ids carry the `windows-host.` prefix.

### Windows rules

Windows-specific rules run for native Windows reports and for the Windows host inside WSL. Rules built from generic host ids use `memory`, `system`, and `cpu.load` natively, or the same ids with the `windows-host.` prefix inside WSL.

- **memory.commit-charge-high**: committed bytes are at least 85% of the commit limit. Confidence is high at or above 95%. The action is to close large private-memory consumers and keep the pagefile system-managed.
- **windows.vmmem-vm-memory**: a `vmmem*` process group holds more than zero resident bytes. Confidence is low because the rule is attribution, not a fault verdict; the memory belongs to WSL or Hyper-V virtual machines. Inside WSL the host rule id is `windows-host.vmmem-vm-memory`.
- **windows.pagefile-disabled**: no active paging file. The commit limit is essentially RAM-only, and kernel crash dumps cannot be written.
- **windows.pagefile-peak-near-size**: a manually sized pagefile has peak usage at or above 90% of its allocated size.
- **windows.crash-dumps-disabled**: CrashControl `CrashDumpEnabled` is 0.
- **system.fast-startup-stale-kernel**: Fast Startup is enabled and uptime is at least 3 days. Shutdown does not fully reset the kernel; Restart does.
- **cpu.load.processor-queue-long**: processor queue length is strictly greater than 2 threads per logical CPU in one sample. Confidence stays low.
- **windows.reboot-pending**: Component Based Servicing `RebootPending` or Windows Update `RebootRequired` exists. Pending file renames are reported separately as a weak signal and do not trigger this rule.
- **windows.updates-stale**: the newest `Get-HotFix` date is more than 60 days old. Confidence is low because `Get-HotFix` omits some update types.
- **windows.antivirus-off**: Defender real-time protection is false and Security Center reports no enabled third-party antivirus.
- **windows.defender-signatures-stale**: Defender antivirus is enabled and signature age is more than 7 days. Age 65535 means never updated.
- **windows.firewall-profile-off**: any Windows Firewall profile is disabled.
- **windows.uac-silent-elevation**: UAC is not explicitly disabled and `ConsentPromptBehaviorAdmin` is 0.
- **windows.uac-disabled**: `EnableLUA` is 0.
- **windows.bugchecks**: at least one BugCheck 1001 event in the 7-day window.
- **windows.unexpected-shutdowns**: at least one Kernel-Power 41 or EventLog 6008 event in the 7-day window. Without a matching BugCheck, these events do not identify the cause.
- **windows.hardware-errors**: at least one WHEA event in the 7-day window. Level 1 or 2 events make confidence high; warning-only corrected events stay low confidence.
- **windows.disk-errors**: at least one selected disk/Ntfs/storport event at level 1 through 3 in the 7-day window.
- **windows.commit-exhausted-recently**: at least one Resource-Exhaustion-Detector 2004 event in the 7-day window. This is strong commit-exhaustion evidence.
- **windows.app-crash-loop**: the most frequent faulting application has at least 3 Application Error 1000 events in the 7-day window.
- **windows.device-problems**: at least one nonzero Device Manager problem code after excluding benign codes 22 and 45.
- **windows.physical-disk-unhealthy**: any physical disk health value other than Healthy.
- **windows.windows-old-present**: `Windows.old` exists on the system drive.
- **windows.thermal-throttling**: any ACPI thermal zone is at least 90°C or has passive limit below 100%.
- **windows.sleep-prevention-active**: `powercfg /requests` reports a display, system, or execution power request.
- **windows.startup-heavy**: more than 15 enabled startup entries.
- **windows.services-failed**: an automatic service is stopped with an exit code other than 0 or 1077.
- **windows.profile-bak**: at least one ProfileList key ends in `.bak`.
- **windows.orphan-uninstall-entries**: at least one installed-program entry points at a missing file. The rule explicitly rejects registry cleaners as the fix.
- **windows.ifeo-debuggers**: at least one Image File Execution Options entry has a Debugger value.
- **windows.wsl-vhd-bloat.<distro>**: sparse VHDs are excluded. When Linux root usage for the current distribution is known, the rule triggers at least 10 GiB of slack between VHD size and that usage. Otherwise it triggers when the non-sparse VHD is at least 20 GiB. The consent action id is `windows.wsl-sparse.<distro>`. It requires a WSL release check, backup, shutdown, and explicit consent.

## Interpretation notes for current collectors

### Processes

The process collector ranks by lifetime-average CPU and resident memory. It caps each ranked list. It aggregates per-application groups by the first `.app` bundle in the executable path, or by executable basename. CPU percentages are lifetime averages per process, not current samples. A 15% value over 30 hours is a sustained drain. The same value over one minute is startup noise. RSS sums across one application's processes overcount shared memory. Treat group totals as relative rankings.

Windows rows come from `Win32_Process` and derive the same lifetime-average CPU semantic from total CPU time divided by elapsed lifetime. They expose executable basename/path, private bytes, working set, handles, threads, and session id, never command arguments or user names. Session 0 is the system/service session.

### System identity

The system probe reports `distributionId`, `distributionLike`, `initSystem`, `nixStorePresent`, and `systemManager`. `initSystem` is `launchd` on Darwin, the `/proc/1/comm` name on Linux, and `scm` on Windows. These facts decide which inspection paths are valid. systemd-only tooling such as `journalctl`, `systemctl`, and `loginctl` does not exist on sysvinit, runit, OpenRC, or busybox systems. Nix-managed systems keep packages and services in immutable `/nix/store` paths. Executable paths never imply ownership or system-ness there; the numeric uid does. Distribution families differ in package management and file layout. Use `distributionId` and `distributionLike` rather than parsing `PRETTY_NAME`.

On Windows the identity includes build, display version, last boot, Fast Startup, Secure Boot, and elevation. It also includes PowerShell version and edition, plus whether data arrived natively or through WSL interop. Inside WSL the Linux system probe can also include `wsl.version`, `wsl.distribution`, and `wsl.interop`.

### Memory

On Darwin the collector reads kern.memorystatus_level (`pressureFreePercent`), vm.swapusage, and vm_stat counters. vm_stat counter rows are cumulative since boot; "Pages occupied by compressor" times the page size is current memory held compressed. On Linux the collector reads /proc/meminfo; MemAvailable is the availability signal. Never substitute os.freemem for either.

On Windows the primary exhaustion signal is committed bytes versus commit limit. Perf `availableBytes` includes reusable standby memory and is only secondary evidence. `FreePhysicalMemory` is not availability. The Memory Compression process is expected on Windows 10/11 and is not inherently a fault. A large `vmmem` group is WSL or Hyper-V memory attribution, not a normal application leak; do not treat killing it as routine cleanup.

### Storage

`df` capacity rows are observations, not answers. On APFS every volume in one container reports the same shared free space, and purgeable data or snapshots can differ from `df` figures. The `disk-usage` command exists because `df` cannot say what consumes space; prefer it over hand-rolled du pipelines.

On Windows, logical-drive capacity comes from `Win32_LogicalDisk`; physical-disk health comes from `Get-PhysicalDisk`; large system files come from metadata lengths. `Windows.old` is routed to Settings > System > Storage when rollback is unwanted. Never delete it by hand.

### Power and thermal

The `battery` alias reports battery state when the implemented platform source exposes it. Do not infer battery health, thermal state, power efficiency, cycle wear, or wake causes from percentage/status fields alone. On Darwin, sleep-prevention assertions are collected in `snapshot` and `doctor` through `pmset -g assertions` and appear as the `sleep-prevention-active` hypothesis with owning process names.

On Windows the `power` alias reports active power plan, Fast Startup/hibernate flags, ACPI thermal zones, and `powercfg /requests` when available. ACPI thermal zones are not CPU package sensors. Treat thermal readings as corroboration and prefer passive-limit evidence. A missing power-requests result can mean an administrator-dependent source was unavailable. It leaves `requests` null with `requestsReason`. It is not empty proof. `powercfg /batteryreport` is a human-inspection tool that writes a report file. The CLI does not generate it.

### Reliability and security

Windows reliability evidence covers a fixed 7-day window. Counts are not crash totals for all time, and a capped count means the 500-event query bound was reached. Application rows group only faulting application names. Kernel-Power 41 is an unclean-shutdown marker, not a root cause. BugCheck 1001 is the blue-screen signal. Do not collapse them.

The `security` alias is posture evidence, not a security scanner. It reports Defender, Security Center antivirus products, firewall profiles, UAC flags, Secure Boot, and BitLocker state. Do not infer compromise from one disabled component or one weak signal. Confirm third-party security products before recommending changes.

### Startup, services, and registry

Startup evidence enumerates Run keys, startup folders, StartupApproved state, and non-Microsoft scheduled-task counts. Use Task Manager startup toggles as the reversible user action. Services evidence counts automatic services that are stopped and their exit codes; exit 1077 often means a trigger-start service never ran, so it is benign.

Registry evidence is read-only diagnosis. Orphan uninstall entries are cleanup noise, not a speed problem. ProfileList `.bak` keys, IFEO debuggers, long-path configuration, and hive sizes answer specific diagnostic questions. Never frame the `registry` alias as a cleaner.

## Diagnosis guidance for current reports

Use `snapshot` or `doctor` first, then a focused alias when the question is narrower. Keep each conclusion tied to observed probe data and its status. Do not claim a root cause from one high load, one process row, one full filesystem, one battery percentage, or one event count. State the source, timestamp, and limitations.

### Slowness

The CLI does not implement `watch` or sustained sampling. A report can describe only a point in time. It cannot establish a rate, delta, latency, IO wait, sustained thermal throttling, or persistent saturation. Route a request for those measurements as unsupported, or ask for another bounded snapshot rather than documenting an unavailable command. On Windows, treat processor queue length the same way: one sample can corroborate saturation but cannot establish it.

### Random restarts and crashes

On Windows use `doctor` when reliability, devices, power, storage, and memory evidence all matter; use `reliability` plus narrower aliases only for a focused follow-up. Separate three cases. BugCheck evidence is direct blue-screen evidence; use dumps next. Kernel-Power or EventLog evidence without BugCheck makes power loss, a hang, a reset, or thermal/PSU protection possible explanations. Application crash counts identify one crashing program rather than system instability. None of these cases is a root-cause verdict.

### Memory pressure

On Windows answer memory-pressure questions from commit charge, commit limit, pagefile shape, Resource-Exhaustion-Detector events, and private-memory process groups. Do not recommend disabling the pagefile, memory optimizers, or registry cleaners. Closing large applications is the reversible first action.

### Network

The `network` alias reports interface metadata without network traffic. It does not implement addresses, routes, sockets, DNS, latency, throughput, or reachability checks. Redact any private address data exposed by a source, and route requests for those future commands as unsupported. A lack of interface evidence does not prove that the network is down.

## Resource and human-inspection routing (not CLI commands)

The current CLI has no `resources` or `where-to-look` command. When users request either future command, route it as unsupported. This reference records safe guidance for a future implementation.

For current reports, map symptoms to the nearest supported command:

- `snapshot` or `doctor`: bounded overview.
- `processes`: CPU and memory offenders.
- `memory` and `pagefile`: pressure detail.
- `storage` and `disk-usage`: capacity and consumption.
- `network`: interface metadata.
- `battery` and `power`: power state.
- `startup`: sign-in load.
- `services`: automatic-service state.
- `updates`: servicing state.
- `security`: posture evidence.
- `reliability`: crash evidence.
- `devices`: Device Manager problems.
- `registry`: read-only registry evidence.
- `wsl`: Windows-side WSL distribution disks.

Human inspection may use macOS Activity Monitor, Console, Disk Utility, or System Settings Battery/Energy. On Linux it may use `top` or `htop`, `free`, `vmstat`, `iostat`, `df`, `/proc`, and `/sys` as applicable. Log and service inspection depends on the reported init system. Use `journalctl` and `systemctl` only when pid 1 is systemd. On sysvinit, runit, OpenRC, or busybox systems, inspect `/var/log` files and the init's own service tooling instead. On declaratively managed systems, rebuild configuration declaratively instead of editing it in place. `/run/current-system` points at the active system closure. State which tools are optional and which output may contain sensitive data. Do not recommend BSD-specific paths as current support.

For Windows, recommend these as inspection tools, not as commands executed by sysdiag:

- Task Manager: processes and Startup apps.
- Resource Monitor: live CPU, memory, and disk ownership.
- Reliability Monitor with `perfmon /rel`: crash timeline.
- Event Viewer: event details that the CLI intentionally does not copy.
- Device Manager: problem codes.
- Settings > System > Storage: user-controlled cleanup.
- Windows Security: protection state.
- `powercfg /batteryreport`: detailed battery history.

Do not recommend registry editors, registry cleaners, or manual servicing-folder deletion.

For WSL, inspect both sides deliberately. Linux tools describe the VM. Windows tools describe the host. Use `wsl.exe --list --verbose` for distribution state, `.wslconfig` for global resource limits, and Windows storage tooling for the host drive. Treat sparse VHD conversion as experimental and version-dependent. Check the exact WSL release and back up first. Never delete, move, truncate, or directly edit `ext4.vhdx` or the Lxss AppData directory.

## Implementation and evolution guidance

Collectors must be idempotent, bounded, cancellable, and independently reportable. Correlation should be pure and preserve evidence IDs. Keep platform adapters separate from shared schemas; add a capability entry before wiring a probe. A change is complete only when it documents source, units, permissions, active/noisy classification, timeout, freshness, fallback, redaction, and supported Darwin/Linux/Windows fixture coverage. Prefer a small new focused command over expanding `doctor` into an expensive omnibus scan.

For a production incident, capture the report schema version, host platform/version, command and flags, capability results, timestamps, and tool versions. Avoid uploading raw reports by default; if sharing is requested, provide a redaction preview and require explicit destination consent.
