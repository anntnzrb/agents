import type { ProbeCost, ProbeResult, ProbeStatus } from "./domain.ts";

import * as os from "node:os";
import { readFile, readdir } from "node:fs/promises";

export interface CommandOutput {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<CommandOutput>;

export interface ProbeContext {
  /** Override these in the runner and in deterministic parser tests. */
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  maxItems?: number;
  runCommand?: CommandRunner;
  readText?: (path: string, maxBytes?: number) => Promise<string>;
  now?: () => number;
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
  uptimeSeconds: number;
}

export interface CpuLoadInfo {
  logicalCpus: number;
  physicalCpus?: number;
  loadAverage: readonly number[];
  loadSource: string;
}

export interface MemoryInfo {
  totalBytes: number;
  freeBytes: number;
  availableBytes?: number;
  swapTotalBytes?: number;
  swapFreeBytes?: number;
  source: string;
}

export interface ProcessInfo {
  pid: number;
  parentPid?: number;
  cpuPercent?: number;
  memoryPercent?: number;
  residentBytes?: number;
  state?: string;
  elapsed?: string;
  command: string;
}

export interface StorageVolume {
  filesystem: string;
  mount: string;
  capacityBytes?: number;
  usedBytes?: number;
  availableBytes?: number;
  usedPercent?: number;
}

export interface InterfaceInfo {
  name: string;
  up?: boolean;
  mtu?: number;
  speedMbps?: number;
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

const COMMAND_PATHS: Readonly<Record<string, readonly string[]>> = {
  sysctl: ["/usr/sbin/sysctl", "/sbin/sysctl"],
  ps: ["/bin/ps", "/usr/bin/ps"],
  df: ["/bin/df", "/usr/bin/df"],
  pmset: ["/usr/bin/pmset"],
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

async function resolveExecutable(command: string): Promise<string> {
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

export async function collectSystem(context?: ProbeContext): Promise<ProbeResult<SystemInfo>> {
  return probe("system", "low", context, async (ctx) => {
    const platform = ctx.platform;
    let osVersion: string | undefined;
    let distribution: string | undefined;
    if (platform === "darwin") {
      try {
        osVersion = await darwinSysctl(ctx, "kern.osproductversion");
      } catch {
        // Runtime release remains useful when sysctl is unavailable.
      }
    } else if (platform === "linux") {
      try {
        const release = parseKeyValues(await readText(ctx, "/etc/os-release", 32 * 1024));
        distribution = release.PRETTY_NAME ?? release.NAME;
        osVersion = release.VERSION_ID;
      } catch {
        // Distribution files are optional in containers.
      }
    }
    const data: SystemInfo = {
      platform,
      arch: os.arch(),
      kernel: os.release(),
      hostname: "redacted",
      runtime: "bun",
      runtimeVersion: Bun.version,
      ...(osVersion === undefined ? {} : { osVersion }),
      ...(distribution === undefined ? {} : { distribution }),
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
          ? "platform version source unavailable; runtime kernel data reported"
          : undefined,
      source:
        platform === "darwin"
          ? "node:os + sysctl"
          : platform === "linux"
            ? "node:os + /etc/os-release"
            : "node:os",
    };
  });
}

export async function collectCpuLoad(context?: ProbeContext): Promise<ProbeResult<CpuLoadInfo>> {
  return probe("cpu.load", "low", context, async (ctx) => {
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

export async function collectMemory(context?: ProbeContext): Promise<ProbeResult<MemoryInfo>> {
  return probe("memory", "low", context, async (ctx) => {
    const totalBytes = os.totalmem();
    const freeBytes = os.freemem();
    let source = "node:os";
    if (ctx.platform === "linux") {
      try {
        const fields = parseMeminfo(await readText(ctx, "/proc/meminfo"));
        const availableBytes = bytesFromKiB(fields.MemAvailable);
        const swapTotalBytes = bytesFromKiB(fields.SwapTotal);
        const swapFreeBytes = bytesFromKiB(fields.SwapFree);
        source = "node:os + /proc/meminfo";
        return {
          status: availableBytes === undefined ? "limited" : "ok",
          data: {
            totalBytes,
            freeBytes,
            ...(availableBytes === undefined ? {} : { availableBytes }),
            ...(swapTotalBytes === undefined ? {} : { swapTotalBytes }),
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
      try {
        const memsize = number(await darwinSysctl(ctx, "hw.memsize"));
        if (memsize !== undefined) {
          source = "node:os + sysctl";
          return { status: "ok", data: { totalBytes: memsize, freeBytes, source }, source };
        }
      } catch {
        // Runtime memory values are still safe and useful.
      }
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

function parseProcesses(text: string, maxItems: number): ProcessInfo[] {
  const rows: ProcessInfo[] = [];
  for (const line of text.split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 7 || !/^\d+$/.test(fields[0] ?? "")) continue;
    const pid = Number(fields[0]);
    const parentPid = number(fields[1]);
    const cpuPercent = number(fields[2]);
    const memoryPercent = number(fields[3]);
    const residentKb = number(fields[4]);
    if (!Number.isFinite(pid)) continue;
    rows.push({
      pid,
      ...(parentPid === undefined ? {} : { parentPid }),
      ...(cpuPercent === undefined ? {} : { cpuPercent }),
      ...(memoryPercent === undefined ? {} : { memoryPercent }),
      ...(residentKb === undefined ? {} : { residentBytes: residentKb * 1024 }),
      ...(fields[5] === undefined ? {} : { state: fields[5] }),
      ...(fields[6] === undefined ? {} : { elapsed: fields[6] }),
      command: fields.slice(7).join(" ") || "unknown",
    });
    if (rows.length >= maxItems) break;
  }
  return rows;
}

export async function collectProcesses(
  context?: ProbeContext,
): Promise<ProbeResult<readonly ProcessInfo[]>> {
  return probe("processes", "medium", context, async (ctx) => {
    const args =
      ctx.platform === "darwin"
        ? ["-axo", "pid=,ppid=,pcpu=,pmem=,rss=,state=,etime=,comm="]
        : ["-eo", "pid=,ppid=,pcpu=,pmem=,rss=,state=,etimes=,comm="];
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
    const rows = parseProcesses(output.stdout, ctx.maxItems);
    if (rows.length === 0)
      return {
        status: "limited",
        data: rows,
        reason: "process output was empty or had an unsupported format",
        source: "ps",
      };
    return {
      status: rows.length >= ctx.maxItems ? "limited" : "ok",
      data: rows,
      reason: rows.length >= ctx.maxItems ? `capped at ${ctx.maxItems} processes` : undefined,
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
    if (ctx.platform !== "linux")
      return {
        status: "skipped",
        reason: "battery probe is only implemented for Darwin and Linux",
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
    return {
      status:
        entries.filter((entry) => entry.startsWith("BAT")).length > batteries.length
          ? "limited"
          : "ok",
      data: batteries,
      reason: entries.length > batteries.length ? `capped at ${ctx.maxItems} batteries` : undefined,
      source: "/sys/class/power_supply",
    };
  });
}

export async function collectAll(context?: ProbeContext): Promise<readonly ProbeResult[]> {
  return Promise.all([
    collectSystem(context),
    collectCpuLoad(context),
    collectMemory(context),
    collectProcesses(context),
    collectStorage(context),
    collectNetworkInterfaces(context),
    collectBattery(context),
  ]);
}
