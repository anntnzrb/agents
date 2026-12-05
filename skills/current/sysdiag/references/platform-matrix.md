# Platform matrix and probe guide

Read this reference before adding or changing a collector, parser, capability claim, or fallback. The matrix describes current intent: Darwin/macOS primary, generic Linux secondary, portable Unix baseline. It is not a promise that every listed command exists on every release.

## Capability states

Represent each capability as `supported`, `partial`, `unavailable`, `denied`, or `not-applicable`, with `platform`, `osVersion`, `tool`, `privilege`, `checkedAt`, and a human reason. Detection must precede collection. A missing executable, unreadable path, unsupported kernel key, permission error, malformed output, and timeout are different reasons. A capability result may contain useful partial fields while marking missing fields explicitly.

Use stable APIs first. Probe executable availability without invoking it, verify regular-file/read permissions before reading pseudo-filesystems, and use short machine-readable invocations. Keep locale and timezone independent: set a controlled locale only for child processes that need it, and parse units explicitly.

## Portable baseline (Bun/Node and POSIX)

Use Bun/Node `os` APIs for hostname (redacted by default), platform/architecture, CPU count, uptime, load average where exposed, memory totals/free, network interfaces, and home/temp paths only when needed. Treat `os.freemem()` as an instantaneous estimate, not memory pressure. Use a monotonic clock for durations and wall-clock timestamps for reports.

Use POSIX `uname` only as corroboration. Portable commands may include `ps`, `df`, `du` (bounded and opt-in for recursive scans), `mount`, `netstat` or `ss`, `uptime`, and `free`; every invocation is capability-detected and parsed by an adapter. Never assume GNU flags on macOS or BSD variants. If no structured source exists, return a limited observation with the exact source and parser version.

Portable fallbacks MUST not imply unsupported OS support. The baseline can report process counts, filesystem capacity, interface names/status, and basic CPU/memory facts, but not kernel-specific pressure, thermal, battery, or energy metrics.

## Darwin/macOS (primary)

### Safe baseline probes

- `sysctl -n hw.logicalcpu hw.physicalcpu hw.memsize kern.osproductversion kern.boottime` for CPU, memory, OS, and boot facts; query keys individually or validate all output fields.
- Init is always launchd on Darwin; the system probe reports `initSystem: "launchd"` and detects nix-darwin management via `/run/current-system` plus `/nix/store` presence.
- `sysctl -n vm.swapusage` for swap totals/used/free; treat missing or protected keys as partial. Implemented: parsed with unit conversion into bytes.
- `sysctl -n kern.memorystatus_level` for the memory-pressure free percentage. Implemented as `pressureFreePercent`; this is the same metric `memory_pressure` prints as system-wide free percentage, in machine-readable form. Prefer it over spawning `memory_pressure`; treat a missing key as partial.
- `vm_stat` for page counters; parse the page size from its header and convert pages to bytes. Do not compare raw page counts to Linux bytes. Implemented keys: `Pages occupied by compressor` (current compressed memory, times page size), `Compressions`, `Pageouts`, `Swapouts` (all cumulative since boot). Never present cumulative counters as current occupancy.
- `memory_pressure -Q` when available for pressure/available-memory summaries; classify command absence or permission failure as unavailable. Not needed when kern.memorystatus_level is readable.
- `ps -axo pid,uid,ppid,pcpu,pmem,rss,state,etime,comm` for a ranked process snapshot. Implemented: parse all rows, select top-N by lifetime-average CPU and top-N by resident memory, aggregate per-application groups keyed by the first `.app` bundle. The uid column is numeric only; never collect user names. CPU percentages are lifetime averages, not samples; document that semantic wherever the data appears. Never expose full arguments by default.
- `pmset -g assertions` for sleep-prevention state. Implemented: system-wide prevention flags plus owning-process assertion lines (pid, process name, assertion type, assertion name). Read-only, unprivileged, low cost.
- `du -xkd 1 <root>` for depth-1 disk-usage scans. Implemented only in the explicit opt-in `disk-usage` command: fixed hot-spot roots (home, Library, Library/Caches, .cache on Darwin), parallel scans, per-root 60-second timeout, partial output kept on timeout with the scan marked incomplete. Never in `snapshot` or `doctor`.
- `df -Pk` for filesystem blocks and `mount` for mount topology; distinguish logical capacity from snapshots, quotas, and sparse files. Implemented: correlation classifies mounts under /Volumes by device base against the root device to flag installer-image-like remnants.
- `diskutil list -plist` or `diskutil info -plist <safe device>` only for explicitly selected local devices; parse plist, do not scrape human prose.
- `ifconfig` for interface state and addresses, `netstat -rn` for routes, and `scutil --dns` for resolver configuration. Redact addresses unless the user requests them.
- `pmset -g batt` for battery state and `pmset -g custom` only for read-only power profiles; parse the current battery line defensively.
- `system_profiler SPPowerDataType -xml` for battery health when available; this may be slow, so cache and make it opt-in for a detailed report.
- `ioreg -rn AppleSmartBattery -a` only as a fallback for battery fields; treat values as hardware/OS dependent and retain provenance.
- `powermetrics` is privileged, potentially noisy, and active in resource use. Never run it by default; require consent, bounded duration, and explain privilege/impact.

### Darwin interpretation rules

`sysctl` and `vm_stat` are authoritative for their respective counters but can differ across OS releases. Normalize CPU load with uptime/load sources and explain that load is not CPU percentage. Battery “health” requires cycle count, design/full charge capacity, charging state, and source timestamp; do not infer health from percentage alone. Filesystem free space can differ between `df`, quotas, APFS snapshots, and purgeable data; report the source rather than collapsing them.

