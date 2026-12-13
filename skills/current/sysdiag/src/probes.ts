import type { CommandResult, ProbeCost, ProbeResult, ProbeStatus } from "./domain.ts";
import { WINDOWS_HOST_PREFIX } from "./domain.ts";

import * as os from "node:os";
import { readFile, readdir, stat } from "node:fs/promises";
import { runCommand } from "./runner.ts";
import {
  requestWindowsSections,
  resolveWindowsHost,
  WindowsUnavailable,
  wslInteropAvailable,
  type SectionResult,
  type WindowsBatch,
  type WindowsHostInfo,
  type WindowsSection,
} from "./windows.ts";
import {
  normalizePagefile,
  normalizeWindowsBattery,
  normalizeWindowsCpu,
  normalizeWindowsDevices,
  normalizeWindowsDisks,
  normalizeWindowsMemory,
  normalizeWindowsNetwork,
  normalizeWindowsPower,
  normalizeWindowsProcesses,
  normalizeWindowsRegistry,
  normalizeWindowsReliability,
  normalizeWindowsSecurity,
  normalizeWindowsServices,
  normalizeWindowsStartup,
  normalizeWindowsStorage,
  normalizeWindowsSystem,
  normalizeWindowsUpdates,
  normalizeWindowsWsl,
  type WindowsIdentity,
} from "./windows-probes.ts";
import { depthOneSizes } from "./walk.ts";

export interface CommandOutput {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  timeoutMs: number,
  /** Written to stdin; only the Windows PowerShell batch uses it. */
  input?: string,
) => Promise<CommandOutput>;

export interface ProbeContext {
  /** Override these in the runner and in deterministic parser tests. */
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  maxItems?: number;
  runCommand?: CommandRunner;
  readText?: (path: string, maxBytes?: number) => Promise<string>;
  pathExists?: (path: string) => Promise<boolean>;
  now?: () => number;
  /** Pin the Windows PowerShell host (WSL interop or tests) instead of
   * resolving it from the current platform. */
  windowsHost?: WindowsHostInfo;
}

export interface ResolvedProbeContext extends ProbeContext {
  platform: NodeJS.Platform;
  timeoutMs: number;
  maxItems: number;
  now: () => number;
}

export interface SystemInfo {
  platform: NodeJS.Platform;
  arch: string;
  kernel: string;
  hostname: string;
  runtime: "bun";
  runtimeVersion: string;
  osVersion?: string;
  distribution?: string;
  /** os-release ID: the lowercase machine token ("nixos", "arch", "debian",
   * "ubuntu", "fedora"). Distro families differ in package management, service
   * layout, and log locations; PRETTY_NAME alone is not parseable. */
  distributionId?: string;
  /** os-release ID_LIKE: the family token ("debian" for Ubuntu), when declared. */
  distributionLike?: string;
  /** Init system in charge of services and logs: "launchd" on Darwin; the
   * /proc/1/comm name on Linux ("systemd", "init", "runit", "openrc-init",
   * "busybox", ...). Determines whether journalctl, systemctl, or plain
   * /var/log files are the correct inspection path. */
  initSystem?: string;
  /** A /nix/store exists: packages and services can live outside FHS paths, so
   * path-based ownership heuristics are unreliable on this host. */
  nixStorePresent?: boolean;
  /** Declaratively managed system: "nixos" (os-release ID or /etc/NIXOS) or
   * "nix-darwin" (/run/current-system on Darwin). On these hosts the running
   * configuration is rebuilt, not edited in place. */
  systemManager?: "nixos" | "nix-darwin";
  uptimeSeconds: number;
  /** Windows identity, servicing level, and boot semantics (win32 only). */
  windows?: WindowsIdentity;
  /** Present when this Linux runs inside WSL; `interop` means the Windows host
   * is reachable and the report includes windows-host probes. */
  wsl?: { version: 1 | 2; distribution?: string; interop: boolean };
}

export interface CpuLoadInfo {
  logicalCpus: number;
  physicalCpus?: number;
  /** Empty on Windows: it has no load average. */
  loadAverage: readonly number[];
  loadSource: string;
  processorName?: string;
  /** Windows: threads ready but waiting for a CPU, one instantaneous sample. */
  processorQueueLength?: number;
  /** Windows Win32_Processor LoadPercentage: one instantaneous sample. */
  loadPercentSample?: number;
  currentMHz?: number;
  maxMHz?: number;
  threadCount?: number;
}

export interface MemoryInfo {
  totalBytes: number;
  freeBytes: number;
  availableBytes?: number;
  swapTotalBytes?: number;
  swapUsedBytes?: number;
  swapFreeBytes?: number;
  /** kern.memorystatus_level on Darwin: percent of memory the memory-pressure
   * subsystem considers free. This is the honest pressure signal; freeBytes is not. */
  pressureFreePercent?: number;
  pageSizeBytes?: number;
  /** Current bytes of RAM occupied by the compressor (vm_stat "Pages occupied
   * by compressor" times page size). Real memory held in compressed form now. */
  compressorBytes?: number;
  /** Cumulative compression operations since boot (vm_stat "Compressions"). */
  compressionsCumulative?: number;
  pageoutsCumulative?: number;
  swapoutsCumulative?: number;
  /** Windows commit limit (RAM + paging files) and current commit charge.
   * Commit charge reaching the limit makes allocations fail. */
  commitLimitBytes?: number;
  committedBytes?: number;
  cacheBytes?: number;
  standbyBytes?: number;
  modifiedPageListBytes?: number;
  poolNonpagedBytes?: number;
  poolPagedBytes?: number;
  /** Windows Pages/sec: hard-fault paging rate, one formatted sample. */
  hardFaultsPerSecSample?: number;
  source: string;
}

export interface ProcessInfo {
  pid: number;
  /** Numeric effective uid. A number, never a user name: zero is root/system. */
  userId?: number;
  parentPid?: number;
  cpuPercent?: number;
  memoryPercent?: number;
  residentBytes?: number;
  state?: string;
  elapsed?: string;
  elapsedSeconds?: number;
  /** Windows session: 0 holds services and system processes. */
  sessionId?: number;
  /** Windows private commit bytes. */
  privateBytes?: number;
  handles?: number;
  threads?: number;
  command: string;
}

export interface ProcessGroup {
  /** First `.app` bundle name without the suffix, or the executable basename. */
  key: string;
  processCount: number;
  totalResidentBytes: number;
  /** Sum of per-process lifetime-average CPU percentages. */
  totalCpuPercent: number;
  maxResidentBytes: number;
}

export interface ProcessSnapshot {
  totalCount: number;
  /** ps %CPU is a lifetime average per process, not a current sample. Long-lived
   * processes with high values are sustained consumers; short-lived ones are noise. */
  cpuSemantic: "lifetime-average";
  topByCpu: readonly ProcessInfo[];
  topByMemory: readonly ProcessInfo[];
  groups: readonly ProcessGroup[];
}

export interface DiskUsageEntry {
  path: string;
  bytes: number;
}

export interface DiskUsageScan {
  root: string;
  complete: boolean;
  entries: readonly DiskUsageEntry[];
}

export interface DiskUsageInfo {
  scans: readonly DiskUsageScan[];
  note: string;
}

export interface StorageVolume {
  filesystem: string;
  mount: string;
  capacityBytes?: number;
  usedBytes?: number;
  availableBytes?: number;
  usedPercent?: number;
  /** Windows: this volume is %SystemDrive%. */
  system?: boolean;
  removable?: boolean;
}

