import type {
  BatteryInfo,
  CpuLoadInfo,
  InterfaceInfo,
  MemoryInfo,
  ProcessInfo,
  ProcessSnapshot,
  StorageVolume,
  SystemInfo,
} from "./probes.ts";
import { selectProcessSnapshot } from "./probes.ts";
import {
  executableName,
  parsePowerRequests,
  parseWslConfig,
  secondsBetween,
  type PowerRequest,
  type WindowsVia,
} from "./windows.ts";

/** Pure normalizers from raw PowerShell section JSON to sysdiag data shapes.
 * PowerShell JSON is untrusted input: every field is re-validated here. */

type Raw = Record<string, unknown>;

function rec(value: unknown): Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : {};
}

function list(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  // PowerShell unwraps one-element arrays in some paths; accept a lone object.
  return value === null || value === undefined ? [] : [value];
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function bool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** Registry DWORD flags arrive as numbers; null means the value is absent. */
function flag(value: unknown): boolean | undefined {
  const n = num(value);
  return n === undefined ? undefined : n !== 0;
}

function defined<T extends Raw>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

export interface WindowsIdentity {
  caption?: string;
  version?: string;
  build?: string;
  ubr?: number;
  displayVersion?: string;
  editionId?: string;
  installDate?: string;
  lastBoot?: string;
  manufacturer?: string;
  model?: string;
  /** Win32_ComputerSystem.PCSystemType: 1 desktop, 2 mobile, 3 workstation... */
  pcSystemType?: number;
  hypervisorPresent?: boolean;
  /** HiberbootEnabled: Shut down hibernates the kernel, so uptime survives it. */
  fastStartup?: boolean;
  hibernateEnabled?: boolean;
  secureBoot?: boolean;
  systemDrive?: string;
  elevated?: boolean;
  psVersion?: string;
  psEdition?: string;
  via: WindowsVia;
}

export function normalizeWindowsSystem(
  raw: unknown,
  meta: { psVersion?: string; psEdition?: string; elevated?: boolean },
  via: WindowsVia,
  runtimeVersion: string,
): SystemInfo {
  const os = rec(raw);
  const uptimeSeconds = secondsBetween(str(os.lastBoot), str(os.now)) ?? 0;
  const windows: WindowsIdentity = defined({
    caption: str(os.caption),
    version: str(os.version),
    build: str(os.build),
    ubr: num(os.ubr),
    displayVersion: str(os.displayVersion),
    editionId: str(os.editionId),
    installDate: str(os.installDate),
    lastBoot: str(os.lastBoot),
    manufacturer: str(os.manufacturer),
    model: str(os.model),
    pcSystemType: num(os.pcSystemType),
    hypervisorPresent: bool(os.hypervisorPresent),
    fastStartup: flag(os.fastStartup),
    hibernateEnabled: flag(os.hibernateEnabled),
    secureBoot: flag(os.secureBoot),
    systemDrive: str(os.systemDrive),
    elevated: bool(os.elevated) ?? meta.elevated,
    psVersion: meta.psVersion,
    psEdition: meta.psEdition,
    via,
  });
  const build = str(os.build);
  const ubr = num(os.ubr);
  return {
    platform: "win32",
    arch: (str(os.architecture) ?? "unknown").toLowerCase(),
    kernel: str(os.version) ?? "unknown",
    hostname: "redacted",
    runtime: "bun",
    runtimeVersion,
    ...(build === undefined
      ? {}
      : { osVersion: ubr === undefined ? build : `${build}.${String(ubr)}` }),
    ...(str(os.caption) === undefined ? {} : { distribution: str(os.caption) }),
    distributionId: "windows",
    initSystem: "scm",
    uptimeSeconds,
    windows,
  };
}

export function normalizeWindowsCpu(raw: unknown): CpuLoadInfo {
  const cpu = rec(raw);
  const loads = list(cpu.loadPercentage)
    .map(num)
    .filter((v): v is number => v !== undefined);
  return defined({
    logicalCpus: num(cpu.logical) ?? 0,
    physicalCpus: num(cpu.cores),
    // Windows has no load average; os.loadavg() returns zeros there. Never
    // report those zeros as a measurement.
    loadAverage: [],
    loadSource: "unavailable on Windows; see processorQueueLength",
    processorName: str(cpu.name),
    processorQueueLength: num(cpu.queueLength),
    loadPercentSample:
      loads.length === 0 ? undefined : Math.round(loads.reduce((a, b) => a + b, 0) / loads.length),
    currentMHz: num(cpu.currentMHz),
    maxMHz: num(cpu.maxMHz),
    threadCount: num(cpu.threads),
  }) as CpuLoadInfo;
}

export function normalizeWindowsMemory(raw: unknown): MemoryInfo {
  const m = rec(raw);
  const totalBytes = num(m.totalBytes) ?? 0;
  const commitLimit = num(m.commitLimitBytes);
  const commitFree = num(m.commitFreeBytes);
  const committed =
    num(m.committedBytes) ??
    (commitLimit !== undefined && commitFree !== undefined ? commitLimit - commitFree : undefined);
  const pagingTotal = num(m.pagingFilesBytes);
  const pagingFree = num(m.pagingFilesFreeBytes);
  return defined({
    totalBytes,
    freeBytes: num(m.freeBytes) ?? 0,
    // Perf counter Available = standby + free + zeroed pages: the MemAvailable
    // analogue. FreePhysicalMemory is not availability and never substitutes.
    availableBytes: num(m.availableBytes),
    swapTotalBytes: pagingTotal,
    swapUsedBytes:
      pagingTotal !== undefined && pagingFree !== undefined ? pagingTotal - pagingFree : undefined,
    swapFreeBytes: pagingFree,
    commitLimitBytes: commitLimit,
    committedBytes: committed,
    cacheBytes: num(m.cacheBytes),
    standbyBytes: num(m.standbyBytes),
    modifiedPageListBytes: num(m.modifiedPageListBytes),
    poolNonpagedBytes: num(m.poolNonpagedBytes),
    poolPagedBytes: num(m.poolPagedBytes),
    hardFaultsPerSecSample: num(m.pagesPerSec),
    source:
      num(m.availableBytes) === undefined
        ? "Win32_OperatingSystem (perf counters unavailable)"
        : "Win32_OperatingSystem + Win32_PerfFormattedData_PerfOS_Memory",
  }) as MemoryInfo;
}

/** Win32_Process rows to the shared process snapshot. CPU% is lifetime CPU
 * seconds over elapsed seconds, the same semantic as ps %CPU. */
export function normalizeWindowsProcesses(
  raw: unknown,
  totalMemoryBytes?: number,
): ProcessSnapshot {
  const rows: ProcessInfo[] = [];
  for (const entry of list(rec(raw).rows)) {
    const r = rec(entry);
    const pid = num(r.pid);
    // pid 0 is the Idle pseudo-process: its "CPU time" is idle time.
    if (pid === undefined || pid === 0) continue;
    const elapsedSeconds = num(r.elapsedSeconds);
    const cpuSeconds = num(r.cpuSeconds);
    const residentBytes = num(r.workingSetBytes);
    const cpuPercent =
      cpuSeconds !== undefined && elapsedSeconds !== undefined && elapsedSeconds > 0
        ? Math.round((cpuSeconds / elapsedSeconds) * 1000) / 10
        : undefined;
    rows.push(
      defined({
        pid,
        parentPid: num(r.ppid),
        cpuPercent,
        memoryPercent:
          residentBytes !== undefined && totalMemoryBytes !== undefined && totalMemoryBytes > 0
            ? Math.round((residentBytes / totalMemoryBytes) * 1000) / 10
            : undefined,
        residentBytes,
        privateBytes: num(r.privateBytes),
        handles: num(r.handles),
        threads: num(r.threads),
        sessionId: num(r.sessionId),
        elapsedSeconds,
        command: str(r.path) ?? str(r.name) ?? "unknown",
      }) as ProcessInfo,
    );
  }
  return selectProcessSnapshot(rows);
}

export function normalizeWindowsDisks(raw: unknown): {
  volumes: StorageVolume[];
  physical: PhysicalDisk[];
} {
  const d = rec(raw);
  const systemDrive = str(d.systemDrive)?.toUpperCase();
  const volumes: StorageVolume[] = [];
  for (const entry of list(d.logical)) {
    const v = rec(entry);
    const drive = str(v.drive);
    if (drive === undefined) continue;
    const size = num(v.sizeBytes);
    const free = num(v.freeBytes);
    const hasSize = size !== undefined && size > 0;
    volumes.push(
      defined({
        filesystem: str(v.fileSystem) ?? "unknown",
        mount: drive,
        capacityBytes: hasSize ? size : undefined,
        usedBytes: hasSize && free !== undefined ? size - free : undefined,
        availableBytes: hasSize ? free : undefined,
        usedPercent:
          hasSize && free !== undefined ? Math.round(((size - free) / size) * 100) : undefined,
        system: drive.toUpperCase() === systemDrive ? true : undefined,
        removable: num(v.driveType) === 2 ? true : undefined,
      }) as StorageVolume,
    );
  }
  const physical: PhysicalDisk[] = list(d.physical).map((entry) => {
    const p = rec(entry);
    return defined({
      name: str(p.name) ?? "unknown",
      mediaType: str(p.mediaType),
      busType: str(p.busType),
      health: str(p.health),
      operational: list(p.operational)
        .map(str)
        .filter((v): v is string => v !== undefined),
      sizeBytes: num(p.sizeBytes),
    }) as PhysicalDisk;
  });
  return { volumes, physical };
}

export interface PhysicalDisk {
  name: string;
  mediaType?: string;
  busType?: string;
  health?: string;
  operational: string[];
  sizeBytes?: number;
}

export function normalizeWindowsNetwork(raw: unknown): { interfaces: InterfaceInfo[] } {
  const n = rec(raw);
  const interfaces = list(n.adapters).map((entry) => {
    const a = rec(entry);
    const speed = num(a.linkSpeedBps);
    const status = str(a.status);
    return defined({
      name: str(a.name) ?? "unknown",
      up: status === undefined ? undefined : status.toLowerCase() === "up",
      status,
      mtu: num(a.mtu),
      speedMbps: speed === undefined || speed <= 0 ? undefined : Math.round(speed / 1_000_000),
      virtual: bool(a.virtual),
      description: str(a.description),
      // Addresses are deliberately not collected on Windows.
      addresses: 0,
      families: [],
    }) as InterfaceInfo;
  });
  return { interfaces };
}

const BATTERY_STATUS: Readonly<Record<number, string>> = {
  1: "Discharging",
  2: "AC power",
  3: "Fully charged",
  4: "Low",
  5: "Critical",
  6: "Charging",
  7: "Charging and high",
  8: "Charging and low",
  9: "Charging and critical",
  10: "Undefined",
  11: "Partially charged",
};

export function normalizeWindowsBattery(raw: unknown): BatteryInfo[] {
  const b = rec(raw);
  const design = list(b.designedCapacity).map(num);
  const full = list(b.fullChargedCapacity).map(num);
  const cycles = list(b.cycleCount).map(num);
  return list(b.batteries).map((entry, index) => {
    const v = rec(entry);
    const code = num(v.statusCode);
    const cycle = cycles[index];
    return defined({
      name: str(v.name),
      status: code === undefined ? undefined : (BATTERY_STATUS[code] ?? `code ${String(code)}`),
      percent: num(v.percent),
      cycleCount: cycle === undefined || cycle === 0 ? undefined : cycle,
      designCapacityMWh: design[index],
      fullChargeCapacityMWh: full[index],
      source: "Win32_Battery + root/wmi battery classes",
    }) as BatteryInfo;
  });
}

// --- Windows-only probe data ---------------------------------------------------

export interface PagefileInfo {
  automaticManaged?: boolean;
  files: {
    path: string;
    allocatedBytes: number;
    currentUsageBytes: number;
    peakUsageBytes: number;
  }[];
  settings: { path: string; initialBytes?: number; maximumBytes?: number }[];
  clearAtShutdown?: boolean;
  /** CrashControl CrashDumpEnabled: 0 none, 1 complete, 2 kernel, 3 small, 7 automatic. */
  crashDumpType?: number;
}

const MIB = 1024 * 1024;

export function normalizePagefile(raw: unknown): PagefileInfo {
  const p = rec(raw);
  return defined({
    automaticManaged: bool(p.automaticManaged),
    files: list(p.usage).map((entry) => {
      const u = rec(entry);
      return {
        path: str(u.path) ?? "unknown",
        allocatedBytes: (num(u.allocatedMB) ?? 0) * MIB,
        currentUsageBytes: (num(u.currentUsageMB) ?? 0) * MIB,
        peakUsageBytes: (num(u.peakUsageMB) ?? 0) * MIB,
      };
    }),
    settings: list(p.settings).map((entry) => {
      const s = rec(entry);
      const initial = num(s.initialMB);
      const maximum = num(s.maximumMB);
      // 0/0 in Win32_PageFileSetting means "system managed size" for that file.
      return defined({
        path: str(s.path) ?? "unknown",
        initialBytes: initial === undefined || initial === 0 ? undefined : initial * MIB,
        maximumBytes: maximum === undefined || maximum === 0 ? undefined : maximum * MIB,
      }) as { path: string; initialBytes?: number; maximumBytes?: number };
    }),
    clearAtShutdown: flag(p.clearAtShutdown),
    crashDumpType: num(p.crashDumpEnabled),
  }) as PagefileInfo;
}

export interface WindowsStorageInfo {
  systemFiles: Record<string, number>;
  memoryDumpBytes?: number;
  minidumps?: { count: number; latest?: string };
  windowsOldPresent?: boolean;
  physicalDisks: PhysicalDisk[];
}

export function normalizeWindowsStorage(
  raw: unknown,
  physical: PhysicalDisk[],
): WindowsStorageInfo {
  const s = rec(raw);
  const files: Record<string, number> = {};
  for (const [name, value] of Object.entries(rec(s.systemFiles))) {
    const bytes = num(value);
    if (bytes !== undefined) files[name] = bytes;
  }
  const dumps = rec(s.minidumps);
  const dumpCount = num(dumps.count);
  return defined({
    systemFiles: files,
    memoryDumpBytes: num(s.memoryDumpBytes),
    minidumps:
      dumpCount === undefined
        ? undefined
        : (defined({ count: dumpCount, latest: str(dumps.latest) }) as {
            count: number;
            latest?: string;
          }),
    windowsOldPresent: bool(s.windowsOldPresent),
    physicalDisks: physical,
  }) as WindowsStorageInfo;
}

export interface ThermalZone {
  zone: string;
  celsius: number;
  passiveLimitPercent?: number;
  throttleReasons?: number;
}

export interface WindowsPowerInfo {
  activePlan?: string;
  fastStartup?: boolean;
  hibernateEnabled?: boolean;
  thermalZones: ThermalZone[];
  /** Null when powercfg /requests was not readable (it needs administrator). */
  requests: PowerRequest[] | null;
  requestsReason?: string;
}

export function normalizeWindowsPower(raw: unknown): WindowsPowerInfo {
  const p = rec(raw);
  const lines = Array.isArray(p.requestsLines)
    ? p.requestsLines.filter((line): line is string => typeof line === "string")
    : undefined;
  const exit = num(p.requestsExitCode);
  let requests: PowerRequest[] | null = null;
  let requestsReason: string | undefined;
  if (lines === undefined) requestsReason = "powercfg /requests did not run";
  else if (exit !== 0) requestsReason = "powercfg /requests requires an elevated shell";
  else requests = parsePowerRequests(lines);
  return defined({
    activePlan: str(p.activePlan),
    fastStartup: flag(p.fastStartup),
    hibernateEnabled: flag(p.hibernateEnabled),
    thermalZones: list(p.thermalZones).flatMap((entry) => {
      const t = rec(entry);
      const kelvin = num(t.temperatureKelvin);
      // A zero reading means the zone exposes no sensor value.
      if (kelvin === undefined || kelvin <= 0) return [];
      return [
        defined({
          zone: str(t.zone) ?? "unknown",
          celsius: Math.round((kelvin - 273.15) * 10) / 10,
          passiveLimitPercent: num(t.passiveLimitPercent),
          throttleReasons: num(t.throttleReasons),
        }) as ThermalZone,
      ];
    }),
    requests,
    requestsReason,
  }) as WindowsPowerInfo;
}

export interface StartupEntry {
  location: string;
  name: string;
  executable: string;
  enabled: boolean;
}

export interface WindowsStartupInfo {
  entries: StartupEntry[];
  enabledCount: number;
  scheduledTasks?: {
    total: number;
    thirdParty: number;
    thirdPartyEnabled: number;
    names: string[];
  };
}

export function normalizeWindowsStartup(raw: unknown): WindowsStartupInfo {
  const s = rec(raw);
  const disabled = new Set(
    list(s.disabledNames)
      .map(str)
      .filter((v): v is string => v !== undefined),
  );
  const entries: StartupEntry[] = list(s.entries).map((entry) => {
    const e = rec(entry);
    const name = str(e.name) ?? "unknown";
    const location = str(e.location) ?? "unknown";
    return {
      location: location
        .replace(/^(HKLM|HKCU):\\.*\\(Run(?:Once)?)$/i, "$1 $2")
        .replace(/WOW6432Node/i, ""),
      name,
      executable: executableName(str(e.command) ?? name),
      enabled: !disabled.has(name),
    };
  });
  const tasks = rec(s.scheduledTasks);
  const total = num(tasks.total);
  return defined({
    entries,
    enabledCount: entries.filter((entry) => entry.enabled).length,
    scheduledTasks:
      total === undefined
        ? undefined
        : {
            total,
            thirdParty: num(tasks.thirdParty) ?? 0,
            thirdPartyEnabled: num(tasks.thirdPartyEnabled) ?? 0,
            names: list(tasks.names)
              .map(str)
              .filter((v): v is string => v !== undefined),
          },
  }) as WindowsStartupInfo;
}

export interface ServiceIssue {
  name: string;
  displayName?: string;
  state?: string;
  exitCode?: number;
  serviceExitCode?: number;
  delayed?: boolean;
}

export interface WindowsServicesInfo {
  total?: number;
  running?: number;
  automatic?: number;
  automaticNotRunning: ServiceIssue[];
}

export function normalizeWindowsServices(raw: unknown): WindowsServicesInfo {
  const s = rec(raw);
  return defined({
    total: num(s.total),
    running: num(s.running),
    automatic: num(s.automatic),
    automaticNotRunning: list(s.automaticNotRunning).map((entry) => {
      const v = rec(entry);
      return defined({
        name: str(v.name) ?? "unknown",
        displayName: str(v.displayName),
        state: str(v.state),
        exitCode: num(v.exitCode),
        serviceExitCode: num(v.serviceExitCode),
        delayed: bool(v.delayed),
      }) as ServiceIssue;
    }),
  }) as WindowsServicesInfo;
}

export interface WindowsUpdatesInfo {
  /** Servicing stack or Windows Update says a restart is required. */
  rebootPending: boolean;
  rebootSignals: string[];
  /** PendingFileRenameOperations entries: many installers leave these behind,
   * so they are reported but do not by themselves mean a reboot is pending. */
  pendingFileRenames: number;
  hotfixCount?: number;
  latestHotfixDate?: string;
  latestHotfixId?: string;
  updateServiceStartType?: string;
  pausedUntil?: string;
}

export function normalizeWindowsUpdates(raw: unknown): WindowsUpdatesInfo {
  const u = rec(raw);
  const signals: string[] = [];
  if (u.rebootPendingCbs === true) signals.push("Component Based Servicing RebootPending");
  if (u.rebootRequiredWu === true) signals.push("Windows Update RebootRequired");
  return defined({
    rebootPending: signals.length > 0,
    rebootSignals: signals,
    pendingFileRenames: num(u.pendingFileRenames) ?? 0,
    hotfixCount: num(u.hotfixCount),
    latestHotfixDate: str(u.latestHotfixDate),
    latestHotfixId: str(u.latestHotfixId),
    updateServiceStartType: str(u.updateServiceStartType),
    pausedUntil: str(u.pausedUntil),
  }) as WindowsUpdatesInfo;
}

export interface AntivirusProduct {
  name: string;
  /** Decoded from the undocumented-but-stable SecurityCenter2 productState bits. */
  enabled: boolean;
  upToDate: boolean;
}

/** SecurityCenter2 productState is three bytes 0xTTSSDD: TT product type,
 * SS scanner state (bit 0x10 set means on), DD definitions (0x00 up to date,
 * 0x10 out of date). Not formally documented; widely relied upon. */
export function decodeProductState(state: number): { enabled: boolean; upToDate: boolean } {
  const scanner = (state >> 8) & 0xff;
  const definitions = state & 0xff;
  return { enabled: (scanner & 0x10) !== 0, upToDate: definitions === 0 };
}

export interface WindowsSecurityInfo {
  defender?: {
    serviceEnabled?: boolean;
    antivirusEnabled?: boolean;
    realTimeProtectionEnabled?: boolean;
    signatureAgeDays?: number;
    quickScanAgeDays?: number;
    tamperProtected?: boolean;
    runningMode?: string;
  };
  antivirusProducts: AntivirusProduct[];
  firewallProfiles: { profile: string; enabled?: boolean }[];
  uacEnabled?: boolean;
  /** ConsentPromptBehaviorAdmin 0: administrators elevate without any prompt. */
  uacSilentAdminElevation?: boolean;
  secureBoot?: boolean;
  /** Shell System.Volume.BitLockerProtection: 1 on, 2 off, 3 encrypting,
   * 4 decrypting, 5 suspended, 6 locked; other values are reported raw. */
  systemDriveBitLocker?: string;
}

const BITLOCKER: Readonly<Record<number, string>> = {
  1: "on",
  2: "off",
  3: "encrypting",
  4: "decrypting",
  5: "suspended",
  6: "locked",
};

export function normalizeWindowsSecurity(raw: unknown): WindowsSecurityInfo {
  const s = rec(raw);
  const d = s.defender === null || s.defender === undefined ? undefined : rec(s.defender);
  const bl = num(s.systemDriveBitLocker);
  return defined({
    defender:
      d === undefined
        ? undefined
        : defined({
            serviceEnabled: bool(d.serviceEnabled),
            antivirusEnabled: bool(d.antivirusEnabled),
            realTimeProtectionEnabled: bool(d.realTimeProtectionEnabled),
            signatureAgeDays: num(d.signatureAgeDays),
            quickScanAgeDays: num(d.quickScanAgeDays),
            tamperProtected: bool(d.tamperProtected),
            runningMode: str(d.runningMode),
          }),
    antivirusProducts: list(s.antivirusProducts).flatMap((entry) => {
      const a = rec(entry);
      const state = num(a.productState);
      if (state === undefined) return [];
      return [{ name: str(a.name) ?? "unknown", ...decodeProductState(state) }];
    }),
    firewallProfiles: list(s.firewallProfiles).map((entry) => {
      const f = rec(entry);
      const enabled = str(f.enabled)?.toLowerCase();
      return defined({
        profile: str(f.profile) ?? "unknown",
        enabled: enabled === "true" ? true : enabled === "false" ? false : undefined,
      }) as { profile: string; enabled?: boolean };
    }),
    uacEnabled: flag(s.uacEnabled),
    uacSilentAdminElevation:
      num(s.uacConsentPromptBehaviorAdmin) === undefined
        ? undefined
        : num(s.uacConsentPromptBehaviorAdmin) === 0,
    secureBoot: flag(s.secureBoot),
    systemDriveBitLocker: bl === undefined ? undefined : (BITLOCKER[bl] ?? `code ${String(bl)}`),
  }) as WindowsSecurityInfo;
}

export interface EventCount {
  count: number;
  latest?: string;
  capped?: boolean;
}

export interface WindowsReliabilityInfo {
  windowDays: number;
  kernelPower41?: EventCount;
  unexpectedShutdown6008?: EventCount;
  bugcheck1001?: EventCount;
  /** WHEA-Logger warnings and errors; most warnings are corrected errors. */
  whea?: EventCount;
  /** WHEA-Logger errors and criticals only: uncorrected hardware errors. */
  wheaFatal?: EventCount;
  resourceExhaustion2004?: EventCount;
  diskErrors?: EventCount;
  appCrashes?: EventCount;
  appCrashTop: { app: string; count: number }[];
  appHangs?: EventCount;
  appHangTop: { app: string; count: number }[];
}

function eventCount(value: unknown): EventCount | undefined {
  if (value === null || value === undefined) return undefined;
  const e = rec(value);
  const count = num(e.count);
  if (count === undefined) return undefined;
  return defined({ count, latest: str(e.latest), capped: e.capped === true ? true : undefined });
}

function topApps(value: unknown): { app: string; count: number }[] {
  return list(value).flatMap((entry) => {
    const t = rec(entry);
    const count = num(t.count);
    const app = str(t.app);
    return count === undefined || app === undefined ? [] : [{ app, count }];
  });
}

export function normalizeWindowsReliability(raw: unknown): WindowsReliabilityInfo {
  const r = rec(raw);
  return defined({
    windowDays: num(r.windowDays) ?? 7,
    kernelPower41: eventCount(r.kernelPower41),
    unexpectedShutdown6008: eventCount(r.unexpectedShutdown6008),
    bugcheck1001: eventCount(r.bugcheck1001),
    whea: eventCount(r.whea),
    wheaFatal: eventCount(r.wheaFatal),
    resourceExhaustion2004: eventCount(r.resourceExhaustion2004),
    diskErrors: eventCount(r.diskErrors),
    appCrashes: eventCount(r.appCrashes),
    appCrashTop: topApps(r.appCrashTop),
    appHangs: eventCount(r.appHangs),
    appHangTop: topApps(r.appHangTop),
  }) as WindowsReliabilityInfo;
}

export interface ProblemDevice {
  name: string;
  pnpClass?: string;
  errorCode: number;
  present?: boolean;
}

export function normalizeWindowsDevices(raw: unknown): { problemDevices: ProblemDevice[] } {
  return {
    problemDevices: list(rec(raw).problemDevices).flatMap((entry) => {
      const d = rec(entry);
      const code = num(d.errorCode);
      if (code === undefined) return [];
      return [
        defined({
          name: str(d.name) ?? "unknown",
          pnpClass: str(d.pnpClass),
          errorCode: code,
          present: bool(d.present),
        }) as ProblemDevice,
      ];
    }),
  };
}

export interface WindowsRegistryInfo {
  profileListBakCount?: number;
  orphanProfileCount?: number;
  uninstallEntryCount?: number;
  orphanUninstallCount?: number;
  orphanUninstallNames: string[];
  imageFileDebuggers: string[];
  longPathsEnabled?: boolean;
  hiveBytes: Record<string, number>;
}

export function normalizeWindowsRegistry(raw: unknown): WindowsRegistryInfo {
  const r = rec(raw);
  const hives: Record<string, number> = {};
  for (const [name, value] of Object.entries(rec(r.hiveBytes))) {
    const bytes = num(value);
    if (bytes !== undefined) hives[name] = bytes;
  }
  const strings = (value: unknown) =>
    list(value)
      .map(str)
      .filter((v): v is string => v !== undefined);
  return defined({
    profileListBakCount: num(r.profileListBakCount),
    orphanProfileCount: num(r.orphanProfileCount),
    uninstallEntryCount: num(r.uninstallEntryCount),
    orphanUninstallCount: num(r.orphanUninstallCount),
    orphanUninstallNames: strings(r.orphanUninstallNames),
    imageFileDebuggers: strings(r.imageFileDebuggers),
    longPathsEnabled: flag(r.longPathsEnabled),
    hiveBytes: hives,
  }) as WindowsRegistryInfo;
}

export interface WslDistribution {
  name: string;
  version?: number;
  isDefault?: boolean;
  vhdPath?: string;
  vhdBytes?: number;
  sparse?: boolean;
}

export interface WindowsWslInfo {
  distributions: WslDistribution[];
  /** Allowlisted `.wslconfig` keys as `section.key`; null when the file is absent. */
  wslconfig: Record<string, string> | null;
}

export function normalizeWindowsWsl(raw: unknown): WindowsWslInfo {
  const w = rec(raw);
  const text = str(w.wslconfig);
  return {
    distributions: list(w.distributions).map((entry) => {
      const d = rec(entry);
      return defined({
        name: str(d.name) ?? "unknown",
        version: num(d.version),
        isDefault: bool(d.isDefault),
        vhdPath: str(d.vhdPath),
        vhdBytes: num(d.vhdBytes),
        sparse: bool(d.sparse),
      }) as WslDistribution;
    }),
    wslconfig: text === undefined ? null : parseWslConfig(text),
  };
}
