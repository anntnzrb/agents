import * as os from "node:os";
import {
  CONTROLLED_ENV_KEYS,
  DEFAULT_COMMAND_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  type BaselineSnapshot,
  type CommandOptions,
  type CommandResult,
  type PlatformInfo,
  type Observation,
  type ProbeResult,
  createObservation,
} from "./domain.ts";

interface Capture {
  readonly text: string;
  readonly truncated: boolean;
  readonly error: string | null;
}

interface RunOverrides {
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
  readonly input?: string;
}

/** Detect the host without executing a command or reading host-specific files. */
export function detectPlatform(): PlatformInfo {
  const osPlatform = os.platform();
  const kind =
    osPlatform === "darwin" || osPlatform === "linux"
      ? osPlatform
      : osPlatform === "win32"
        ? "windows"
        : "other";
  const runtime =
    typeof Bun !== "undefined" ? "bun" : typeof process !== "undefined" ? "node" : "unknown";
  const runtimeVersion =
    runtime === "bun"
      ? Bun.version
      : runtime === "node" && typeof process !== "undefined"
        ? process.version
        : null;

  return {
    kind,
    osPlatform,
    architecture: os.arch(),
    release: os.release(),
    version: typeof os.version === "function" ? os.version() : null,
    runtime,
    runtimeVersion,
  };
}

function controlledEnvironment(
  overrides: Readonly<Record<string, string | undefined>> | undefined,
): Record<string, string> {
  const source = typeof process !== "undefined" ? process.env : {};
  const result: Record<string, string> = {
    LC_ALL: "C",
    LANG: "C",
    TZ: "UTC",
  };

  for (const key of CONTROLLED_ENV_KEYS) {
    const value = overrides?.[key] ?? source[key];
    if (value !== undefined) result[key] = value;
  }
  return result;
}

function validLimit(value: number | undefined, fallback: number, allowZero = false): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  const rounded = Math.floor(value);
  if (rounded < 0 || (!allowZero && rounded === 0)) return fallback;
  return rounded;
}

function isNotFound(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "code" in error) {
    return (error as { code?: unknown }).code === "ENOENT";
  }
  return error instanceof Error && /not found|enoent/i.test(error.message);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function captureStream(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  onLimit: () => void,
): Promise<Capture> {
  if (stream === null) return { text: "", truncated: false, error: null };

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let retained = 0;
  let truncated = false;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value;
      if (retained < maxBytes) {
        const remaining = maxBytes - retained;
        const portion = chunk.byteLength <= remaining ? chunk : chunk.subarray(0, remaining);
        if (portion.byteLength > 0) {
          chunks.push(portion);
          retained += portion.byteLength;
        }
      }
      if (retained >= maxBytes && chunk.byteLength > maxBytes - retained) {
        truncated = true;
        onLimit();
        try {
          await reader.cancel("output limit");
        } catch {
          // The process is already being terminated; stream cancellation is best effort.
        }
        break;
      }
    }
  } catch (error) {
    return {
      text: new TextDecoder().decode(concat(chunks, retained)),
      truncated,
      error: errorMessage(error),
    };
  } finally {
    reader.releaseLock();
  }
  return { text: new TextDecoder().decode(concat(chunks, retained)), truncated, error: null };
}