export interface InterfaceInfo {
  name: string;
  up?: boolean;
  mtu?: number;
  speedMbps?: number;
  status?: string;
  virtual?: boolean;
  description?: string;
  addresses: number;
  families: readonly string[];
}

export interface BatteryInfo {
  name?: string;
  status?: string;
  percent?: number;
  cycleCount?: number;
  energyNowUWh?: number;
  energyFullUWh?: number;
  chargeNowUAh?: number;
  chargeFullUAh?: number;
  designCapacityMWh?: number;
  fullChargeCapacityMWh?: number;
  source: string;
}

export interface PowerAssertion {
  pid: number;
  process: string;
  type: string;
  name: string;
}

export interface PowerAssertionsInfo {
  preventSystemSleep?: boolean;
  preventUserIdleSystemSleep?: boolean;
  preventUserIdleDisplaySleep?: boolean;
  assertions: readonly PowerAssertion[];
  totalCount: number;
  source: string;
}

const DEFAULT_TIMEOUT = 1500;
const DEFAULT_MAX_ITEMS = 64;
const MAX_OUTPUT_BYTES = 256 * 1024;
const TERMINATION_GRACE_MS = 100;

const CONTROLLED_ENV: Record<string, string> = {
  PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  LC_ALL: "C",
  LANG: "C",
};

// NixOS has no /bin or /usr/bin tools; its system profile is the root-owned
// equivalent, so it is an absolute, non-PATH candidate like the FHS paths.
const NIXOS_SYSTEM_BIN = "/run/current-system/sw/bin";

const COMMAND_PATHS: Readonly<Record<string, readonly string[]>> = {
  sysctl: ["/usr/sbin/sysctl", "/sbin/sysctl"],
  ps: ["/bin/ps", "/usr/bin/ps", `${NIXOS_SYSTEM_BIN}/ps`],
  df: ["/bin/df", "/usr/bin/df", `${NIXOS_SYSTEM_BIN}/df`],
  pmset: ["/usr/bin/pmset"],
  vm_stat: ["/usr/bin/vm_stat"],
  du: ["/usr/bin/du", "/bin/du", `${NIXOS_SYSTEM_BIN}/du`],
};

class Unavailable extends Error {}

function contextOf(context?: ProbeContext): ResolvedProbeContext {
  return {
    ...context,
    timeoutMs: context?.timeoutMs ?? DEFAULT_TIMEOUT,
    maxItems: context?.maxItems ?? DEFAULT_MAX_ITEMS,
    platform: context?.platform ?? os.platform(),
    now: context?.now ?? (() => performance.now()),
  };
}

function result<T>(
  probeId: string,
  cost: ProbeCost,
  started: number,
  status: ProbeStatus,
  data: T | undefined,
  reason?: string,
  source?: string,
): ProbeResult<T> {
  return {
    probeId,
    status,
    reason: reason ?? null,
    durationMs: Math.max(0, Math.round(performance.now() - started)),
    cost,
    active: false,
    source: source ?? "unknown",
    ...(data === undefined ? {} : { data }),
  };
}

async function probe<T>(
  probeId: string,
  cost: ProbeCost,
  context: ProbeContext | undefined,
  body: (
    ctx: ResolvedProbeContext,
  ) => Promise<{ status: ProbeStatus; data?: T; reason?: string; source?: string }>,
): Promise<ProbeResult<T>> {
  const started = performance.now();
  const ctx = contextOf(context);
  try {
    const value = await body(ctx);
    return result(probeId, cost, started, value.status, value.data, value.reason, value.source);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "collection failed";
    return result<T>(probeId, cost, started, "error", undefined, reason);
  }
}

async function defaultReadText(path: string, maxBytes = MAX_OUTPUT_BYTES): Promise<string> {
  const value = await readFile(path, "utf8");
  return value.length > maxBytes ? value.slice(0, maxBytes) : value;
}

async function readText(
  ctx: ResolvedProbeContext,
  path: string,
  maxBytes = MAX_OUTPUT_BYTES,
): Promise<string> {
  return (ctx.readText ?? defaultReadText)(path, maxBytes);
}

async function consume(stream: ReadableStream<Uint8Array> | null): Promise<string> {
  if (stream === null) return "";
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      if (size >= MAX_OUTPUT_BYTES) {
        await reader.cancel();
        break;
      }
      const next = await reader.read();
      if (next.done) break;
      const remaining = MAX_OUTPUT_BYTES - size;
      const chunk = next.value.length > remaining ? next.value.subarray(0, remaining) : next.value;
      chunks.push(chunk);
      size += chunk.length;
      if (chunk.length < next.value.length) {
        await reader.cancel();
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(all);
}

export async function resolveExecutable(command: string): Promise<string> {
  const candidates = COMMAND_PATHS[command];
  if (candidates === undefined) throw new Unavailable(`command not available: ${command}`);
  for (const candidate of candidates) {
    if (await Bun.file(candidate).exists()) return candidate;
  }
  throw new Unavailable(`command not available: ${command}`);
}

async function terminate(
  process: Bun.Subprocess,
  output: Promise<[string, string]>,
): Promise<void> {
  const exited = process.exited;
  process.kill("SIGTERM");
  const exitedAfterTerm = await Promise.race([
    exited.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), TERMINATION_GRACE_MS)),
  ]);
  if (!exitedAfterTerm) process.kill("SIGKILL");
  await exited;
  await output;
}

async function defaultRunCommand(
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<CommandOutput> {
  const executable = await resolveExecutable(command);
  const process = Bun.spawn([executable, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: CONTROLLED_ENV,
  });
  const timeout = Promise.withResolvers<true>();
  const timer = setTimeout(() => timeout.resolve(true), timeoutMs);
  const output = Promise.all([consume(process.stdout), consume(process.stderr)]);
  const exited = process.exited;
  try {
    const finished = await Promise.race([
      Promise.all([output, exited]).then(([streams, exitCode]) => ({
        streams,
        exitCode,
        timedOut: false as const,
      })),
      timeout.promise.then(() => ({ timedOut: true as const })),
    ]);
    if (finished.timedOut) {
      await terminate(process, output);
      throw new Error(`command timed out: ${command}`);
    }
    return {
      stdout: finished.streams[0],
      stderr: finished.streams[1],
      exitCode: finished.exitCode,
    };
  } finally {
    clearTimeout(timer);
  }
}
async function command(
  ctx: ResolvedProbeContext,
  name: string,
  args: readonly string[],
): Promise<CommandOutput> {
  const run = ctx.runCommand ?? defaultRunCommand;
  const output = await run(name, args, ctx.timeoutMs);
  if (output.exitCode !== 0) {
    const detail = output.stderr.trim().split("\n")[0];
    throw new Error(
      detail ? `${name} exited ${output.exitCode}: ${detail}` : `${name} exited ${output.exitCode}`,
    );
  }
  return output;
}

async function darwinSysctl(ctx: ResolvedProbeContext, key: string): Promise<string> {
  return (await command(ctx, "sysctl", ["-n", key])).stdout.trim();
}

function parseKeyValues(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const index = line.indexOf("=");
    if (index > 0) values[line.slice(0, index)] = line.slice(index + 1).replace(/^"|"$/g, "");
  }
  return values;
}

