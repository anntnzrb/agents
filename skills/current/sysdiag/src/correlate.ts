import {
  createObservation,
  type Action,
  type Hypothesis,
  type Observation,
  type ProbeResult,
  WINDOWS_HOST_PREFIX,
} from "./domain.ts";
import type {
  CpuLoadInfo,
  MemoryInfo,
  PowerAssertionsInfo,
  ProcessSnapshot,
  StorageVolume,
  SystemInfo,
} from "./probes.ts";
import { correlateWindows } from "./correlate-windows.ts";

/** Pure correlation: derives normalized observations from probe payloads and
 * ranks evidence-cited hypotheses. No I/O, no runtime services; every input is
 * probe data already collected elsewhere. */

const SUSTAINED_CPU_MIN_PERCENT = 5;
const SUSTAINED_CPU_MIN_ELAPSED_SECONDS = 3600;
const IDLE_CRUFT_MAX_CPU_PERCENT = 0.5;
const IDLE_CRUFT_MIN_ELAPSED_SECONDS = 12 * 3600;
const IDLE_CRUFT_MIN_RESIDENT_BYTES = 100 * 1024 * 1024;
const PRESSURE_FREE_WARN_PERCENT = 30;
const SWAP_USED_WARN_RATIO = 0.5;
const LONG_UPTIME_SECONDS = 7 * 86400;
const UPTIME_SWAP_RATIO = 0.25;
const LOAD_PER_CORE_WARN = 1;
const ROOT_AVAILABLE_WARN_RATIO = 0.15;
const INSTALLER_VOLUME_MAX_BYTES = 10 * 1024 ** 3;

export interface Correlation {
  readonly observations: readonly Observation[];
  readonly hypotheses: readonly Hypothesis[];
  readonly actions: readonly Action[];
  readonly summaryFacts: readonly string[];
}

function probeData<T>(probes: readonly ProbeResult[], probeId: string): T | undefined {
  const probe = probes.find((candidate) => candidate.probeId === probeId);
  if (probe === undefined || probe.status === "error" || probe.status === "skipped") {
    return undefined;
  }
  return probe.data as T | undefined;
}

export function humanBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function humanElapsed(seconds: number): string {
  if (seconds >= 86400) return `${(seconds / 86400).toFixed(1)}d`;
  if (seconds >= 3600) return `${(seconds / 3600).toFixed(1)}h`;
  return `${Math.round(seconds / 60)}m`;
}

function isSystemPath(command: string): boolean {
  return (
    command.startsWith("/System/") ||
    command.startsWith("/usr/") ||
    command.startsWith("/sbin/") ||
    /^[A-Za-z]:\\Windows\\/i.test(command)
  );
}

/** System-owned process: uid 0 on Unix, session 0 (services) on Windows, else
 * a system path. Ownership beats path heuristics where it exists. */
function isSystemProcess(row: { userId?: number; sessionId?: number; command: string }): boolean {
  if (row.userId !== undefined) return row.userId === 0;
  if (row.sessionId !== undefined) return row.sessionId === 0;
  return isSystemPath(row.command);
}

function shortCommand(command: string): string {
  const bundle = /([^/]+)\.app(?:\/|$)/.exec(command);
  if (bundle?.[1] !== undefined) return bundle[1];
  return command.split(/[\\/]/).at(-1) ?? command;
}

function deviceBase(filesystem: string): string | undefined {
  return /^\/dev\/(disk\d+)/.exec(filesystem)?.[1] ?? /^\/dev\/([a-z]+)/.exec(filesystem)?.[1];
}

/** Correlate a report. Inside WSL the Windows host's generic probes arrive as
 * `windows-host.<id>`; the same generic rules run over them separately so the
 * Linux VM and the host never mix, and their ids carry the prefix. */