function concat(chunks: readonly Uint8Array[], length: number): Uint8Array {
  if (chunks.length === 1 && chunks[0]?.byteLength === length) return chunks[0];
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

/**
 * Run one allowlisted command using argv (never a shell), with bounded output
 * and wall-clock time. Failures are data so a sibling probe can continue.
 */
export async function runCommand(options: CommandOptions): Promise<CommandResult>;
export async function runCommand(
  argv: readonly string[],
  overrides?: RunOverrides,
): Promise<CommandResult>;
export async function runCommand(
  optionsOrArgv: CommandOptions | readonly string[],
  overrides: RunOverrides = {},
): Promise<CommandResult> {
  const options: CommandOptions =
    "argv" in optionsOrArgv ? optionsOrArgv : { argv: optionsOrArgv, ...overrides };
  const argv = options.argv.slice();
  const timeoutMs = validLimit(options.timeoutMs, DEFAULT_COMMAND_TIMEOUT_MS);
  const maxOutputBytes = validLimit(options.maxOutputBytes, DEFAULT_MAX_OUTPUT_BYTES, true);
  const started = performance.now();
  const base = (result: Omit<CommandResult, "durationMs">): CommandResult => ({
    ...result,
    durationMs: Math.max(0, performance.now() - started),
  });

  if (argv.length === 0 || argv[0] === undefined || argv[0].length === 0) {
    return base({
      argv,
      status: "error",
      exitCode: null,
      signal: null,
      stdout: "",
      stderr: "",
      stdoutTruncated: false,
      stderrTruncated: false,
      reason: "empty argv",
    });
  }

  let processHandle: Bun.Subprocess<"ignore" | Uint8Array, "pipe", "pipe">;
  try {
    processHandle = Bun.spawn(argv, {
      cwd: options.cwd,
      env: controlledEnvironment(options.env),
      stdin: options.input === undefined ? "ignore" : new TextEncoder().encode(options.input),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
  } catch (error) {
    return base({
      argv,
      status: isNotFound(error) ? "not-found" : "error",
      exitCode: null,
      signal: null,
      stdout: "",
      stderr: "",
      stdoutTruncated: false,
      stderrTruncated: false,
      reason: errorMessage(error),
    });
  }

  let limited = false;
  let timedOut = false;
  const stop = () => {
    try {
      processHandle.kill();
    } catch {
      // The process may have exited between checking and killing.
    }
  };
  const markLimit = () => {
    if (!limited) {
      limited = true;
      stop();
    }
  };

  const stdoutPromise = captureStream(processHandle.stdout, maxOutputBytes, markLimit);
  const stderrPromise = captureStream(processHandle.stderr, maxOutputBytes, markLimit);
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeoutMs);

  let exitCode: number | null = null;
  let waitError: string | null = null;
  try {
    exitCode = await processHandle.exited;
  } catch (error) {
    waitError = errorMessage(error);
  } finally {
    clearTimeout(timer);
  }
  const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
  const streamError = stdout.error ?? stderr.error;
  const signalValue = processHandle.signalCode;
  const signal = signalValue === null || signalValue === undefined ? null : String(signalValue);
  let status: CommandResult["status"] = "ok";
  let reason: string | null = null;
  if (timedOut) {
    status = "timeout";
    reason = `command exceeded ${timeoutMs}ms`;
  } else if (limited) {
    status = "output-limit";
    reason = `output exceeded ${maxOutputBytes} bytes per stream`;
  } else if (waitError !== null || streamError !== null) {
    status = "error";
    reason = waitError ?? streamError;
  } else if (exitCode !== 0) {
    status = "nonzero";
    reason = signal === null ? `exit code ${String(exitCode)}` : `terminated by ${signal}`;
  }

  return base({
    argv,
    status,
    exitCode,
    signal,
    stdout: stdout.text,
    stderr: stderr.text,
    stdoutTruncated: stdout.truncated,
    stderrTruncated: stderr.truncated,
    reason,
  });
}

function baselineObservation(
  id: string,
  kind: string,
  value: unknown,
  unit: string | null,
  observedAt: string,
  scope = "host",
): Observation {
  return createObservation({
    id,
    kind,
    value,
    unit,
    source: "node:os",
    observedAt,
    scope,
    confidence: "high",
    redactions: [],
    probeId: "baseline.runtime",
  });
}

/** Collect only portable, read-only runtime facts; no subprocesses or files. */
export function collectBaseline(): BaselineSnapshot {
  const started = performance.now();
  const observedAt = new Date().toISOString();
  const platform = detectPlatform();
  const interfaces = os.networkInterfaces();
  const interfaceSummary = Object.entries(interfaces).map(([name, addresses]) => ({
    name,
    addressCount: addresses?.length ?? 0,
    families: [...new Set((addresses ?? []).map((address) => address.family))].sort(),
  }));
  const observations: Observation[] = [
    baselineObservation("platform.kind", "platform", platform.kind, null, observedAt),
    baselineObservation(
      "platform.architecture",
      "architecture",
      platform.architecture,
      null,
      observedAt,
    ),
    baselineObservation("platform.release", "os.release", platform.release, null, observedAt),
    baselineObservation("cpu.logical", "cpu.logical", os.cpus().length, "count", observedAt),
    baselineObservation("system.uptime", "system.uptime", os.uptime(), "seconds", observedAt),
    baselineObservation(
      "system.loadAverage",
      "system.loadAverage",
      os.loadavg(),
      "load",
      observedAt,
    ),
    baselineObservation("memory.total", "memory.total", os.totalmem(), "bytes", observedAt),
    baselineObservation("memory.free", "memory.free", os.freemem(), "bytes", observedAt),
    baselineObservation(
      "network.interfaces",
      "network.interfaces",
      interfaceSummary,
      "interfaces",
      observedAt,
    ),
  ];
  const durationMs = Math.max(0, performance.now() - started);
  const probe: ProbeResult = {
    probeId: "baseline.runtime",
    status: "ok",
    reason: null,
    durationMs,
    cost: "low",
    active: false,
    source: "node:os",
  };
  return {
    platform,
    observations,
    probe,
    limitations: ["os.freemem is an instantaneous estimate, not memory pressure"],
  };
}