function number(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function bytesFromKiB(value: string | undefined): number | undefined {
  const parsed = number(value);
  return parsed === undefined ? undefined : parsed * 1024;
}

async function defaultPathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function exists(ctx: ResolvedProbeContext, path: string): Promise<boolean> {
  return (ctx.pathExists ?? defaultPathExists)(path);
}

// --- Windows dispatch ----------------------------------------------------------

type ProbeBody<T> = { status: ProbeStatus; data?: T; reason?: string; source?: string };

/** Run Windows sections through the shared batch. The first section is the
 * probe's primary source: its failure is an error; a secondary section failing
 * or a sub-source needing administrator rights makes the result limited. */
async function windowsBody<T>(
  ctx: ResolvedProbeContext,
  sections: readonly [WindowsSection, ...WindowsSection[]],
  build: (batch: WindowsBatch) => T,
  source: string,
): Promise<ProbeBody<T>> {
  let batch: WindowsBatch;
  try {
    batch = await requestWindowsSections(
      {
        platform: ctx.platform,
        ...(ctx.runCommand === undefined ? {} : { runCommand: ctx.runCommand }),
        ...(ctx.windowsHost === undefined ? {} : { windowsHost: ctx.windowsHost }),
      },
      sections,
    );
  } catch (error) {
    if (error instanceof WindowsUnavailable)
      return { status: "skipped", reason: error.message, source };
    throw error;
  }
  const shell = /pwsh/i.test(batch.shell) ? "pwsh" : "powershell";
  const via = `${source} via ${shell} ${batch.meta.psVersion ?? ""} (${batch.via})`.replace(
    "  ",
    " ",
  );
  const describe = (name: WindowsSection, result: SectionResult | undefined) =>
    `${name}: ${result?.error ?? "missing from batch output"}`;
  const primary = batch.sections[sections[0]];
  if (primary?.ok !== true)
    return { status: "error", reason: describe(sections[0], primary), source: via };
  const missing: string[] = [];
  for (const name of sections) {
    const result = batch.sections[name];
    if (result?.ok !== true) missing.push(describe(name, result));
    for (const sub of result?.missing ?? []) missing.push(sub);
  }
  return {
    status: missing.length > 0 ? "limited" : "ok",
    data: build(batch),
    ...(missing.length > 0
      ? {
          reason: `unavailable sub-sources (administrator-only or absent): ${missing.join(", ")}`,
        }
      : {}),
    source: via,
  };
}

function sectionData(batch: WindowsBatch, name: WindowsSection): unknown {
  const result = batch.sections[name];
  return result?.ok === true ? result.data : undefined;
}

export async function collectSystem(context?: ProbeContext): Promise<ProbeResult<SystemInfo>> {
  return probe("system", "low", context, async (ctx) => {
    const platform = ctx.platform;
    let osVersion: string | undefined;
    let distribution: string | undefined;
    let distributionId: string | undefined;
    let distributionLike: string | undefined;
    let initSystem: string | undefined;
    let systemManager: SystemInfo["systemManager"];
    let wsl: SystemInfo["wsl"];
    const missing: string[] = [];
    if (platform === "win32") {
      return windowsBody(
        ctx,
        ["os"],
        (batch) =>
          normalizeWindowsSystem(sectionData(batch, "os"), batch.meta, batch.via, Bun.version),
        "Win32_OperatingSystem + registry",
      );
    }
    if (platform === "darwin") {
      initSystem = "launchd";
      try {
        osVersion = await darwinSysctl(ctx, "kern.osproductversion");
      } catch {
        missing.push("kern.osproductversion");
      }
      if (await exists(ctx, "/run/current-system")) systemManager = "nix-darwin";
    } else if (platform === "linux") {
      let releaseId: string | undefined;
      try {
        const release = parseKeyValues(await readText(ctx, "/etc/os-release", 32 * 1024));
        distribution = release.PRETTY_NAME ?? release.NAME;
        osVersion = release.VERSION_ID;
        distributionId = release.ID;
        // ID_LIKE is empty on NixOS and space-separated elsewhere; empty is noise.
        distributionLike =
          release.ID_LIKE !== undefined && release.ID_LIKE.trim().length > 0
            ? release.ID_LIKE
            : undefined;
        releaseId = release.ID;
      } catch {
        missing.push("/etc/os-release");
      }
      try {
        const pid1 = (await readText(ctx, "/proc/1/comm", 256)).trim();
        if (pid1.length > 0) initSystem = pid1;
      } catch {
        missing.push("/proc/1/comm");
      }
      try {
        // WSL1 kernels say "Microsoft"; WSL2 kernels "microsoft-standard-WSL2".
        const release = (await readText(ctx, "/proc/sys/kernel/osrelease", 256)).trim();
        if (/microsoft/i.test(release)) {
          const distribution = process.env.WSL_DISTRO_NAME;
          wsl = {
            version: /microsoft-standard|wsl2/i.test(release) ? 2 : 1,
            ...(distribution === undefined || distribution.length === 0 ? {} : { distribution }),
            interop: await wslInteropAvailable(),
          };
        }
      } catch {
        // Not every kernel exposes osrelease through procfs.
      }
      if (
        releaseId === "nixos" ||
        (await exists(ctx, "/etc/NIXOS")) ||
        (await exists(ctx, "/run/current-system"))
      )
        systemManager = "nixos";
    }
    const nixStorePresent = await exists(ctx, "/nix/store");
    const data: SystemInfo = {
      platform,
      arch: os.arch(),
      kernel: os.release(),
      hostname: "redacted",
      runtime: "bun",
      runtimeVersion: Bun.version,
      ...(osVersion === undefined ? {} : { osVersion }),
      ...(distribution === undefined ? {} : { distribution }),
      ...(distributionId === undefined ? {} : { distributionId }),
      ...(distributionLike === undefined ? {} : { distributionLike }),
      ...(initSystem === undefined ? {} : { initSystem }),
      ...(nixStorePresent ? { nixStorePresent } : {}),
      ...(systemManager === undefined ? {} : { systemManager }),
      ...(wsl === undefined ? {} : { wsl }),
      uptimeSeconds: os.uptime(),
    };
    return {
      status:
        osVersion === undefined && (platform === "darwin" || platform === "linux")
          ? "limited"
          : "ok",
      data,
      reason:
        osVersion === undefined && (platform === "darwin" || platform === "linux")
          ? `platform version source unavailable; runtime kernel data reported (missing: ${missing.join(", ") || "none"})`
          : undefined,
      source:
        platform === "darwin"
          ? "node:os + sysctl + /run/current-system"
          : platform === "linux"
            ? "node:os + /etc/os-release + /proc/1/comm"
            : "node:os",
    };
  });
}

export async function collectCpuLoad(context?: ProbeContext): Promise<ProbeResult<CpuLoadInfo>> {
  return probe("cpu.load", "low", context, async (ctx) => {
    if (ctx.platform === "win32")
      return windowsBody(
        ctx,
        ["cpu"],
        (batch) => normalizeWindowsCpu(sectionData(batch, "cpu")),
        "Win32_Processor + PerfOS_System",
      );
    const cpus = os.cpus();
    const loads = os.loadavg();
    let physicalCpus: number | undefined;
    let source = "node:os";
    if (ctx.platform === "darwin") {
      try {
        physicalCpus = number(await darwinSysctl(ctx, "hw.physicalcpu"));
        source = "node:os + sysctl";
      } catch {
        return {
          status: "limited",
          data: { logicalCpus: cpus.length, loadAverage: loads, loadSource: source },
          reason: "physical CPU count unavailable",
          source,
        };
      }
    } else if (ctx.platform === "linux") {
      try {
        const loadavg = (await readText(ctx, "/proc/loadavg", 4096)).trim().split(/\s+/);
        const parsed = loadavg.slice(0, 3).map(Number).filter(Number.isFinite);
        if (parsed.length === 3) {
          source = "node:os + /proc/loadavg";
          return {
            status: "ok",
            data: { logicalCpus: cpus.length, loadAverage: parsed, loadSource: source },
            source,
          };
        }
      } catch {
        return {
          status: "limited",
          data: { logicalCpus: cpus.length, loadAverage: loads, loadSource: source },
          reason: "Linux load source unavailable",
          source,
        };
      }
    }
    return {
      status: physicalCpus === undefined ? "limited" : "ok",
      data: {
        logicalCpus: cpus.length,
        ...(physicalCpus === undefined ? {} : { physicalCpus }),
        loadAverage: loads,
        loadSource: source,
      },
      reason: physicalCpus === undefined ? "physical CPU count unavailable" : undefined,
      source,
    };
  });
}

const SWAP_SIZE_UNITS: Readonly<Record<string, number>> = {
  K: 1024,
  M: 1024 ** 2,
  G: 1024 ** 3,
  T: 1024 ** 4,
};

function swapSizeBytes(value: string | undefined, unit: string | undefined): number | undefined {
  const parsed = number(value);
  const multiplier = unit === undefined ? undefined : SWAP_SIZE_UNITS[unit];
  if (parsed === undefined || multiplier === undefined) return undefined;
  return Math.round(parsed * multiplier);
}

/** Parse `total = 2048.00M  used = 425.75M  free = 1622.25M  (encrypted)`. */
export function parseSwapusage(text: string): {
  totalBytes?: number;
  usedBytes?: number;
  freeBytes?: number;
} {
  const match =
    /total\s*=\s*([\d.]+)([KMGT])\s+used\s*=\s*([\d.]+)([KMGT])\s+free\s*=\s*([\d.]+)([KMGT])/.exec(
      text,
    );
  if (match === null) return {};
  const totalBytes = swapSizeBytes(match[1], match[2]);
  const usedBytes = swapSizeBytes(match[3], match[4]);
  const freeBytes = swapSizeBytes(match[5], match[6]);
  return {
    ...(totalBytes === undefined ? {} : { totalBytes }),
    ...(usedBytes === undefined ? {} : { usedBytes }),
    ...(freeBytes === undefined ? {} : { freeBytes }),
  };
}

/** Parse vm_stat counters, converting pages with the header's own page size.
 * Counter values are cumulative since boot; occupancy rows are current. */
export function parseVmStat(text: string): {
  pageSizeBytes?: number;
  counters: Record<string, number>;
} {
  const pageSize = number(/page size of (\d+) bytes/.exec(text)?.[1]);
  const counters: Record<string, number> = {};
  for (const line of text.split("\n")) {
    const match = /^([^:]+):\s+(\d+)\.?\s*$/.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) {
      const key = match[1].trim().toLowerCase().replace(/\s+/g, " ");
      const value = Number(match[2]);
      if (Number.isFinite(value)) counters[key] = value;
    }
  }
  return {
    ...(pageSize === undefined ? {} : { pageSizeBytes: pageSize }),
    counters,
  };
}

