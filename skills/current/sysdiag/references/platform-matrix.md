# Platform matrix and probe guide

## Section index

- [Capability states](#capability-states)
- [Portable baseline](#portable-baseline-bunnode-and-posix)
- [Darwin/macOS](#darwinmacos-primary)
- [Generic Linux](#generic-linux-secondary)
- [Windows](#windows-secondary)
- [WSL host access](#wsl-host-access)
- [Capability detection and fallback order](#capability-detection-and-fallback-order)
- [Maintenance checklist](#maintenance-checklist)

Read this reference before adding or changing a collector, parser, capability claim, or fallback. The matrix describes current intent: Darwin/macOS primary, generic Linux and Windows 10/11 secondary, portable Unix baseline. It is not a promise that every listed command exists on every release.

## Capability states

The implemented capability registry uses `supported`, `partial`, and `unavailable`. Probe results use `ok`, `skipped`, `limited`, and `error` with a reason. Detection must precede collection. A missing executable, unreadable path, unsupported kernel key, permission error, malformed output, and timeout are different reasons. A limited result may contain useful partial fields while marking missing fields explicitly.

Use stable APIs first. Probe executable availability without invoking it, verify regular-file/read permissions before reading pseudo-filesystems, and use short machine-readable invocations. Keep locale and timezone independent: set a controlled locale only for child processes that need it, and parse units explicitly.

On Windows, an administrator-only or otherwise unavailable sub-source does not invalidate the whole section. When the batch records that sub-source as missing, the probe returns useful sibling data as `limited` and names the missing sub-source. Never treat that state as a healthy value and never escalate privileges to complete it.

## Portable baseline (Bun/Node and POSIX)

Use Bun/Node `os` APIs for hostname (redacted by default), platform/architecture, CPU count, uptime, load average where exposed, memory totals/free, network interfaces, and home/temp paths only when needed. Treat `os.freemem()` as an instantaneous estimate, not memory pressure. Use a monotonic clock for durations and wall-clock timestamps for reports.

Use POSIX `uname` only as corroboration. Portable commands may include `ps`, `df`, `du` (bounded and opt-in for recursive scans), `mount`, `netstat` or `ss`, `uptime`, and `free`; every invocation is capability-detected and parsed by an adapter. Never assume GNU flags on macOS or BSD variants. If no structured source exists, return a limited observation with the exact source and parser version.

Portable fallbacks MUST not imply unsupported OS support. The baseline can report process counts, filesystem capacity, interface names/status, and basic CPU/memory facts, but not kernel-specific pressure, thermal, battery, or energy metrics. BSD remains unsupported. Windows collectors do not use `node:os` for host facts because the same code also runs inside WSL, where those APIs describe the Linux VM rather than the Windows host.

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
- `du -xkd 1 <root>` for depth-1 disk-usage scans. Implemented only in the explicit opt-in `disk-usage` command: fixed disk-consumption roots, parallel scans, per-root 60-second timeout, partial output kept on timeout with the scan marked incomplete. Never in `snapshot` or `doctor`.
- `df -Pk` for filesystem blocks and `mount` for mount topology; distinguish logical capacity from snapshots, quotas, and sparse files. Implemented: correlation classifies mounts under /Volumes by device base against the root device to flag installer-image-like remnants.
- `diskutil list -plist` or `diskutil info -plist <safe device>` only for explicitly selected local devices; parse plist, do not scrape human prose.
- `ifconfig` for interface state and addresses, `netstat -rn` for routes, and `scutil --dns` for resolver configuration. Redact addresses unless the user requests them.
- `pmset -g batt` for battery state and `pmset -g custom` only for read-only power profiles; parse the current battery line defensively.
- `system_profiler SPPowerDataType -xml` for battery health when available; this may be slow, so cache and make it opt-in for a detailed report.
- `ioreg -rn AppleSmartBattery -a` only as a fallback for battery fields; treat values as hardware/OS dependent and retain provenance.
- `powermetrics` is privileged, potentially noisy, and active in resource use. Never run it by default; require consent, bounded duration, and explain privilege/impact.

### Darwin interpretation rules

`sysctl` and `vm_stat` are authoritative for their respective counters but can differ across OS releases. Normalize CPU load with uptime/load sources and explain that load is not CPU percentage. Battery health requires cycle count, design/full charge capacity, charging state, and source timestamp; do not infer health from percentage alone. Filesystem free space can differ between `df`, quotas, APFS snapshots, and purgeable data; report the source rather than collapsing them.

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

## Windows (secondary)

### Batch architecture

Every Windows evidence section in the collector comes from a batched, read-only PowerShell plan. Collectors request named sections. Requests made in the same tick coalesce. The planner divides the sections into as many as four parallel lanes. Each lane runs one PowerShell process with a 120-second timeout and an 8 MiB bound per output stream. One failed lane marks only its own sections failed.

The real script is fed to PowerShell on stdin. A fixed `-EncodedCommand` bootstrap reads stdin as one script block, silences progress records, and forces UTF-8 input and output. This avoids command-line length limits, quoting, and script files. Execution policy governs script files, not this encoded bootstrap.

Write the script in Windows PowerShell 5.1 syntax. It also runs unchanged on PowerShell 7. Prefer the inbox `powershell.exe` because Windows 10/11 installs it by default and loads the inbox CDXML modules natively. Use `pwsh.exe` 7 as the fallback for stripped images. Do not use PowerShell 7-only syntax, `??`, ternary expressions, or `-AsArray`. Serialize dates as ISO-8601 UTC strings. Cast enums explicitly. Keep arrays inside hashtable values. Rewrite user-profile path prefixes in reported paths to `%USERPROFILE%`.

### Section sources and privilege boundaries

| Section | Sources | Privilege and failure boundary |
| --- | --- | --- |
| `os` | `Win32_OperatingSystem`, `Win32_ComputerSystem`, CurrentVersion registry, power and SecureBoot registry values | No elevation required; absent registry values are unknowns, not false. The section reports whether the shell is elevated |
| `cpu` | `Win32_Processor`, `Win32_PerfFormattedData_PerfOS_System` | No elevation required; missing perf data makes the section limited |
| `memory` | `Win32_OperatingSystem`, `Win32_PerfFormattedData_PerfOS_Memory` | No elevation required; perf counters can be absent or disabled |
| `pagefile` | `Win32_ComputerSystem`, `Win32_PageFileUsage`, `Win32_PageFileSetting`, Memory Management and CrashControl registry values | Read-only WMI and HKLM reads. `Win32_PageFileSetting` failure is recorded as missing; absent registry values are unknown, not false |
| `processes` | `Win32_Process` selected properties only | No command lines, environment, user names, or owners; session id is retained |
| `disks` | `Win32_LogicalDisk` for fixed/removable drives, `Get-PhysicalDisk` for media and health | Physical-disk storage cmdlets can be restricted; logical drive data still returns |
| `storage` | Metadata lengths for `pagefile.sys`, `hiberfil.sys`, `swapfile.sys`, `MEMORY.DMP`; Minidump listing; Windows.old existence | Metadata enumeration does not open in-use files; Minidump listing can be denied |
| `network` | `Get-NetAdapter` | Interface metadata only; no addresses or traffic |
| `battery` | `Win32_Battery`, `root\wmi` BatteryStaticData, BatteryFullChargedCapacity, BatteryCycleCount | Desktop systems return an explicit skipped result; firmware-dependent values can be absent or zero |
| `power` | active `Win32_PowerPlan`, Thermal Zone Information perf counters, power registry values, `powercfg /requests` | Microsoft troubleshooting guidance runs `powercfg /requests` from an elevated shell; treat it as administrator-dependent. Failure leaves `requests` null with `requestsReason` while plan and thermal data remain useful |
| `startup` | Run and RunOnce keys, StartupApproved, startup folders, `Get-ScheduledTask` | Reads only; executable arguments are dropped and scheduled-task names are capped |
| `services` | `Win32_Service` selected properties | Reads only; no service control operations |
| `updates` | Component Based Servicing and Windows Update reboot keys, PendingFileRenameOperations, `Get-HotFix`, `wuauserv` start type, pause registry value | Registry reads only; pending-reboot evidence is a set of weak and strong signals, not a complete API |
| `security` | `Get-MpComputerStatus`, SecurityCenter2 AntiVirusProduct, `Get-NetFirewallProfile`, UAC and SecureBoot registry values, Shell `System.Volume.BitLockerProtection` | `Get-MpComputerStatus` can be restricted by policy or privilege. BitLocker WMI is administrator-restricted, so the implementation uses the Shell property instead |
| `reliability` | `Get-WinEvent` over the System and Application logs for selected ids, 7-day window, maximum 500 events per query | Event counts plus faulting or hanging application names only; no message text or payloads beyond that application-name field |
| `devices` | `Win32_PnPEntity` rows with nonzero ConfigManagerErrorCode | Device Manager problem codes only; no driver mutation |
| `registry` | ProfileList, Uninstall, Image File Execution Options, LongPathsEnabled, hive file metadata lengths | Reads only. Registry writes and registry cleaners are never part of diagnosis or remediation |
| `wsl` | `HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss`, virtual-disk file metadata, first 16,384 characters of `.wslconfig` | Current-user data only; user-profile path prefixes are redacted and config keys are allowlisted |

### Windows interpretation rules

Memory pressure is commit pressure. `committedBytes` divided by `commitLimitBytes` is the exhaustion signal; when the charge reaches the limit, allocations fail even if some physical memory appears free. The commit limit is approximately RAM plus paging files, so a disabled or small pagefile lowers it. The perf counter `availableBytes` is the closest analogue to Linux MemAvailable because it includes free, zeroed, and standby memory. `FreePhysicalMemory` excludes reusable standby memory and never substitutes for availability. Hard-fault counters include image and memory-mapped file reads, so they are supporting evidence only.

Treat `Win32_PageFileUsage.PeakUsage` as a high-water mark since boot or pagefile initialization. Microsoft does not document it strongly enough to use as an authoritative sizing signal. High pagefile usage alone does not prove a performance problem. Correlate peak usage, commit pressure, modified page list bytes, and Resource-Exhaustion-Detector 2004 events.

Windows has no Unix-style load average. `os.loadavg()` is zero on Windows by design and is never evidence. `processorQueueLength` is one instantaneous count of ready threads across the machine. The implementation warns only above 2 queued threads per logical CPU and keeps confidence low because one sample is noise-prone.

With Fast Startup enabled, Shut down hibernates the kernel session instead of fully ending it. Uptime can therefore grow across repeated shutdown and power-on cycles. Restart performs a full boot and is the correct reset path for driver, device, and kernel-state suspicion.

Pending reboot is composite evidence. Component Based Servicing `RebootPending` and Windows Update `RebootRequired` are the strong implemented signals. `PendingFileRenameOperations` is weak because installers can leave orphan entries; report its count but do not treat it alone as a required reboot. `Get-HotFix` omits some update types, so a stale latest-hotfix date is a low-confidence prompt to check Settings, not proof that updates are stuck.

Reliability evidence is event-level evidence, not root-cause proof. Kernel-Power 41 means the previous shutdown was unclean and can reflect power loss, a hang, a reset, or a crash. BugCheck 1001 is direct blue-screen evidence and carries stop-code or dump clues when present. EventLog 6008 corroborates an unexpected shutdown. Resource-Exhaustion-Detector 2004 is strong evidence that commit exhaustion occurred. The collector filters disk events to levels 1 through 3 because Ntfs 98 is also logged at Information level for a healthy volume. WHEA levels 1 and 2 are uncorrected errors; level 3 warnings are usually corrected errors, including common corrected PCIe event 17 noise.

Device Manager codes are not equally severe. Code 22 means the device is disabled and code 45 means remembered hardware is not currently connected; correlation treats both as benign. Codes 10, 28, and 43 are active driver or device faults that deserve triage.

Defender evidence needs product context. A third-party antivirus can intentionally disable Defender real-time protection. SecurityCenter2 `productState` is not an officially documented bitfield, so treat its decoded enabled/up-to-date flags as heuristic. A Defender signature age of 65535 is the never-updated sentinel, not an ordinary large age. Firewall profile state can reflect a third-party firewall rather than an exposed host.

Thermal Zone Information temperatures are Kelvin and are converted to Celsius. These are ACPI thermal zones, not guaranteed CPU package sensors; absent or implausible values do not prove thermals are healthy. `Percent Passive Limit` below 100 is stronger throttling evidence than one temperature reading.

Battery design and full-charge capacities come from `root\wmi` battery classes. Their ratio is a firmware-reported estimate, not laboratory truth, and units can be relative on some hardware. Zero `Win32_Battery` capacity properties are unsupported values, not real zero capacity.

Startup entries are evidence, not a mandate to edit the registry. The enabled state comes from StartupApproved. Task Manager startup toggles are the safe user-facing control because they flip that state reversibly.

Registry findings are diagnosis only. Orphan uninstall entries are leftovers and are not a performance drag by themselves. Image File Execution Options debugger entries can be legitimate tools. ProfileList `.bak` keys explain temporary-profile symptoms but require the documented repair path, not blind deletion. Never run or recommend registry cleaners and never edit the registry as cleanup. Microsoft's retired KB2563254 states that Microsoft does not support registry cleaners: https://support.microsoft.com/en-us/help/2563254/microsoft-support-policy-for-the-use-of-registry-cleaning-utilities

## WSL host access

Inside Linux, the system probe detects WSL from positive evidence in `/proc/sys/kernel/osrelease`: WSL2 kernels commonly contain `microsoft-standard` or `WSL2`, while older WSL1 kernels contain `Microsoft`. `WSL_DISTRO_NAME` names the distribution when the environment preserves it. Interop is detected through `/proc/sys/fs/binfmt_misc/WSLInterop` or `WSLInterop-late`. These are positive signals, not negative proof. Environment variables can disappear across sudo, systemd, or schedulers. Interop can be disabled. Custom kernels can mimic release strings.

Host collection starts only when interop exists and a drvfs mount exposes `Windows/System32/WindowsPowerShell/v1.0/powershell.exe`. Generic host probes are renamed with the `windows-host.` prefix, while Windows-only probes keep their `windows.*` ids. Never compare a Linux VM probe with a host probe without checking the prefix.

WSL2 distribution filesystems live in dynamically expanding `ext4.vhdx` files. Non-sparse files grow automatically but do not shrink when Linux files are deleted. The Windows `wsl` probe reads each distribution from the Lxss registry. It records the VHD path with user-profile prefixes redacted, file size, and sparse attribute. It parses only these allowlisted `.wslconfig` keys: `memory`, `processors`, `swap`, `automemoryreclaim`, `sparsevhd`, `networkingmode`, `guiapplications`, `nestedvirtualization`, `dnstunneling`, `firewall`, and `autoproxy`. Parsed output keys are `<section>.<lowercase-key>`, such as `wsl2.memory` and `experimental.sparsevhd`.

Treat sparse VHD conversion as experimental and version-dependent. Older WSL releases required an unsafe flag because corruption was possible, and Microsoft still places `sparseVhd` under `[experimental]`: https://learn.microsoft.com/en-us/windows/wsl/wsl-config. Check the exact WSL release and back up important data before recommending or attempting conversion. Never delete, move, truncate, or manually edit a distribution VHD from Windows or Linux. Manual compaction requires the VM shut down and the disk detached or mounted read-only; do not present it as routine cleanup. Use Microsoft's WSL disk guidance when deciding: https://learn.microsoft.com/en-us/windows/wsl/disk-space

## Capability detection and fallback order

1. Identify platform, container/VM hints, and WSL interop before choosing collectors.
2. Prefer runtime APIs and stable structured files.
3. Prefer machine-readable OS-tool modes (`-j`, `-plist`, XML, CIM objects) over prose.
4. Use a narrowly parsed text command only with a versioned adapter and fixture.
5. Try a documented fallback source for the same fact, then stop; do not hunt indefinitely.
6. Return the strongest available fact plus `partial`/`unavailable` metadata and source details.

Do not substitute a semantically different metric merely to fill a field:

- Load average is not utilization.
- Free memory is not reclaimable memory.
- Interface link speed is not throughput.
- Battery percentage is not health.
- Filesystem free blocks are not application-available space.
- Windows free physical memory is not commit headroom.

## Maintenance checklist

For each probe, record OS versions, tool version/output shape, permissions, locale assumptions, units, privacy risk, expected cost, timeout, and fallback. Keep representative fixtures for supported Darwin, Linux, and Windows variants, including missing files, permission denial, localized prose, malformed values, containers, WSL, no battery, and no network interfaces. Re-check probes against new macOS, Linux, Windows, PowerShell, and WSL releases before changing support claims. When a probe changes, update its capability ID, parser fixture, matrix entry, and operations evidence routing together.