export function correlateProbes(probes: readonly ProbeResult[], observedAt: string): Correlation {
  const local = probes.filter((probe) => !probe.probeId.startsWith(WINDOWS_HOST_PREFIX));
  const result = correlateGeneric(local, observedAt, "");
  const host = probes
    .filter((probe) => probe.probeId.startsWith(WINDOWS_HOST_PREFIX))
    .map((probe) => ({ ...probe, probeId: probe.probeId.slice(WINDOWS_HOST_PREFIX.length) }));
  const windowsIds = { system: "system", memory: "memory", cpu: "cpu.load" };
  if (host.length === 0) {
    correlateWindows(probes, emitterFor(result, observedAt), observedAt, windowsIds);
    return result;
  }
  const hostResult = correlateGeneric(host, observedAt, WINDOWS_HOST_PREFIX);
  const hostIds = {
    system: `${WINDOWS_HOST_PREFIX}system`,
    memory: `${WINDOWS_HOST_PREFIX}memory`,
    cpu: `${WINDOWS_HOST_PREFIX}cpu.load`,
  };
  correlateWindows(probes, emitterFor(hostResult, observedAt), observedAt, hostIds);
  return {
    observations: [...result.observations, ...hostResult.observations],
    hypotheses: [...result.hypotheses, ...hostResult.hypotheses],
    actions: [...result.actions, ...hostResult.actions],
    summaryFacts: [
      ...result.summaryFacts,
      ...hostResult.summaryFacts.map((fact) => `windows host: ${fact}`),
    ],
  };
}

interface MutableCorrelation {
  observations: Observation[];
  hypotheses: Hypothesis[];
  actions: Action[];
  summaryFacts: string[];
}

function emitterFor(target: Correlation, observedAt: string) {
  const mutable = target as MutableCorrelation;
  return {
    add(
      id: string,
      kind: string,
      value: unknown,
      unit: string | null,
      confidence: Observation["confidence"],
      probeId: string,
    ): string {
      mutable.observations.push(
        createObservation({
          id,
          kind,
          value,
          unit,
          source: probeId,
          observedAt,
          scope: "host",
          confidence,
          redactions: [],
          probeId,
        }),
      );
      return id;
    },
    hypotheses: mutable.hypotheses,
    actions: mutable.actions,
    summaryFacts: mutable.summaryFacts,
  };
}