export async function collectMemory(context?: ProbeContext): Promise<ProbeResult<MemoryInfo>> {
  return probe("memory", "low", context, async (ctx) => {
    if (ctx.platform === "win32")
      return windowsBody(
        ctx,
        ["memory"],
        (batch) => normalizeWindowsMemory(sectionData(batch, "memory")),
        "Win32_OperatingSystem + PerfOS_Memory",
      );
    const totalBytes = os.totalmem();
    const freeBytes = os.freemem();
    let source = "node:os";
    if (ctx.platform === "linux") {
      try {
        const fields = parseMeminfo(await readText(ctx, "/proc/meminfo"));
        const availableBytes = bytesFromKiB(fields.MemAvailable);
        const swapTotalBytes = bytesFromKiB(fields.SwapTotal);
        const swapFreeBytes = bytesFromKiB(fields.SwapFree);
        const swapUsedBytes =
          swapTotalBytes !== undefined && swapFreeBytes !== undefined
            ? swapTotalBytes - swapFreeBytes
            : undefined;
        source = "node:os + /proc/meminfo";
        return {
          status: availableBytes === undefined ? "limited" : "ok",
          data: {
            totalBytes,
            freeBytes,
            ...(availableBytes === undefined ? {} : { availableBytes }),
            ...(swapTotalBytes === undefined ? {} : { swapTotalBytes }),
            ...(swapUsedBytes === undefined ? {} : { swapUsedBytes }),
            ...(swapFreeBytes === undefined ? {} : { swapFreeBytes }),
            source,
          },
          reason: availableBytes === undefined ? "MemAvailable is not exposed" : undefined,
          source,
        };
      } catch {
        return {
          status: "limited",
          data: { totalBytes, freeBytes, source },
          reason: "Linux memory source unavailable",
          source,
        };
      }
    }
    if (ctx.platform === "darwin") {
      const missing: string[] = [];
      const [memsizeResult, swapResult, pressureResult, vmStatResult] = await Promise.all([
        darwinSysctl(ctx, "hw.memsize").then(
          (value) => number(value),
          () => undefined,
        ),
        darwinSysctl(ctx, "vm.swapusage").then(
          (value) => parseSwapusage(value),
          () => undefined,
        ),
        darwinSysctl(ctx, "kern.memorystatus_level").then(
          (value) => number(value),
          () => undefined,
        ),
        command(ctx, "vm_stat", []).then(
          (output) => parseVmStat(output.stdout),
          () => undefined,
        ),
      ]);
      if (memsizeResult === undefined) missing.push("hw.memsize");
      if (swapResult === undefined) missing.push("vm.swapusage");
      if (pressureResult === undefined) missing.push("kern.memorystatus_level");
      if (vmStatResult === undefined) missing.push("vm_stat");
      source =
        missing.length === 0 ? "node:os + sysctl + vm_stat" : "node:os + partial platform sources";
      const swap = swapResult ?? {};
      // Zabbix/psutil cross-platform formula: available = inactive + free
      // pages, converted with the vm_stat header page size. This makes the
      // Darwin memory shape symmetric with Linux MemAvailable.
      const inactivePages = vmStatResult?.counters["pages inactive"];
      const freePages = vmStatResult?.counters["pages free"];
      const availableBytes =
        inactivePages !== undefined &&
        freePages !== undefined &&
        vmStatResult?.pageSizeBytes !== undefined
          ? (inactivePages + freePages) * vmStatResult.pageSizeBytes
          : undefined;
      const data: MemoryInfo = {
        totalBytes: memsizeResult ?? totalBytes,
        freeBytes,
        ...(availableBytes === undefined ? {} : { availableBytes }),
        ...(swap.totalBytes === undefined ? {} : { swapTotalBytes: swap.totalBytes }),
        ...(swap.usedBytes === undefined ? {} : { swapUsedBytes: swap.usedBytes }),
        ...(swap.freeBytes === undefined ? {} : { swapFreeBytes: swap.freeBytes }),
        ...(pressureResult === undefined ? {} : { pressureFreePercent: pressureResult }),
        ...(vmStatResult?.pageSizeBytes === undefined
          ? {}
          : { pageSizeBytes: vmStatResult.pageSizeBytes }),
        ...(vmStatResult?.counters["pages occupied by compressor"] === undefined ||
        vmStatResult.pageSizeBytes === undefined
          ? {}
          : {
              compressorBytes:
                vmStatResult.counters["pages occupied by compressor"] * vmStatResult.pageSizeBytes,
            }),
        ...(vmStatResult?.counters["compressions"] === undefined
          ? {}
          : { compressionsCumulative: vmStatResult.counters["compressions"] }),
        ...(vmStatResult?.counters["pageouts"] === undefined
          ? {}
          : { pageoutsCumulative: vmStatResult.counters["pageouts"] }),
        ...(vmStatResult?.counters["swapouts"] === undefined
          ? {}
          : { swapoutsCumulative: vmStatResult.counters["swapouts"] }),
        source,
      };
      return {
        status: missing.length === 0 ? "ok" : "limited",
        data,
        reason:
          missing.length === 0
            ? undefined
            : `platform memory sources incomplete: ${missing.join(", ")}`,
        source,
      };
    }
    return {
      status: "limited",
      data: { totalBytes, freeBytes, source },
      reason: "only instantaneous runtime memory totals are available",
      source,
    };
  });
}

