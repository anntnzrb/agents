import type { Action, Hypothesis, Observation, ProbeResult } from "./domain.ts";
import type { CpuLoadInfo, MemoryInfo, ProcessSnapshot, SystemInfo } from "./probes.ts";
import type {
  PagefileInfo,
  WindowsPowerInfo,
  WindowsRegistryInfo,
  WindowsReliabilityInfo,
  WindowsSecurityInfo,
  WindowsServicesInfo,
  WindowsStartupInfo,
  WindowsStorageInfo,
  WindowsUpdatesInfo,
  WindowsWslInfo,
  ProblemDevice,
} from "./windows-probes.ts";

/** Pure Windows correlation rules. Inputs are probe payloads; outputs are
 * evidence-cited hypotheses and safe next actions. Nothing here mutates the
 * host, and no rule recommends registry "cleaning": Microsoft does not
 * support registry cleaners, so registry evidence routes to Settings, the
 * owning installer, or a reinstall. */

export interface Emitter {
  add(
    id: string,
    kind: string,
    value: unknown,
    unit: string | null,
    confidence: Observation["confidence"],
    probeId: string,
  ): string;
  readonly hypotheses: Hypothesis[];
  readonly actions: Action[];
  readonly summaryFacts: string[];
}

const COMMIT_WARN_RATIO = 0.85;
const COMMIT_CRITICAL_RATIO = 0.95;
const PAGEFILE_PEAK_RATIO = 0.9;
const FAST_STARTUP_UPTIME_SECONDS = 3 * 86400;
const HOTFIX_STALE_DAYS = 60;
const SIGNATURE_STALE_DAYS = 7;
const STARTUP_HEAVY_COUNT = 15;
const QUEUE_PER_CPU_WARN = 2;
const THERMAL_HOT_CELSIUS = 90;
const WSL_VHD_BLOAT_BYTES = 20 * 1024 ** 3;
const WSL_VHD_SLACK_BYTES = 10 * 1024 ** 3;
/** Device Manager codes that are not faults: 22 disabled by the user,
 * 45 hardware not currently connected (a remembered, absent device). */
const BENIGN_DEVICE_CODES = new Set([22, 45]);
/** Service exit codes that are not failures: 0 success, 1077 never started
 * since boot (trigger-start and on-demand services). */
const BENIGN_SERVICE_EXIT = new Set([0, 1077]);

function data<T>(probes: readonly ProbeResult[], probeId: string): T | undefined {
  const probe = probes.find((candidate) => candidate.probeId === probeId);
  if (probe === undefined || probe.status === "error" || probe.status === "skipped")
    return undefined;
  return probe.data as T | undefined;
}