/** Generic cross-platform rules. `prefix` namespaces ids for host probes. */
function correlateGeneric(
  probes: readonly ProbeResult[],
  observedAt: string,
  prefix: string,
): MutableCorrelation {
  const observations: Observation[] = [];
  const hypotheses: Hypothesis[] = [];
  const actions: Action[] = [];
  const summaryFacts: string[] = [];

  const add = (
    id: string,
    kind: string,
    value: unknown,
    unit: string | null,
    confidence: Observation["confidence"],
    probeId: string,
  ): string => {
    observations.push(
      createObservation({
        id: `${prefix}${id}`,
        kind,
        value,
        unit,
        source: `${prefix}${probeId}`,
        observedAt,
        scope: prefix.length > 0 ? "windows-host" : "host",
        confidence,
        redactions: [],
        probeId: `${prefix}${probeId}`,
      }),
    );
    return `${prefix}${id}`;
  };

  const memory = probeData<MemoryInfo>(probes, "memory");
  const processes = probeData<ProcessSnapshot>(probes, "processes");
  const storage = probeData<readonly StorageVolume[]>(probes, "storage");
  const cpu = probeData<CpuLoadInfo>(probes, "cpu.load");
  const system = probeData<SystemInfo>(probes, "system");

  // --- platform identity ---------------------------------------------------
  // Distribution, init system, and Nix management decide which inspection
  // paths are even valid (journalctl vs /var/log, FHS vs /nix/store), so the
  // identity is evidence, not decoration.
  if (system !== undefined) {
    const identity: Record<string, string | boolean> = {};
    if (system.distributionId !== undefined) identity.distributionId = system.distributionId;
    if (system.distributionLike !== undefined) identity.distributionLike = system.distributionLike;
    if (system.initSystem !== undefined) identity.initSystem = system.initSystem;
    if (system.systemManager !== undefined) identity.systemManager = system.systemManager;
    if (system.nixStorePresent === true) identity.nixStorePresent = true;
    if (Object.keys(identity).length > 0) {
      add("system.identity", "system.identity", identity, null, "high", "system");
      const parts = [
        system.distributionId ?? system.platform,
        ...(system.initSystem !== undefined ? [system.initSystem] : []),
        ...(system.systemManager !== undefined ? [`${system.systemManager}-managed`] : []),
      ];
      summaryFacts.push(`host: ${parts.join(", ")}`);
    }
  }

  // --- memory pressure ---------------------------------------------------
  const pressureObs: string[] = [];
  if (memory?.pressureFreePercent !== undefined) {
    pressureObs.push(
      add(
        "memory.pressureFreePercent",
        "memory.pressure",
        memory.pressureFreePercent,
        "percent",
        "high",
        "memory",
      ),
    );
    summaryFacts.push(`memory pressure free ${memory.pressureFreePercent}%`);
  }
  if (memory?.compressorBytes !== undefined && memory.compressorBytes > 0) {
    pressureObs.push(
      add(
        "memory.compressorBytes",
        "memory.compressor",
        memory.compressorBytes,
        "bytes",
        "high",
        "memory",
      ),
    );
  }
  let swapUsedRatio: number | undefined;
  if (
    memory?.swapTotalBytes !== undefined &&
    memory.swapUsedBytes !== undefined &&
    memory.swapTotalBytes > 0
  ) {
    swapUsedRatio = memory.swapUsedBytes / memory.swapTotalBytes;
    pressureObs.push(
      add("memory.swapUsedBytes", "memory.swap", memory.swapUsedBytes, "bytes", "high", "memory"),
    );
  }
  let lowMemoryEvidence = false;
  if (memory?.pressureFreePercent !== undefined) {
    if (memory.pressureFreePercent < PRESSURE_FREE_WARN_PERCENT) {
      lowMemoryEvidence = true;
      hypotheses.push({
        id: "memory-pressure-elevated",
        statement: `Memory pressure is elevated: only ${memory.pressureFreePercent}% of memory is free by the pressure subsystem${
          swapUsedRatio !== undefined && swapUsedRatio > SWAP_USED_WARN_RATIO
            ? ` and swap is ${Math.round(swapUsedRatio * 100)}% used`
            : ""
        }. Closing applications reclaims memory. os.freemem-style free-bytes figures are not evidence of pressure.`,
        confidence: "medium",
        supportingObservationIds: pressureObs,
        contradictingObservationIds: [],
      });
      actions.push({
        id: "reduce-memory-pressure",
        description:
          "Close unused applications or restart long-running ones. Check the processes report for the largest memory groups first.",
        rank: 1,
        impact: "medium",
        requiresConsent: false,
      });
    }
  } else if (memory?.availableBytes !== undefined && memory.totalBytes > 0) {
    const availablePercent = Math.round((memory.availableBytes / memory.totalBytes) * 100);
    const availableObs = add(
      "memory.availablePercent",
      "memory.available",
      availablePercent,
      "percent",
      "medium",
      "memory",
    );
    summaryFacts.push(`memory available ${availablePercent}%`);
    if (availablePercent < PRESSURE_FREE_WARN_PERCENT) {
      lowMemoryEvidence = true;
      hypotheses.push({
        id: "memory-pressure-elevated",
        statement: `Available memory is low: ${availablePercent}% of total memory is available${
          swapUsedRatio !== undefined && swapUsedRatio > SWAP_USED_WARN_RATIO
            ? ` and swap is ${Math.round(swapUsedRatio * 100)}% used`
            : ""
        }. Closing applications reclaims memory. os.freemem-style free-bytes figures are not evidence of pressure.`,
        confidence: "low",
        supportingObservationIds: [availableObs, ...pressureObs],
        contradictingObservationIds: [],
      });
      actions.push({
        id: "reduce-memory-pressure",
        description:
          "Close unused applications or restart long-running ones. Check the processes report for the largest memory groups first.",
        rank: 1,
        impact: "medium",
        requiresConsent: false,
      });
    }
  }

  // --- sustained CPU consumers -------------------------------------------
  const sustained = (processes?.topByCpu ?? []).filter(
    (row) =>
      (row.cpuPercent ?? 0) >= SUSTAINED_CPU_MIN_PERCENT &&
      (row.elapsedSeconds ?? 0) >= SUSTAINED_CPU_MIN_ELAPSED_SECONDS,
  );
  if (sustained.length > 0) {
    const supporting = sustained.slice(0, 5).map((row) =>
      add(
        `process.${row.pid}.sustainedCpu`,
        "process.cpu",
        {
          command: row.command,
          cpuPercent: row.cpuPercent,
          elapsedSeconds: row.elapsedSeconds,
        },
        null,
        "high",
        "processes",
      ),
    );
    const worst = sustained[0];
    hypotheses.push({
      id: "sustained-cpu-consumers",
      statement: `Sustained CPU consumers: ${sustained.length}. High lifetime-average CPU over multi-hour lifetimes indicates sustained drains on battery and thermals rather than spikes: ${sustained
        .slice(0, 3)
        .map(
          (row) =>
            `${shortCommand(row.command)} (pid ${row.pid}, ${row.cpuPercent}% over ${humanElapsed(row.elapsedSeconds ?? 0)})`,
        )
        .join("; ")}.`,
      confidence: "medium",
      supportingObservationIds: supporting,
      contradictingObservationIds: [],
    });
    if (worst !== undefined) {
      actions.push({
        id: "investigate-sustained-cpu",
        description: `Investigate or restart ${shortCommand(worst.command)} (pid ${worst.pid}): ${worst.cpuPercent}% lifetime-average CPU over ${humanElapsed(worst.elapsedSeconds ?? 0)}.`,
        rank: 2,
        impact: "medium",
        requiresConsent: false,
      });
      summaryFacts.push(`sustained CPU consumer count: ${sustained.length}`);
    }
  }

  // --- idle memory cruft ---------------------------------------------------
  // Ownership beats path heuristics: system services run as root on both
  // platforms, while user apps can live anywhere (including /nix/store).
  const cruft = (processes?.topByMemory ?? []).filter(
    (row) =>
      (row.cpuPercent ?? 0) < IDLE_CRUFT_MAX_CPU_PERCENT &&
      (row.elapsedSeconds ?? 0) >= IDLE_CRUFT_MIN_ELAPSED_SECONDS &&
      (row.residentBytes ?? 0) >= IDLE_CRUFT_MIN_RESIDENT_BYTES &&
      !isSystemProcess(row),
  );
  if (cruft.length > 0) {
    const supporting = cruft.slice(0, 5).map((row) =>
      add(
        `process.${row.pid}.idleCruft`,
        "process.memory",
        {
          command: row.command,
          residentBytes: row.residentBytes,
          cpuPercent: row.cpuPercent,
          elapsedSeconds: row.elapsedSeconds,
        },
        null,
        "high",
        "processes",
      ),
    );
    const totalBytes = cruft.reduce((sum, row) => sum + (row.residentBytes ?? 0), 0);
    hypotheses.push({
      id: "idle-memory-cruft",
      statement: `Idle long-lived user processes: ${cruft.length}. Each has a lifetime-average CPU below ${IDLE_CRUFT_MAX_CPU_PERCENT}% over at least 12 hours, and together they hold about ${humanBytes(totalBytes)}: ${cruft
        .slice(0, 3)
        .map((row) => shortCommand(row.command))
        .join(", ")}. Quitting them after saving their work reclaims memory.`,
      confidence: "high",
      supportingObservationIds: supporting,
      contradictingObservationIds: [],
    });
    actions.push({
      id: "quit-idle-cruft",
      description: `Quit idle long-lived apps after saving their work: ${cruft
        .slice(0, 5)
        .map((row) => `${shortCommand(row.command)} (pid ${row.pid})`)
        .join(", ")}.`,
      rank: 3,
      impact: "low",
      requiresConsent: false,
    });
  }

  // --- application memory groups -------------------------------------------
  const topGroups = (processes?.groups ?? []).slice(0, 3);
  for (const group of topGroups) {
    add(
      `process.group.${group.key}.memory`,
      "process.group",
      {
        processCount: group.processCount,
        totalResidentBytes: group.totalResidentBytes,
        totalCpuPercent: group.totalCpuPercent,
      },
      null,
      "high",
      "processes",
    );
  }
  const biggestGroup = processes?.groups[0];
  if (biggestGroup !== undefined && biggestGroup.totalResidentBytes > 0) {
    summaryFacts.push(
      `largest memory group: ${biggestGroup.key} ~${humanBytes(biggestGroup.totalResidentBytes)}, process count ${biggestGroup.processCount}`,
    );
  }

  // --- uptime vs memory pressure -------------------------------------------
  if (
    system !== undefined &&
    system.uptimeSeconds >= LONG_UPTIME_SECONDS &&
    (lowMemoryEvidence || (swapUsedRatio !== undefined && swapUsedRatio > UPTIME_SWAP_RATIO))
  ) {
    const uptimeObs = add(
      "system.uptimeSeconds",
      "system.uptime",
      system.uptimeSeconds,
      "seconds",
      "high",
      "system",
    );
    hypotheses.push({
      id: "long-uptime-memory-churn",
      statement: `Uptime is ${humanElapsed(system.uptimeSeconds)} with memory-pressure indicators present${
        swapUsedRatio !== undefined ? ` (swap ${Math.round(swapUsedRatio * 100)}% used)` : ""
      }. A reboot or restart of the largest long-lived apps reclaims fragmented and compressed memory.`,
      confidence: "low",
      supportingObservationIds: [uptimeObs, ...pressureObs],
      contradictingObservationIds: [],
    });
  }

  // --- load -----------------------------------------------------------------
  if (cpu !== undefined && cpu.loadAverage.length >= 1 && cpu.logicalCpus > 0) {
    const ratio = (cpu.loadAverage[0] ?? 0) / cpu.logicalCpus;
    if (ratio > LOAD_PER_CORE_WARN) {
      const loadObs = add(
        "cpu.loadPerCore",
        "cpu.load",
        { loadAverage: cpu.loadAverage, logicalCpus: cpu.logicalCpus },
        "load",
        "high",
        "cpu.load",
      );
      hypotheses.push({
        id: "load-exceeds-cores",
        statement: `1-minute load average ${cpu.loadAverage[0]} exceeds the logical CPU count of ${cpu.logicalCpus}. Load is a queue length, not utilization. Sustained values above core count mean work is waiting.`,
        confidence: "low",
        supportingObservationIds: [loadObs],
        contradictingObservationIds: [],
      });
    }
  }

  // --- storage ---------------------------------------------------------------
  const rows = storage ?? [];
  const root = rows.find((row) => row.mount === "/" || row.system === true);
  if (
    root?.capacityBytes !== undefined &&
    root.availableBytes !== undefined &&
    root.capacityBytes > 0
  ) {
    const availableRatio = root.availableBytes / root.capacityBytes;
    let usedPercent = root.usedPercent;
    if (usedPercent === undefined && root.usedBytes !== undefined) {
      const allocatableBytes = root.usedBytes + root.availableBytes;
      if (allocatableBytes > 0) usedPercent = (root.usedBytes / allocatableBytes) * 100;
    }
    usedPercent ??= (1 - availableRatio) * 100;
    summaryFacts.push(
      `${root.mount === "/" ? "root volume" : `system drive ${root.mount}`} ${Math.round(usedPercent)}% used`,
    );
    if (availableRatio < ROOT_AVAILABLE_WARN_RATIO) {
      const diskObs = add(
        "storage.root.availableBytes",
        "storage.capacity",
        { capacityBytes: root.capacityBytes, availableBytes: root.availableBytes },
        "bytes",
        "high",
        "storage",
      );
      hypotheses.push({
        id: "root-volume-low-space",
        statement: `${root.mount === "/" ? "Root volume" : `System drive ${root.mount}`} has only ${humanBytes(root.availableBytes)} available (${Math.round(availableRatio * 100)}%).${system?.platform === "darwin" ? " On APFS this is shared-container free space. Purgeable data and snapshots can differ." : ""}`,
        confidence: "medium",
        supportingObservationIds: [diskObs],
        contradictingObservationIds: [],
      });
      const hotSpots =
        system?.platform === "darwin"
          ? "caches, Library, home"
          : system?.platform === "win32"
            ? "profile, AppData, system drive, ProgramData, Recycle Bin"
            : "home and XDG caches";
      actions.push({
        id: "scan-disk-usage",
        description:
          prefix === WINDOWS_HOST_PREFIX
            ? "Run sysdiag disk-usage in a native Windows bun installation, or open Settings > System > Storage. disk-usage run from WSL scans only the Linux side."
            : `Run the \`disk-usage\` command for a bounded depth-1 scan of well-known hot spots (${hotSpots}), then \`clean\` for regenerable caches.`,
        rank: 4,
        impact: "low",
        requiresConsent: false,
      });
    }
  }

  const rootDevice = root === undefined ? undefined : deviceBase(root.filesystem);
  const externalVolumes = rows.filter((row) => {
    if (!/^\/(Volumes|media|run\/media)\//.test(row.mount)) return false;
    if (rootDevice === undefined) return true;
    return deviceBase(row.filesystem) !== rootDevice;
  });
  for (const volume of externalVolumes) {
    const volumeObs = add(
      `storage.volume.${volume.mount.replaceAll("/", "_")}`,
      "storage.volume.external",
      {
        mount: volume.mount,
        filesystem: volume.filesystem,
        capacityBytes: volume.capacityBytes,
        usedPercent: volume.usedPercent,
      },
      null,
      "medium",
      "storage",
    );
    if (volume.capacityBytes !== undefined && volume.capacityBytes < INSTALLER_VOLUME_MAX_BYTES) {
      hypotheses.push({
        id: `volume-remnant.${volume.mount}`,
        statement: `${volume.mount} is a small (${humanBytes(volume.capacityBytes)}) volume not backed by the system disk. This is consistent with a leftover installer image or removable device. Eject it if it is not in use.`,
        confidence: "low",
        supportingObservationIds: [volumeObs],
        contradictingObservationIds: [],
      });
    }
  }

  // --- power assertions (sleep prevention) -----------------------------------
  const power = probeData<PowerAssertionsInfo>(probes, "power.assertions");
  if (power !== undefined) {
    const blocking = power.assertions.filter(
      (assertion) =>
        assertion.type === "PreventUserIdleSystemSleep" ||
        assertion.type === "PreventSystemSleep" ||
        assertion.type === "PreventUserIdleDisplaySleep",
    );
    const sleepPrevented =
      power.preventSystemSleep === true || power.preventUserIdleSystemSleep === true;
    if (sleepPrevented && blocking.length > 0) {
      const supporting = blocking.slice(0, 5).map((assertion) =>
        add(
          `power.assertion.${assertion.pid}`,
          "power.assertion",
          {
            process: assertion.process,
            type: assertion.type,
            name: assertion.name,
          },
          null,
          "high",
          "power.assertions",
        ),
      );
      const names = [
        ...new Set(
          blocking.map((assertion) =>
            assertion.type === "PreventUserIdleDisplaySleep"
              ? `${assertion.process} (display)`
              : assertion.process,
          ),
        ),
      ];
      hypotheses.push({
        id: "sleep-prevention-active",
        statement: `Processes actively preventing sleep: ${names.length}. Owners: ${names.slice(0, 5).join(", ")}. These assertions block idle sleep until released. A stray caffeinate process or a misbehaving app is a likely cause.`,
        confidence: "high",
        supportingObservationIds: supporting,
        contradictingObservationIds: [],
      });
      summaryFacts.push(`sleep prevented by ${names.slice(0, 3).join(", ")}`);
    } else if (power.preventUserIdleSystemSleep === false && power.preventSystemSleep === false) {
      summaryFacts.push("sleep not prevented");
    }
  }

  return {
    observations,
    hypotheses: hypotheses.map((hypothesis) => ({
      ...hypothesis,
      id: `${prefix}${hypothesis.id}`,
    })),
    actions: actions.map((action) => ({ ...action, id: `${prefix}${action.id}` })),
    summaryFacts,
  };
}