function parseMeminfo(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = /^(\w+):\s+(\d+)/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) result[match[1]] = match[2];
  }
  return result;
}

/** Parse ps elapsed time into seconds. Accepts Darwin `etime` shapes
 * (`dd-hh:mm:ss`, `hh:mm:ss`, `mm:ss`) and Linux `etimes` plain seconds. */
export function parseElapsedSeconds(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const trimmed = text.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(trimmed);
  if (match === null) return undefined;
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3]);
  const seconds = Number(match[4]);
  if (![days, hours, minutes, seconds].every(Number.isFinite)) return undefined;
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

function parseProcessRows(text: string): ProcessInfo[] {
  const rows: ProcessInfo[] = [];
  for (const line of text.split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 8 || !/^\d+$/.test(fields[0] ?? "")) continue;
    const pid = Number(fields[0]);
    const userId = number(fields[1]);
    const parentPid = number(fields[2]);
    const cpuPercent = number(fields[3]);
    const memoryPercent = number(fields[4]);
    const residentKb = number(fields[5]);
    if (!Number.isFinite(pid)) continue;
    const elapsedSeconds = parseElapsedSeconds(fields[7]);
    rows.push({
      pid,
      ...(userId === undefined ? {} : { userId }),
      ...(parentPid === undefined ? {} : { parentPid }),
      ...(cpuPercent === undefined ? {} : { cpuPercent }),
      ...(memoryPercent === undefined ? {} : { memoryPercent }),
      ...(residentKb === undefined ? {} : { residentBytes: residentKb * 1024 }),
      ...(fields[6] === undefined ? {} : { state: fields[6] }),
      ...(fields[7] === undefined ? {} : { elapsed: fields[7] }),
      ...(elapsedSeconds === undefined ? {} : { elapsedSeconds }),
      command: fields.slice(8).join(" ") || "unknown",
    });
  }
  return rows;
}

/** Group key: the first `.app` bundle in the executable path (so helpers and
 * plugin containers inside a bundle merge into the owning app), otherwise the
 * executable basename. */
export function processGroupKey(command: string): string {
  const bundle = /([^/]+)\.app(?:\/|$)/.exec(command);
  if (bundle?.[1] !== undefined) return bundle[1];
  const base = command.split(/[\\/]/).at(-1)?.trim();
  return base === undefined || base.length === 0 ? "unknown" : base;
}

export function aggregateProcessGroups(rows: readonly ProcessInfo[]): ProcessGroup[] {
  const groups = new Map<
    string,
    {
      processCount: number;
      totalResidentBytes: number;
      totalCpuPercent: number;
      maxResidentBytes: number;
    }
  >();
  for (const row of rows) {
    const key = processGroupKey(row.command);
    const group = groups.get(key) ?? {
      processCount: 0,
      totalResidentBytes: 0,
      totalCpuPercent: 0,
      maxResidentBytes: 0,
    };
    group.processCount += 1;
    group.totalResidentBytes += row.residentBytes ?? 0;
    group.totalCpuPercent += row.cpuPercent ?? 0;
    group.maxResidentBytes = Math.max(group.maxResidentBytes, row.residentBytes ?? 0);
    groups.set(key, group);
  }
  return [...groups.entries()]
    .map(([key, group]) => ({ key, ...group }))
    .sort((a, b) => b.totalResidentBytes - a.totalResidentBytes);
}

function byCpuDesc(a: ProcessInfo, b: ProcessInfo): number {
  return (b.cpuPercent ?? 0) - (a.cpuPercent ?? 0);
}

function byMemoryDesc(a: ProcessInfo, b: ProcessInfo): number {
  return (b.residentBytes ?? 0) - (a.residentBytes ?? 0);
}

const TOP_LIST_CAP = 25;
const GROUP_CAP = 15;

export function selectProcessSnapshot(
  rows: readonly ProcessInfo[],
  cap = TOP_LIST_CAP,
): ProcessSnapshot {
  const topByCpu = [...rows].sort(byCpuDesc).slice(0, cap);
  const topByMemory = [...rows].sort(byMemoryDesc).slice(0, cap);
  const groups = aggregateProcessGroups(rows).slice(0, GROUP_CAP);
  return {
    totalCount: rows.length,
    cpuSemantic: "lifetime-average",
    topByCpu,
    topByMemory,
    groups,
  };
}

export async function collectProcesses(
  context?: ProbeContext,
): Promise<ProbeResult<ProcessSnapshot>> {
  return probe("processes", "medium", context, async (ctx) => {
    if (ctx.platform === "win32")
      return windowsBody(
        ctx,
        ["processes", "memory"],
        (batch) => {
          const memory = sectionData(batch, "memory") as { totalBytes?: unknown } | undefined;
          const total = typeof memory?.totalBytes === "number" ? memory.totalBytes : undefined;
          return normalizeWindowsProcesses(sectionData(batch, "processes"), total);
        },
        "Win32_Process",
      );
    const args =
      ctx.platform === "darwin"
        ? ["-axo", "pid=,uid=,ppid=,pcpu=,pmem=,rss=,state=,etime=,comm="]
        : ["-eo", "pid=,uid=,ppid=,pcpu=,pmem=,rss=,state=,etimes=,comm="];
    let output: CommandOutput;
    try {
      output = await command(ctx, "ps", args);
    } catch (error) {
      if (error instanceof Unavailable)
        return { status: "skipped", reason: error.message, source: "ps" };
      return {
        status: "error",
        reason: error instanceof Error ? error.message : "process listing failed",
        source: "ps",
      };
    }
    const rows = parseProcessRows(output.stdout);
    if (rows.length === 0)
      return {
        status: "limited",
        reason: "process output was empty or had an unsupported format",
        source: "ps",
      };
    const truncated = rows.length >= 4096;
    return {
      status: truncated ? "limited" : "ok",
      data: selectProcessSnapshot(rows),
      reason: truncated
        ? "process listing hit the output bound; ranking may be incomplete"
        : undefined,
      source: "ps",
    };
  });
}

function parseDf(text: string, maxItems: number): StorageVolume[] {
  const rows: StorageVolume[] = [];
  for (const line of text.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 6) continue;
    const mount = fields.at(-1);
    const percentText = fields.at(-2)?.replace("%", "");
    const available = number(fields.at(-3));
    const used = number(fields.at(-4));
    const blocks = number(fields.at(-5));
    const filesystem = fields.slice(0, -5).join(" ");
    if (mount === undefined || filesystem.length === 0) continue;
    rows.push({
      filesystem,
      mount,
      ...(blocks === undefined ? {} : { capacityBytes: blocks * 1024 }),
      ...(used === undefined ? {} : { usedBytes: used * 1024 }),
      ...(available === undefined ? {} : { availableBytes: available * 1024 }),
      ...(percentText === undefined || number(percentText) === undefined
        ? {}
        : { usedPercent: number(percentText) }),
    });
    if (rows.length >= maxItems) break;
  }
  return rows;
}