`networkQuality` or ping/DNS probes generate traffic and are opt-in. `scutil --dns` describes configuration, not reachability. Interface addresses include private and link-local data; redact by default. macOS privacy controls can make process, disk, or power data unavailable; preserve the denial reason.

## Generic Linux (secondary)

### Safe baseline probes

- `/etc/os-release` for distribution identity; parse key/value with shell escaping rules and do not execute it. Implemented: `distributionId` (ID), `distributionLike` (ID_LIKE, omitted when empty; NixOS declares it empty), PRETTY_NAME/VERSION_ID. The ID is the machine token agents must key on ("nixos", "arch", "debian", "ubuntu", "fedora"); families differ in package management, service layout, and log locations.
- `/proc/1/comm` for the init system name. Implemented as `initSystem`: "systemd", "init" (sysvinit), "runit", "openrc-init", "busybox", or a container supervisor. It decides whether journalctl/systemctl or /var/log files are the correct inspection path. In containers pid 1 may be arbitrary; report it as-is.
- `/etc/NIXOS` and `/run/current-system` existence for NixOS detection, `/run/current-system` on Darwin for nix-darwin, `/nix/store` existence for Nix package presence. Implemented as `systemManager` and `nixStorePresent`. On Nix-managed systems packages and services live in immutable store paths, so path-based ownership heuristics are invalid; numeric uid decides.
- `/proc/sys/kernel/hostname`, `/proc/uptime`, `/proc/loadavg`, `/proc/stat`, `/proc/meminfo`, `/proc/swaps`, and `/proc/pressure/{cpu,memory,io}` when readable. Parse labels and units, and account for jiffies and kernel configuration. Implemented: /etc/os-release, /proc/loadavg, /proc/meminfo (MemAvailable as the availability signal, swap used derived as total minus free). PSI files are not yet collected.
- `/sys/devices/system/cpu/online` and `/sys/devices/system/cpu/cpu*/cpufreq/scaling_cur_freq` when present for online CPUs and frequency; missing frequency is normal on some governors/architectures.
- `/proc/<pid>/stat` and `/proc/<pid>/status` for selected process facts only after bounded PID enumeration; avoid command-line/environment files by default.
- `ps -eo pid,uid,ppid,pcpu,pmem,rss,state,etimes,comm` for a ranked process snapshot; detect BusyBox/procps dialects before flags. Implemented with the same ranking, aggregation, and numeric-uid rules as Darwin.
- `df -P` and `/proc/mounts` or `/etc/mtab` for filesystem capacity and mounts; exclude pseudo-filesystems from storage conclusions unless asked.
- `/sys/class/thermal/thermal_zone*/{type,temp}` and `/sys/class/power_supply/*/{type,status,capacity,energy_now,energy_full,charge_now,charge_full,cycle_count}` for thermal/battery facts; validate millidegree and microwatt-hour/microamp-hour units.
- `/sys/class/net/*/{operstate,speed,mtu,address}` and `/proc/net/route` for interface and route facts; use `ip -j address`, `ip -j route`, and `ss -H -j` where available, with strict size bounds.
- `/proc/net/dev` for interface byte/packet counters and `/proc/net/snmp` for protocol counters; counters are cumulative and need deltas over a watch interval.
- `systemd-analyze` and `journalctl` are optional, distribution-specific, and may expose sensitive data. Use only on an explicit service/boot investigation with bounded output and redaction.

### Linux interpretation rules

`/proc/meminfo` fields are kernel-dependent; use `MemAvailable` when present and label older fallbacks. PSI files report stall time, not utilization. CPU frequencies may be policy limits rather than actual instantaneous frequency. `/sys` values are frequently absent in containers, VMs, or restricted mounts. cgroup limits can make host totals misleading; detect and report cgroup v2 (`/sys/fs/cgroup/cgroup.controllers`, `memory.max`, `cpu.max`) and cgroup v1 only when readable.

Linux interface addresses and socket tables are sensitive. JSON output from `ip`/`ss` is preferred but still schema-versioned and must be bounded. `ping`, DNS lookups, `iperf`, and route tracing generate traffic and are opt-in. Reading logs is not a safe default diagnosis source because it may contain secrets; require a narrow query and redact.

## Capability detection and fallback order

1. Identify platform and container/VM hints without declaring a new supported platform.
2. Prefer runtime APIs and stable structured files.
3. Prefer machine-readable OS-tool modes (`-j`, `-plist`, XML) over prose.
4. Use a narrowly parsed text command only with a versioned adapter and fixture.
5. Try a documented fallback source for the same fact, then stop; do not hunt indefinitely.
6. Return the strongest available fact plus `partial`/`unavailable` metadata and source details.

Do not substitute a semantically different metric merely to fill a field: load average is not utilization, free memory is not reclaimable memory, interface link speed is not throughput, battery percentage is not health, and filesystem free blocks are not application-available space.

## Maintenance checklist

For each probe, record OS version(s), tool version/output shape, permissions, locale assumptions, units, privacy risk, expected cost, timeout, and fallback. Keep representative fixtures for supported Darwin and Linux variants, including missing files, permission denial, localized prose, malformed values, containers, no battery, and no network interfaces. Re-check probes against new macOS/Linux releases before changing support claims. When a probe changes, update its capability ID, parser fixture, matrix entry, and operations evidence routing together.