function gib(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function daysSince(iso: string | undefined, now: string): number | undefined {
  if (iso === undefined) return undefined;
  const then = Date.parse(iso);
  const at = Date.parse(now);
  if (!Number.isFinite(then) || !Number.isFinite(at)) return undefined;
  return Math.floor((at - then) / 86_400_000);
}

/** Generic memory/cpu/system rules already ran on these probes; this adds the
 * Windows-specific ones. `systemProbeId` and `memoryProbeId` differ when the
 * host is seen from WSL (`windows-host.` prefix). */
export function correlateWindows(
  probes: readonly ProbeResult[],
  emit: Emitter,
  observedAt: string,
  ids: { system: string; memory: string; cpu: string },
): void {
  const system = data<SystemInfo>(probes, ids.system);
  const memory = data<MemoryInfo>(probes, ids.memory);
  const cpu = data<CpuLoadInfo>(probes, ids.cpu);
  const win = system?.windows;

  if (win !== undefined) {
    const build = system?.osVersion === undefined ? "" : ` build ${system.osVersion}`;
    emit.summaryFacts.push(
      `windows: ${win.caption ?? "Windows"}${win.displayVersion === undefined ? "" : ` ${win.displayVersion}`}${build}${win.elevated === true ? ", elevated" : ""}`,
    );
  }

  // --- commit charge ---------------------------------------------------------
  if (
    memory?.committedBytes !== undefined &&
    memory.commitLimitBytes !== undefined &&
    memory.commitLimitBytes > 0
  ) {
    const ratio = memory.committedBytes / memory.commitLimitBytes;
    const obs = emit.add(
      `${ids.memory}.commit`,
      "memory.commit",
      { committedBytes: memory.committedBytes, commitLimitBytes: memory.commitLimitBytes },
      "bytes",
      "high",
      ids.memory,
    );
    emit.summaryFacts.push(`commit charge ${Math.round(ratio * 100)}% of limit`);
    if (ratio >= COMMIT_WARN_RATIO) {
      emit.hypotheses.push({
        id: `${ids.memory}.commit-charge-high`,
        statement: `Commit charge is ${gib(memory.committedBytes)} of a ${gib(memory.commitLimitBytes)} limit (${Math.round(ratio * 100)}%). When it reaches the limit, allocations fail: "low on memory" warnings, app crashes, and Resource-Exhaustion-Detector 2004 events. The limit is approximately RAM plus paging files, so a small or disabled pagefile lowers it.`,
        confidence: ratio >= COMMIT_CRITICAL_RATIO ? "high" : "medium",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
      emit.actions.push({
        id: `${ids.memory}.relieve-commit`,
        description:
          "Close the largest private-memory processes. Keep the pagefile system-managed in Settings > System > About > Advanced system settings > Performance > Settings > Advanced > Virtual memory so the commit limit can grow.",
        rank: 1,
        impact: "medium",
        requiresConsent: false,
      });
    }
  }

  // --- vmmem virtual-machine memory ---------------------------------------------
  // Inside WSL the host process probe is windows-host.processes; natively it is
  // just processes. vmmem/vmmemWSL are VM worker processes, so their memory is
  // owned by the virtual machine rather than by an app the user can quit.
  const hostPrefix =
    ids.system === "system" ? "" : ids.system.slice(0, ids.system.length - "system".length);
  const processesId = `${hostPrefix}processes`;
  const processes = data<ProcessSnapshot>(probes, processesId);
  const vmmem = processes?.groups.find(
    (group) => /^vmmem/i.test(group.key) && group.totalResidentBytes > 0,
  );
  if (vmmem !== undefined) {
    const obs = emit.add(
      `${processesId}.vmmem.memory`,
      "process.group",
      {
        key: vmmem.key,
        processCount: vmmem.processCount,
        totalResidentBytes: vmmem.totalResidentBytes,
        totalCpuPercent: vmmem.totalCpuPercent,
      },
      "bytes",
      "high",
      processesId,
    );
    const rulePrefix = hostPrefix.length === 0 ? "windows." : hostPrefix;
    emit.hypotheses.push({
      id: `${rulePrefix}vmmem-vm-memory`,
      statement: `The ${vmmem.key} memory group holds about ${gib(vmmem.totalResidentBytes)}. Process count: ${vmmem.processCount}. vmmem memory belongs to WSL/Hyper-V virtual machines, so a VM or its cache is the likely owner. It is not memory a normal user process can release on its own.`,
      confidence: "low",
      supportingObservationIds: [obs],
      contradictingObservationIds: [],
    });
    emit.actions.push({
      id: `${rulePrefix}cap-vmmem-memory`,
      description:
        "Cap WSL memory in `%USERPROFILE%\\.wslconfig` under `[wsl2]` with `memory=<size>`. Run `wsl --shutdown` when the distro can be stopped to reclaim the VM memory immediately.",
      rank: 3,
      impact: "medium",
      requiresConsent: true,
    });
  }

  // --- pagefile ----------------------------------------------------------------
  const pagefile = data<PagefileInfo>(probes, "windows.pagefile");
  if (pagefile !== undefined) {
    const obs = emit.add(
      "windows.pagefile",
      "windows.pagefile",
      pagefile,
      null,
      "high",
      "windows.pagefile",
    );
    if (pagefile.files.length === 0) {
      emit.hypotheses.push({
        id: "windows.pagefile-disabled",
        statement:
          "No paging file is active. The commit limit is essentially physical RAM, so memory-hungry apps and games can fail allocations even when free RAM appears available. Windows also cannot write a kernel crash dump after a blue screen.",
        confidence: "high",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
      emit.actions.push({
        id: "windows.enable-pagefile",
        description:
          "Enable a system-managed paging file on the system drive (Virtual memory dialog: 'Automatically manage paging file size for all drives'), then restart.",
        rank: 2,
        impact: "medium",
        requiresConsent: true,
      });
    } else if (pagefile.automaticManaged !== true) {
      const tight = pagefile.files.filter(
        (file) =>
          file.allocatedBytes > 0 &&
          file.peakUsageBytes / file.allocatedBytes >= PAGEFILE_PEAK_RATIO,
      );
      if (tight.length > 0) {
        emit.hypotheses.push({
          id: "windows.pagefile-peak-near-size",
          statement: `A manually sized paging file has peaked at ${Math.round((tight[0]!.peakUsageBytes / tight[0]!.allocatedBytes) * 100)}% of its ${gib(tight[0]!.allocatedBytes)} allocation since boot or pagefile initialization. A fixed size caps the commit limit.`,
          confidence: "medium",
          supportingObservationIds: [obs],
          contradictingObservationIds: [],
        });
      }
    }
    if (pagefile.crashDumpType === 0) {
      emit.hypotheses.push({
        id: "windows.crash-dumps-disabled",
        statement:
          "Crash dumps are disabled (CrashControl CrashDumpEnabled = 0). A blue screen leaves no dump to analyze.",
        confidence: "high",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
  }

  // --- uptime and Fast Startup -------------------------------------------------
  if (
    win?.fastStartup === true &&
    system !== undefined &&
    system.uptimeSeconds >= FAST_STARTUP_UPTIME_SECONDS
  ) {
    const obs = emit.add(
      `${ids.system}.fastStartupUptime`,
      "windows.boot",
      { fastStartup: true, uptimeSeconds: system.uptimeSeconds, lastBoot: win.lastBoot },
      null,
      "high",
      ids.system,
    );
    emit.hypotheses.push({
      id: `${ids.system}.fast-startup-stale-kernel`,
      statement: `Uptime is ${(system.uptimeSeconds / 86400).toFixed(1)} days with Fast Startup on. Shut down hibernates the kernel instead of ending it, so drivers, kernel memory, and pending fixes persist across shutdowns. Only Restart performs a full boot.`,
      confidence: "medium",
      supportingObservationIds: [obs],
      contradictingObservationIds: [],
    });
    emit.actions.push({
      id: `${ids.system}.restart`,
      description: "Use Restart (not Shut down) to get a clean kernel boot.",
      rank: 5,
      impact: "low",
      requiresConsent: false,
    });
  }

  // --- processor queue -----------------------------------------------------------
  if (cpu?.processorQueueLength !== undefined && cpu.logicalCpus > 0) {
    emit.add(
      `${ids.cpu}.processorQueue`,
      "cpu.queue",
      { processorQueueLength: cpu.processorQueueLength, logicalCpus: cpu.logicalCpus },
      "threads",
      "medium",
      ids.cpu,
    );
    if (cpu.processorQueueLength > QUEUE_PER_CPU_WARN * cpu.logicalCpus) {
      emit.hypotheses.push({
        id: `${ids.cpu}.processor-queue-long`,
        statement: `${cpu.processorQueueLength} threads were waiting for CPU across ${cpu.logicalCpus} logical processors in this sample. One sample is noise-prone. A sustained queue above twice the CPU count means CPU saturation.`,
        confidence: "low",
        supportingObservationIds: [`${ids.cpu}.processorQueue`],
        contradictingObservationIds: [],
      });
    }
  }

  // --- updates and pending reboot ---------------------------------------------
  const updates = data<WindowsUpdatesInfo>(probes, "windows.updates");
  if (updates !== undefined) {
    const obs = emit.add(
      "windows.updates",
      "windows.updates",
      updates,
      null,
      "high",
      "windows.updates",
    );
    if (updates.rebootPending) {
      emit.summaryFacts.push("reboot pending");
      emit.hypotheses.push({
        id: "windows.reboot-pending",
        statement: `A restart is pending (${updates.rebootSignals.join(", ")}). Servicing work remains incomplete until the restart. Installs and updates can fail or misbehave meanwhile.`,
        confidence: "high",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
      emit.actions.push({
        id: "windows.restart-pending",
        description: "Restart Windows to complete pending servicing.",
        rank: 2,
        impact: "low",
        requiresConsent: false,
      });
    }
    if (!updates.rebootPending && updates.pendingFileRenames > 0) {
      emit.summaryFacts.push(
        `pending file rename count: ${updates.pendingFileRenames} (weak reboot signal because installers often leave these)`,
      );
    }
    const age = daysSince(updates.latestHotfixDate, observedAt);
    if (age !== undefined && age > HOTFIX_STALE_DAYS) {
      emit.hypotheses.push({
        id: "windows.updates-stale",
        statement: `The newest hotfix Windows reports (${updates.latestHotfixId ?? "unknown"}) is ${age} days old. Get-HotFix omits some update types, so confirm in Settings > Windows Update before concluding updates are stuck.`,
        confidence: "low",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
    if (
      updates.pausedUntil !== undefined &&
      daysSince(updates.pausedUntil, observedAt) !== undefined
    ) {
      const remaining = -(daysSince(updates.pausedUntil, observedAt) ?? 0);
      if (remaining > 0) emit.summaryFacts.push(`updates paused until ${updates.pausedUntil}`);
    }
  }

  // --- security posture --------------------------------------------------------
  const security = data<WindowsSecurityInfo>(probes, "windows.security");
  if (security !== undefined) {
    const obs = emit.add(
      "windows.security",
      "windows.security",
      security,
      null,
      "high",
      "windows.security",
    );
    const thirdParty = security.antivirusProducts.filter(
      (product) => product.enabled && !/defender/i.test(product.name),
    );
    const defender = security.defender;
    if (defender?.realTimeProtectionEnabled === false && thirdParty.length === 0) {
      emit.hypotheses.push({
        id: "windows.antivirus-off",
        statement:
          "Defender real-time protection is off and Security Center reports no other enabled antivirus. This is a configuration fact, not evidence of compromise.",
        confidence: "high",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
      emit.actions.push({
        id: "windows.enable-realtime",
        description:
          "Turn real-time protection back on in Windows Security > Virus & threat protection.",
        rank: 3,
        impact: "low",
        requiresConsent: true,
      });
    }
    if (
      defender?.antivirusEnabled === true &&
      defender.signatureAgeDays !== undefined &&
      defender.signatureAgeDays > SIGNATURE_STALE_DAYS
    ) {
      emit.hypotheses.push({
        id: "windows.defender-signatures-stale",
        statement: `Defender signatures are ${defender.signatureAgeDays} days old. Definition updates may not be reaching this machine.`,
        confidence: "medium",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
    const firewallOff = security.firewallProfiles.filter((profile) => profile.enabled === false);
    if (firewallOff.length > 0) {
      emit.hypotheses.push({
        id: "windows.firewall-profile-off",
        statement: `Windows Firewall is off for: ${firewallOff.map((profile) => profile.profile).join(", ")}. A third-party firewall may own filtering. Confirm before changing it.`,
        confidence: "medium",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
    if (security.uacEnabled !== false && security.uacSilentAdminElevation === true) {
      emit.hypotheses.push({
        id: "windows.uac-silent-elevation",
        statement:
          "UAC elevates administrator processes without prompting (ConsentPromptBehaviorAdmin = 0). Anything you run as an administrator can take full rights silently.",
        confidence: "low",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
    if (security.uacEnabled === false) {
      emit.hypotheses.push({
        id: "windows.uac-disabled",
        statement:
          "User Account Control is disabled (EnableLUA = 0). Every process runs with full rights and modern apps break.",
        confidence: "high",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
  }

  // --- reliability (crashes, hardware errors) ------------------------------------
  const reliability = data<WindowsReliabilityInfo>(probes, "windows.reliability");
  if (reliability !== undefined) {
    const obs = emit.add(
      "windows.reliability",
      "windows.reliability",
      reliability,
      "events",
      "high",
      "windows.reliability",
    );
    const days = reliability.windowDays;
    const bugchecks = reliability.bugcheck1001?.count ?? 0;
    const kernelPower = reliability.kernelPower41?.count ?? 0;
    const unexpected = reliability.unexpectedShutdown6008?.count ?? 0;
    if (bugchecks > 0) {
      emit.hypotheses.push({
        id: "windows.bugchecks",
        statement: `BugCheck 1001 events in the last ${days} days: ${bugchecks}. Latest: ${reliability.bugcheck1001?.latest ?? "unknown"}. Drivers, unstable overclocks, and failing RAM are common causes. The minidumps can name the faulting module.`,
        confidence: "high",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
      emit.actions.push({
        id: "windows.analyze-dumps",
        description:
          "Open the newest file in %SystemRoot%\\Minidump with WinDbg (!analyze -v) or a dump viewer to name the faulting driver. Then update or roll back that driver.",
        rank: 2,
        impact: "medium",
        requiresConsent: false,
      });
    }
    if (kernelPower > 0 || unexpected > 0) {
      emit.hypotheses.push({
        id: "windows.unexpected-shutdowns",
        statement: `Unclean-shutdown events in the last ${days} days: Kernel-Power 41 count ${kernelPower}, EventLog 6008 count ${unexpected}. Without a matching BugCheck, this evidence is consistent with power loss, a hard hang, a held power button, or PSU/thermal shutdowns.`,
        confidence: "medium",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
    const wheaFatal = reliability.wheaFatal?.count ?? 0;
    if ((reliability.whea?.count ?? 0) > 0) {
      emit.hypotheses.push({
        id: "windows.hardware-errors",
        statement:
          wheaFatal > 0
            ? `Uncorrected WHEA hardware errors in the last ${days} days: ${wheaFatal}. These are CPU, memory, or PCIe faults that can crash the system. Undo overclocks and XMP/EXPO profiles first, then test RAM.`
            : `Corrected WHEA hardware warnings in the last ${days} days: ${reliability.whea?.count}. Corrected errors were recovered. Frequent PCIe events (event 17) usually trace to link power management, a riser, or one device; treat them as significant when they recur with crashes.`,
        confidence: wheaFatal > 0 ? "high" : "low",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
    if ((reliability.diskErrors?.count ?? 0) > 0) {
      emit.hypotheses.push({
        id: "windows.disk-errors",
        statement: `Storage error events (disk/Ntfs/storport family) in the last ${days} days: ${reliability.diskErrors?.count}. Back up first, then check cables and the drive's SMART health.`,
        confidence: "medium",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
    if ((reliability.resourceExhaustion2004?.count ?? 0) > 0) {
      emit.hypotheses.push({
        id: "windows.commit-exhausted-recently",
        statement: `Resource-Exhaustion-Detector 2004 events in the last ${days} days: ${reliability.resourceExhaustion2004?.count}. Windows logged these low-virtual-memory events because commit charge hit the limit.`,
        confidence: "high",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
    const topCrash = reliability.appCrashTop[0];
    if (topCrash !== undefined && topCrash.count >= 3) {
      emit.hypotheses.push({
        id: "windows.app-crash-loop",
        statement: `Repeated application crashes in the last ${days} days: ${reliability.appCrashTop
          .slice(0, 3)
          .map((entry) => `${entry.app} (${entry.count})`)
          .join(", ")}.`,
        confidence: "medium",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
  }

  // --- devices -------------------------------------------------------------------
  const devices = data<{ problemDevices: ProblemDevice[] }>(probes, "windows.devices");
  if (devices !== undefined) {
    const faults = devices.problemDevices.filter(
      (device) => !BENIGN_DEVICE_CODES.has(device.errorCode),
    );
    if (faults.length > 0) {
      const obs = emit.add(
        "windows.devices",
        "windows.devices",
        faults,
        null,
        "high",
        "windows.devices",
      );
      emit.hypotheses.push({
        id: "windows.device-problems",
        statement: `Device Manager problem code count: ${faults.length}. Affected devices: ${faults
          .slice(0, 4)
          .map((device) => `${device.name} (code ${device.errorCode})`)
          .join(
            "; ",
          )}. Code 28 means no driver, 10 means the device failed to start, and 43 means the device reported failure.`,
        confidence: "high",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
  }

  // --- storage extras ----------------------------------------------------------------
  const storage = data<WindowsStorageInfo>(probes, "windows.storage");
  if (storage !== undefined) {
    const obs = emit.add(
      "windows.storage",
      "windows.storage",
      storage,
      null,
      "high",
      "windows.storage",
    );
    const unhealthy = storage.physicalDisks.filter(
      (disk) => disk.health !== undefined && disk.health.toLowerCase() !== "healthy",
    );
    if (unhealthy.length > 0) {
      emit.hypotheses.push({
        id: "windows.physical-disk-unhealthy",
        statement: `Storage reports a non-healthy physical disk: ${unhealthy.map((disk) => `${disk.name} (${disk.health})`).join(", ")}. Back up now.`,
        confidence: "high",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
      emit.actions.push({
        id: "windows.backup-now",
        description:
          "Back up important data before any other maintenance. The drive reports degraded health.",
        rank: 0,
        impact: "high",
        requiresConsent: false,
      });
    }
    if (storage.windowsOldPresent === true) {
      emit.hypotheses.push({
        id: "windows.windows-old-present",
        statement:
          "A Windows.old folder from a previous installation exists on the system drive. It can hold tens of GB. Windows removes it on its own after the rollback window.",
        confidence: "high",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
      emit.actions.push({
        id: "windows.remove-windows-old",
        description:
          "If you will not roll back, remove it through Settings > System > Storage > Temporary files by selecting the previous Windows installation entry. Do not delete it by hand.",
        rank: 6,
        impact: "low",
        requiresConsent: true,
      });
    }
    const hiberfil = storage.systemFiles["hiberfil.sys"];
    if (hiberfil !== undefined && hiberfil > 0) {
      emit.summaryFacts.push(`hiberfil.sys ${gib(hiberfil)}`);
    }
  }

  // --- power and thermal ----------------------------------------------------------------
  const power = data<WindowsPowerInfo>(probes, "windows.power");
  if (power !== undefined) {
    if (power.activePlan !== undefined) emit.summaryFacts.push(`power plan: ${power.activePlan}`);
    const hot = power.thermalZones.filter(
      (zone) =>
        zone.celsius >= THERMAL_HOT_CELSIUS ||
        (zone.passiveLimitPercent !== undefined && zone.passiveLimitPercent < 100),
    );
    if (hot.length > 0) {
      const obs = emit.add(
        "windows.thermal",
        "windows.thermal",
        hot,
        "celsius",
        "medium",
        "windows.power",
      );
      emit.hypotheses.push({
        id: "windows.thermal-throttling",
        statement: `ACPI thermal zones reporting heat or passive throttling: ${hot
          .map(
            (zone) =>
              `${zone.zone} ${zone.celsius}°C${zone.passiveLimitPercent !== undefined && zone.passiveLimitPercent < 100 ? ` limited to ${zone.passiveLimitPercent}%` : ""}`,
          )
          .join(
            "; ",
          )}. ACPI zones are not CPU package sensors. Corroborate with a hardware monitor.`,
        confidence: "medium",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
    const blockers = (power.requests ?? []).filter(
      (request) =>
        request.kind === "system" || request.kind === "display" || request.kind === "execution",
    );
    if (blockers.length > 0) {
      const obs = emit.add(
        "windows.power.requests",
        "power.request",
        blockers,
        null,
        "high",
        "windows.power",
      );
      const names = [
        ...new Set(blockers.map((request) => `${request.requester} (${request.kind})`)),
      ];
      emit.hypotheses.push({
        id: "windows.sleep-prevention-active",
        statement: `Power requests keeping Windows or the display awake: ${names.length}. Requesters: ${names.slice(0, 5).join(", ")}.`,
        confidence: "high",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
  }

  // --- startup load ----------------------------------------------------------------------
  const startup = data<WindowsStartupInfo>(probes, "windows.startup");
  if (startup !== undefined) {
    emit.summaryFacts.push(`${startup.enabledCount} enabled startup entries`);
    if (startup.enabledCount > STARTUP_HEAVY_COUNT) {
      const obs = emit.add(
        "windows.startup",
        "windows.startup",
        startup.entries,
        null,
        "high",
        "windows.startup",
      );
      emit.hypotheses.push({
        id: "windows.startup-heavy",
        statement: `Enabled startup entries: ${startup.enabledCount} (${startup.entries
          .filter((entry) => entry.enabled)
          .slice(0, 6)
          .map((entry) => entry.executable)
          .join(", ")}, ...). They can add sign-in time and background memory.`,
        confidence: "medium",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
      emit.actions.push({
        id: "windows.trim-startup",
        description:
          "Disable unneeded entries in Task Manager > Startup apps. The change is reversible because it only flips StartupApproved.",
        rank: 4,
        impact: "low",
        requiresConsent: false,
      });
    }
  }

  // --- services ---------------------------------------------------------------------------
  const services = data<WindowsServicesInfo>(probes, "windows.services");
  if (services !== undefined) {
    const failed = services.automaticNotRunning.filter(
      (service) => service.exitCode !== undefined && !BENIGN_SERVICE_EXIT.has(service.exitCode),
    );
    if (failed.length > 0) {
      const obs = emit.add(
        "windows.services.failed",
        "windows.services",
        failed,
        null,
        "high",
        "windows.services",
      );
      emit.hypotheses.push({
        id: "windows.services-failed",
        statement: `Automatic services stopped with an error exit code: ${failed.length}. Services: ${failed
          .slice(0, 5)
          .map((service) => `${service.displayName ?? service.name} (exit ${service.exitCode})`)
          .join(", ")}.`,
        confidence: "low",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
  }

  // --- registry health signals -------------------------------------------------------------
  const registry = data<WindowsRegistryInfo>(probes, "windows.registry");
  if (registry !== undefined) {
    const obs = emit.add(
      "windows.registry",
      "windows.registry",
      registry,
      null,
      "high",
      "windows.registry",
    );
    if ((registry.profileListBakCount ?? 0) > 0) {
      emit.hypotheses.push({
        id: "windows.profile-bak",
        statement: `ProfileList keys ending in .bak: ${registry.profileListBakCount}. This is a known cause of Windows signing the user in with a temporary profile. Repair follows Microsoft's ProfileList procedure. Do not delete the keys without that procedure and a backup.`,
        confidence: "medium",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
    if ((registry.orphanUninstallCount ?? 0) > 0) {
      emit.hypotheses.push({
        id: "windows.orphan-uninstall-entries",
        statement: `Installed-program entries pointing at missing files: ${registry.orphanUninstallCount} (${registry.orphanUninstallNames.slice(0, 4).join(", ")}). They are leftovers and do not materially affect performance by themselves. Registry cleaners are unsupported by Microsoft and are not the fix.`,
        confidence: "medium",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
      emit.actions.push({
        id: "windows.repair-uninstall-entries",
        description:
          "Remove stale entries through Settings > Apps, or reinstall and then uninstall the program. Microsoft's Program Install and Uninstall troubleshooter handles broken MSI entries.",
        rank: 7,
        impact: "low",
        requiresConsent: true,
      });
    }
    if (registry.imageFileDebuggers.length > 0) {
      emit.hypotheses.push({
        id: "windows.ifeo-debuggers",
        statement: `Image File Execution Options redirect ${registry.imageFileDebuggers.join(", ")} to another program. Tools like Process Explorer do this legitimately. Investigate any entry you do not recognize.`,
        confidence: "low",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
    }
  }

  // --- WSL virtual disks --------------------------------------------------------------------
  const wsl = data<WindowsWslInfo>(probes, "windows.wsl");
  if (wsl !== undefined && wsl.distributions.length > 0) {
    const obs = emit.add("windows.wsl", "windows.wsl", wsl, null, "high", "windows.wsl");
    const local = data<SystemInfo>(probes, "system");
    const currentDistro = local?.wsl?.distribution;
    const rootUsed = data<readonly { mount: string; usedBytes?: number }[]>(
      probes,
      "storage",
    )?.find((row) => row.mount === "/")?.usedBytes;
    for (const distro of wsl.distributions) {
      if (distro.vhdBytes === undefined || distro.sparse === true) continue;
      const slack =
        distro.name === currentDistro && rootUsed !== undefined
          ? distro.vhdBytes - rootUsed
          : undefined;
      const bloated =
        slack !== undefined ? slack >= WSL_VHD_SLACK_BYTES : distro.vhdBytes >= WSL_VHD_BLOAT_BYTES;
      if (!bloated) continue;
      emit.hypotheses.push({
        id: `windows.wsl-vhd-bloat.${distro.name}`,
        statement: `WSL distribution ${distro.name} has a ${gib(distro.vhdBytes)} non-sparse virtual disk${slack !== undefined ? `, about ${gib(slack)} more than its filesystem uses` : ""}. Non-sparse ext4.vhdx files grow but do not shrink when Linux files are deleted.`,
        confidence: slack !== undefined ? "high" : "low",
        supportingObservationIds: [obs],
        contradictingObservationIds: [],
      });
      emit.actions.push({
        id: `windows.wsl-sparse.${distro.name}`,
        description: `Sparse mode is experimental and version-dependent: check \`wsl --version\` and the WSL release notes first. Back up the distro with \`wsl --export ${distro.name} <file>\`. Then run \`wsl --shutdown\` and \`wsl --manage ${distro.name} --set-sparse true\` so freed space returns to the host automatically.`,
        rank: 6,
        impact: "low",
        requiresConsent: true,
      });
    }
    if (wsl.wslconfig !== null && wsl.wslconfig["wsl2.memory"] !== undefined) {
      emit.summaryFacts.push(`WSL memory capped at ${wsl.wslconfig["wsl2.memory"]}`);
    }
  }
}