export async function collectStorage(
  context?: ProbeContext,
): Promise<ProbeResult<readonly StorageVolume[]>> {
  return probe("storage", "medium", context, async (ctx) => {
    if (ctx.platform === "win32")
      return windowsBody(
        ctx,
        ["disks"],
        (batch) => normalizeWindowsDisks(sectionData(batch, "disks")).volumes,
        "Win32_LogicalDisk",
      );
    let output: CommandOutput;
    try {
      output = await command(ctx, "df", ["-Pk"]);
    } catch (error) {
      if (error instanceof Unavailable)
        return { status: "skipped", reason: error.message, source: "df" };
      return {
        status: "error",
        reason: error instanceof Error ? error.message : "storage listing failed",
        source: "df",
      };
    }
    const rows = parseDf(output.stdout, ctx.maxItems);
    if (rows.length === 0)
      return {
        status: "limited",
        data: rows,
        reason: "filesystem output was empty or had an unsupported format",
        source: "df",
      };
    return {
      status: rows.length >= ctx.maxItems ? "limited" : "ok",
      data: rows,
      reason: rows.length >= ctx.maxItems ? `capped at ${ctx.maxItems} filesystems` : undefined,
      source: "df",
    };
  });
}

export async function collectNetworkInterfaces(
  context?: ProbeContext,
): Promise<ProbeResult<readonly InterfaceInfo[]>> {
  return probe("network.interfaces", "low", context, async (ctx) => {
    if (ctx.platform === "win32")
      return windowsBody(
        ctx,
        ["network"],
        (batch) => normalizeWindowsNetwork(sectionData(batch, "network")).interfaces,
        "Get-NetAdapter",
      );
    const interfaces = os.networkInterfaces();
    const names = Object.keys(interfaces).sort();
    if (names.length === 0)
      return {
        status: "limited",
        data: [],
        reason: "no interfaces exposed by runtime",
        source: "node:os",
      };
    const values: InterfaceInfo[] = [];
    for (const name of names.slice(0, ctx.maxItems)) {
      const addresses = interfaces[name] ?? [];
      const families = [...new Set(addresses.map((address) => address.family))].sort();
      const info: InterfaceInfo = { name, addresses: addresses.length, families };
      if (ctx.platform === "linux") {
        try {
          info.up = (await readText(ctx, `/sys/class/net/${name}/operstate`, 128)).trim() === "up";
        } catch {
          // sysfs is commonly absent in containers.
        }
        try {
          const mtu = number((await readText(ctx, `/sys/class/net/${name}/mtu`, 128)).trim());
          if (mtu !== undefined) info.mtu = mtu;
        } catch {
          // Optional metadata.
        }
      }
      values.push(info);
    }
    return {
      status: names.length > values.length ? "limited" : "ok",
      data: values,
      reason: names.length > values.length ? `capped at ${ctx.maxItems} interfaces` : undefined,
      source: ctx.platform === "linux" ? "node:os + /sys/class/net" : "node:os",
    };
  });
}

function parseBatteryLine(line: string): Pick<BatteryInfo, "status" | "percent"> {
  const percent = /([0-9]+)%/.exec(line)?.[1];
  const status = /;\s*([^;]+);/.exec(line)?.[1]?.trim();
  return {
    ...(percent === undefined ? {} : { percent: Number(percent) }),
    ...(status === undefined ? {} : { status }),
  };
}

export async function collectBattery(
  context?: ProbeContext,
): Promise<ProbeResult<readonly BatteryInfo[]>> {
  return probe("battery", "low", context, async (ctx) => {
    if (ctx.platform === "darwin") {
      let output: CommandOutput;
      try {
        output = await command(ctx, "pmset", ["-g", "batt"]);
      } catch (error) {
        if (error instanceof Unavailable)
          return { status: "skipped", reason: error.message, source: "pmset" };
        return {
          status: "limited",
          reason: error instanceof Error ? error.message : "battery source unavailable",
          source: "pmset",
        };
      }
      const line = output.stdout.split("\n").find((value) => /[0-9]+%/.test(value));
      if (line === undefined)
        return { status: "skipped", reason: "no battery reported by pmset", source: "pmset" };
      return {
        status: "ok",
        data: [{ ...parseBatteryLine(line), source: "pmset" }],
        source: "pmset",
      };
    }
    if (ctx.platform === "win32") {
      const body = await windowsBody(
        ctx,
        ["battery"],
        (batch) => normalizeWindowsBattery(sectionData(batch, "battery")),
        "Win32_Battery",
      );
      if (body.data !== undefined && body.data.length === 0)
        return {
          status: "skipped",
          reason: "no battery reported by Win32_Battery",
          source: "Win32_Battery",
        };
      return body;
    }
    if (ctx.platform !== "linux")
      return {
        status: "skipped",
        reason: "battery probe is only implemented for Darwin, Linux, and Windows",
        source: "platform capability",
      };
    let entries: string[];
    try {
      entries = await readdir("/sys/class/power_supply");
    } catch {
      return {
        status: "skipped",
        reason: "power-supply sysfs is unavailable",
        source: "/sys/class/power_supply",
      };
    }
    const batteries: BatteryInfo[] = [];
    for (const name of entries.filter((entry) => entry.startsWith("BAT")).slice(0, ctx.maxItems)) {
      const base = `/sys/class/power_supply/${name}`;
      const fields: Record<string, string> = {};
      for (const field of [
        "status",
        "capacity",
        "energy_now",
        "energy_full",
        "charge_now",
        "charge_full",
        "cycle_count",
      ]) {
        try {
          fields[field] = (await readText(ctx, `${base}/${field}`, 128)).trim();
        } catch {
          /* optional field */
        }
      }
      const cycleCount = number(fields.cycle_count);
      const energyNowUWh = number(fields.energy_now);
      const energyFullUWh = number(fields.energy_full);
      const chargeNowUAh = number(fields.charge_now);
      const chargeFullUAh = number(fields.charge_full);
      const percent = number(fields.capacity);
      batteries.push({
        ...(fields.status === undefined ? {} : { status: fields.status }),
        ...(percent === undefined ? {} : { percent }),
        ...(cycleCount === undefined ? {} : { cycleCount }),
        ...(energyNowUWh === undefined ? {} : { energyNowUWh }),
        ...(energyFullUWh === undefined ? {} : { energyFullUWh }),
        ...(chargeNowUAh === undefined ? {} : { chargeNowUAh }),
        ...(chargeFullUAh === undefined ? {} : { chargeFullUAh }),
        source: "/sys/class/power_supply",
      });
    }
    if (batteries.length === 0)
      return {
        status: "skipped",
        reason: "no battery devices reported by sysfs",
        source: "/sys/class/power_supply",
      };
    const batteryEntries = entries.filter((entry) => entry.startsWith("BAT")).length;
    return {
      status: batteryEntries > batteries.length ? "limited" : "ok",
      data: batteries,
      reason:
        batteryEntries > batteries.length
          ? `capped at ${ctx.maxItems} of ${batteryEntries} batteries`
          : undefined,
      source: "/sys/class/power_supply",
    };
  });
}

/** Parse `du -k` style output lines: `<kibibytes>\t<path>` or `<kibibytes>  <path>`. */
export function parseDuOutput(text: string): DiskUsageEntry[] {
  const entries: DiskUsageEntry[] = [];
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+(\/.*)$/.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) continue;
    const kibibytes = Number(match[1]);
    if (!Number.isFinite(kibibytes)) continue;
    entries.push({ path: match[2], bytes: kibibytes * 1024 });
  }
  return entries.sort((a, b) => b.bytes - a.bytes);
}

export interface DiskUsageOptions extends ProbeContext {
  /** Override the subprocess runner in tests; production uses the bounded runner. */
  run?: (argv: readonly string[], overrides: { timeoutMs: number }) => Promise<CommandResult>;
  homeDir?: string;
}

const DU_ROOT_TIMEOUT_MS = 60_000;

/** Opt-in, high-cost bounded `du` scan of well-known disk-usage hot spots.
 * Runs depth-1 scans in parallel; partial output is kept on timeout and the
 * scan is marked incomplete rather than fabricated as complete. This probe is
 * never part of `snapshot`/`doctor`; it runs only on explicit invocation. */
export async function collectDiskUsage(
  context?: DiskUsageOptions,
): Promise<ProbeResult<DiskUsageInfo>> {
  const injectedRun = context?.run;
  const homeOverride = context?.homeDir;
  return probe("disk-usage", "high", context, async (ctx) => {
    const home = homeOverride ?? os.homedir();
    if (ctx.platform === "win32") return windowsDiskUsage(home);
    const roots =
      ctx.platform === "darwin"
        ? [
            home,
            `${home}/Library`,
            `${home}/Library/Caches`,
            `${home}/Library/Logs`,
            `${home}/Library/Developer`,
            `${home}/.cache`,
          ]
        : [home, `${home}/.cache`, `${home}/.local/share`, `${home}/.local/state`];
    const run = injectedRun ?? runCommand;
    const scans = await Promise.all(
      roots.map(async (root): Promise<DiskUsageScan> => {
        const executable = await resolveExecutable("du").catch(() => null);
        if (executable === null) return { root, complete: false, entries: [] };
        const result = await run([executable, "-xkd", "1", root], {
          timeoutMs: DU_ROOT_TIMEOUT_MS,
        });
        if (
          (result.status === "not-found" || result.status === "error") &&
          result.stdout.length === 0
        )
          return { root, complete: false, entries: [] };
        const entries = parseDuOutput(result.stdout).filter((entry) => entry.path !== root);
        return {
          root,
          complete: result.status === "ok",
          entries: entries.slice(0, ctx.maxItems),
        };
      }),
    );
    // A root with no entries that did not complete is absent, not incomplete:
    // most hosts lack some hot spots (e.g. ~/Library/Developer), and an absent
    // directory is not evidence of a scan failure.
    const reported = scans.filter((scan) => scan.entries.length > 0 || scan.complete);
    const incomplete = reported.filter((scan) => !scan.complete);
    if (reported.length === 0)
      return {
        status: "error",
        reason: "no disk-usage data could be collected from any root",
        source: "du",
      };
    return {
      status: incomplete.length > 0 ? "limited" : "ok",
      data: {
        scans: reported,
        note: "depth-1 sizes in bytes, same-filesystem only (-x); entries are direct children of each scan root",
      },
      reason:
        incomplete.length > 0
          ? `incomplete scan roots (timeout or denied): ${incomplete.map((scan) => scan.root).join(", ")}`
          : undefined,
      source: "du",
    };
  });
}

/** Windows hot spots: the profile and its AppData trees, the system drive
 * top level (where the rest of the space went), ProgramData, the recycle bin
 * (only the caller's own SID folder is readable), and the update cache. */
export function windowsDiskUsageRoots(home: string, env: NodeJS.ProcessEnv): string[] {
  const systemDrive = `${env.SystemDrive ?? "C:"}\\`;
  const systemRoot = env.SystemRoot ?? `${systemDrive}Windows`;
  return [
    home,
    `${home}\\AppData\\Local`,
    `${home}\\AppData\\Roaming`,
    `${home}\\AppData\\Local\\Temp`,
    systemDrive,
    env.ProgramData ?? `${systemDrive}ProgramData`,
    `${systemDrive}$Recycle.Bin`,
    `${systemRoot}\\SoftwareDistribution`,
  ];
}

async function windowsDiskUsage(home: string): Promise<{
  status: ProbeStatus;
  data?: DiskUsageInfo;
  reason?: string;
  source: string;
}> {
  const deadline = Date.now() + DU_ROOT_TIMEOUT_MS;
  const scans = await Promise.all(
    windowsDiskUsageRoots(home, process.env).map(async (root): Promise<DiskUsageScan> => {
      const sized = await depthOneSizes(root, deadline);
      if (sized === undefined) return { root, complete: false, entries: [] };
      return { root, complete: sized.complete, entries: sized.entries.slice(0, DEFAULT_MAX_ITEMS) };
    }),
  );
  const reported = scans.filter((scan) => scan.entries.length > 0 || scan.complete);
  const incomplete = reported.filter((scan) => !scan.complete);
  if (reported.length === 0)
    return {
      status: "error",
      reason: "no disk-usage data could be collected from any root",
      source: "fs walk",
    };
  return {
    status: incomplete.length > 0 ? "limited" : "ok",
    data: {
      scans: reported,
      note: "entries are depth-1 children plus one synthetic `<files>` entry for loose files in the root, capped at 64 entries per root; sizes are logical file lengths in bytes; links and junctions are not followed",
    },
    ...(incomplete.length > 0
      ? {
          reason: `incomplete scan roots (deadline, access denied, or files in use): ${incomplete.map((scan) => scan.root).join(", ")}`,
        }
      : {}),
    source: "fs walk",
  };
}

/** Parse `pmset -g assertions`: system-wide prevention flags plus the
 * per-process assertion lines `pid N(name): [hex] hh:mm:ss Type named: "..."`. */
export function parsePowerAssertions(text: string): {
  flags: Record<string, boolean>;
  assertions: PowerAssertion[];
} {
  const flags: Record<string, boolean> = {};
  const assertions: PowerAssertion[] = [];
  for (const line of text.split("\n")) {
    const flag = /^\s{3}(\w+)\s+(\d)\s*$/.exec(line);
    if (flag?.[1] !== undefined && flag[2] !== undefined) {
      flags[flag[1]] = flag[2] === "1";
      continue;
    }
    const assertion =
      /^\s*pid\s+(\d+)\(([^)]*)\):\s*\[[^\]]*\]\s*[\d:]+\s+(\w+)\s+named:\s*"([^"]*)"/.exec(line);
    if (assertion?.[1] !== undefined) {
      const pid = Number(assertion[1]);
      if (!Number.isFinite(pid)) continue;
      assertions.push({
        pid,
        process: assertion[2] ?? "unknown",
        type: assertion[3] ?? "unknown",
        name: assertion[4] ?? "",
      });
    }
  }
  return { flags, assertions };
}

export async function collectPowerAssertions(
  context?: ProbeContext,
): Promise<ProbeResult<PowerAssertionsInfo>> {
  return probe("power.assertions", "low", context, async (ctx) => {
    if (ctx.platform !== "darwin")
      return {
        status: "skipped",
        reason: "power assertions are only implemented for Darwin",
        source: "platform capability",
      };
    let output: CommandOutput;
    try {
      output = await command(ctx, "pmset", ["-g", "assertions"]);
    } catch (error) {
      if (error instanceof Unavailable)
        return { status: "skipped", reason: error.message, source: "pmset" };
      return {
        status: "error",
        reason: error instanceof Error ? error.message : "power assertion listing failed",
        source: "pmset",
      };
    }
    const parsed = parsePowerAssertions(output.stdout);
    const data: PowerAssertionsInfo = {
      ...(parsed.flags["PreventSystemSleep"] === undefined
        ? {}
        : { preventSystemSleep: parsed.flags["PreventSystemSleep"] }),
      ...(parsed.flags["PreventUserIdleSystemSleep"] === undefined
        ? {}
        : { preventUserIdleSystemSleep: parsed.flags["PreventUserIdleSystemSleep"] }),
      ...(parsed.flags["PreventUserIdleDisplaySleep"] === undefined
        ? {}
        : { preventUserIdleDisplaySleep: parsed.flags["PreventUserIdleDisplaySleep"] }),
      assertions: parsed.assertions.slice(0, ctx.maxItems),
      totalCount: parsed.assertions.length,
      source: "pmset",
    };
    return {
      status: parsed.assertions.length > ctx.maxItems ? "limited" : "ok",
      data,
      reason:
        parsed.assertions.length > ctx.maxItems
          ? `capped at ${ctx.maxItems} assertions`
          : undefined,
      source: "pmset",
    };
  });
}

// --- Windows-only probes ---------------------------------------------------------
// They run natively on Windows and, from inside WSL, against the Windows host
// through interop; elsewhere the shared batch reports them as skipped.

function windowsProbe<T>(
  probeId: string,
  cost: ProbeCost,
  sections: readonly [WindowsSection, ...WindowsSection[]],
  build: (batch: WindowsBatch) => T,
  source: string,
): (context?: ProbeContext) => Promise<ProbeResult<T>> {
  return (context) =>
    probe(probeId, cost, context, (ctx) => windowsBody(ctx, sections, build, source));
}

export const collectWindowsPagefile = windowsProbe(
  "windows.pagefile",
  "low",
  ["pagefile"],
  (batch) => normalizePagefile(sectionData(batch, "pagefile")),
  "Win32_PageFileUsage + Memory Management registry",
);

export const collectWindowsStorage = windowsProbe(
  "windows.storage",
  "low",
  ["storage", "disks"],
  (batch) =>
    normalizeWindowsStorage(
      sectionData(batch, "storage"),
      normalizeWindowsDisks(sectionData(batch, "disks")).physical,
    ),
  "system file metadata + Get-PhysicalDisk",
);

export const collectWindowsPower = windowsProbe(
  "windows.power",
  "low",
  ["power"],
  (batch) => normalizeWindowsPower(sectionData(batch, "power")),
  "Win32_PowerPlan + thermal zone counters + powercfg /requests",
);

export const collectWindowsStartup = windowsProbe(
  "windows.startup",
  "medium",
  ["startup"],
  (batch) => normalizeWindowsStartup(sectionData(batch, "startup")),
  "Run keys + startup folders + StartupApproved + Get-ScheduledTask",
);

export const collectWindowsServices = windowsProbe(
  "windows.services",
  "low",
  ["services"],
  (batch) => normalizeWindowsServices(sectionData(batch, "services")),
  "Win32_Service",
);

export const collectWindowsUpdates = windowsProbe(
  "windows.updates",
  "low",
  ["updates"],
  (batch) => normalizeWindowsUpdates(sectionData(batch, "updates")),
  "reboot-pending registry + Get-HotFix",
);

export const collectWindowsSecurity = windowsProbe(
  "windows.security",
  "low",
  ["security"],
  (batch) => normalizeWindowsSecurity(sectionData(batch, "security")),
  "Get-MpComputerStatus + SecurityCenter2 + Get-NetFirewallProfile + policy registry",
);

export const collectWindowsReliability = windowsProbe(
  "windows.reliability",
  "medium",
  ["reliability"],
  (batch) => normalizeWindowsReliability(sectionData(batch, "reliability")),
  "System/Application event log counts (7 days, no message text)",
);

export const collectWindowsDevices = windowsProbe(
  "windows.devices",
  "low",
  ["devices"],
  (batch) => normalizeWindowsDevices(sectionData(batch, "devices")),
  "Win32_PnPEntity",
);

export const collectWindowsRegistry = windowsProbe(
  "windows.registry",
  "medium",
  ["registry"],
  (batch) => normalizeWindowsRegistry(sectionData(batch, "registry")),
  "ProfileList + Uninstall + IFEO registry keys + hive file sizes",
);

export const collectWindowsWsl = windowsProbe(
  "windows.wsl",
  "low",
  ["wsl"],
  (batch) => normalizeWindowsWsl(sectionData(batch, "wsl")),
  "Lxss registry + .wslconfig",
);

export const WINDOWS_ONLY_COLLECTORS = [
  collectWindowsPagefile,
  collectWindowsStorage,
  collectWindowsPower,
  collectWindowsStartup,
  collectWindowsServices,
  collectWindowsUpdates,
  collectWindowsSecurity,
  collectWindowsReliability,
  collectWindowsDevices,
  collectWindowsRegistry,
  collectWindowsWsl,
] as const;

/** From inside WSL, collect the Windows host: generic probes are renamed
 * `windows-host.<id>` so they never mix with the Linux VM's own probes;
 * Windows-only probes keep their ids. Returns nothing outside WSL. */
export async function collectWindowsHost(context?: ProbeContext): Promise<readonly ProbeResult[]> {
  let host = context?.windowsHost;
  if (host === undefined) {
    if (!(await wslInteropAvailable())) return [];
    const resolved = await resolveWindowsHost("linux");
    if ("unavailable" in resolved) {
      return [
        {
          probeId: `${WINDOWS_HOST_PREFIX}system`,
          status: "skipped",
          reason: resolved.unavailable,
          durationMs: 0,
          cost: "low",
          active: false,
          source: "wsl interop",
        },
      ];
    }
    host = resolved;
  }
  const hostContext: ProbeContext = { ...context, platform: "win32", windowsHost: host };
  const generic = await Promise.all([
    collectSystem(hostContext),
    collectCpuLoad(hostContext),
    collectMemory(hostContext),
    collectProcesses(hostContext),
    collectStorage(hostContext),
    collectNetworkInterfaces(hostContext),
    collectBattery(hostContext),
    ...WINDOWS_ONLY_COLLECTORS.map((collect) => collect(hostContext)),
  ]);
  return generic.map((result) =>
    result.probeId.startsWith("windows.")
      ? result
      : { ...result, probeId: `${WINDOWS_HOST_PREFIX}${result.probeId}` },
  );
}

export async function collectAll(context?: ProbeContext): Promise<readonly ProbeResult[]> {
  const platform = context?.platform ?? os.platform();
  if (platform === "win32") {
    return Promise.all([
      collectSystem(context),
      collectCpuLoad(context),
      collectMemory(context),
      collectProcesses(context),
      collectStorage(context),
      collectNetworkInterfaces(context),
      collectBattery(context),
      ...WINDOWS_ONLY_COLLECTORS.map((collect) => collect(context)),
    ]);
  }
  const [local, host] = await Promise.all([
    Promise.all([
      collectSystem(context),
      collectCpuLoad(context),
      collectMemory(context),
      collectProcesses(context),
      collectStorage(context),
      collectNetworkInterfaces(context),
      collectBattery(context),
      collectPowerAssertions(context),
    ]),
    platform === "linux" ? collectWindowsHost(context) : Promise.resolve([]),
  ]);
  return [...local, ...host];
}
