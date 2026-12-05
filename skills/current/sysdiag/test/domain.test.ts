import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  createObservation,
  decodeAuditReport,
  encodeAuditReport,
  type AuditReport,
  type ProbeResult,
  unknownFreshness,
} from "#domain";
import {
  aggregateProcessGroups,
  collectBattery,
  collectDiskUsage,
  collectMemory,
  collectPowerAssertions,
  collectProcesses,
  parseDuOutput,
  parseElapsedSeconds,
  parsePowerAssertions,
  parseSwapusage,
  parseVmStat,
  processGroupKey,
  type CommandOutput,
} from "#probes";
import { correlateProbes } from "#correlate";
import { collectSystem } from "#probes";
import {
  CLEAN_TARGETS,
  deletionAllowed,
  executeClean,
  measureCleanTargets,
  parseNixGcFreedBytes,
  resolveCleanSelection,
} from "#clean";
import { collectBaseline } from "#runner";

describe("domain and baseline contracts", () => {
  test("creates fresh observations and preserves explicit unknown freshness", () => {
    const observation = createObservation({
      id: "test.observation",
      kind: "test",
      value: 42,
      unit: "count",
      source: "fixture",
      observedAt: "2026-01-01T00:00:00.000Z",
      scope: "test",
      confidence: "high",
      redactions: [],
      probeId: "test",
    });
    expect(observation.freshness).toEqual({ status: "fresh", freshUntil: null });
    expect(createObservation({ ...observation, freshness: unknownFreshness() }).freshness).toEqual({
      status: "unknown",
      freshUntil: null,
    });
  });

  test("baseline has a stable shape and one observation timestamp", () => {
    const baseline = collectBaseline();
    expect(baseline.platform.kind).toMatch(/^(darwin|linux|other)$/);
    expect(baseline.platform.osPlatform.length).toBeGreaterThan(0);
    expect(baseline.platform.architecture.length).toBeGreaterThan(0);
    expect(baseline.probe).toMatchObject({
      probeId: "baseline.runtime",
      status: "ok",
      active: false,
      cost: "low",
    });
    expect(baseline.observations.length).toBeGreaterThan(0);
    const timestamps = new Set(baseline.observations.map((observation) => observation.observedAt));
    expect(timestamps.size).toBe(1);
    for (const observation of baseline.observations) {
      expect(observation.freshness).toEqual({ status: "fresh", freshUntil: null });
      expect(observation.probeId).toBe("baseline.runtime");
    }
  });
});

describe("injected probe fixtures", () => {
  test("caps process parsing at the requested item limit", async () => {
    const calls: string[] = [];
    const runCommand = async (
      command: string,
      args: readonly string[],
      timeoutMs: number,
    ): Promise<CommandOutput> => {
      calls.push(`${command} ${args.join(" ")} ${timeoutMs}`);
      return {
        stdout: [
          "  PID PPID %CPU %MEM   RSS S ELAPSED COMMAND",
          "101 1 2.5 1.2 64 S 00:10 worker-one",
          "102 1 1.0 0.5 32 S 00:09 worker-two",
        ].join("\n"),
        stderr: "",
        exitCode: 0,
      };
    };

    const result = await collectProcesses({
      platform: "linux",
      maxItems: 1,
      timeoutMs: 250,
      runCommand,
    });

    expect(calls).toEqual(["ps -eo pid=,ppid=,pcpu=,pmem=,rss=,state=,etimes=,comm= 250"]);
    expect(result.status).toBe("limited");
    expect(result.reason).toBe("capped at 1 processes");
    expect(result.data).toEqual([
      {
        pid: 101,
        parentPid: 1,
        cpuPercent: 2.5,
        memoryPercent: 1.2,
        residentBytes: 65536,
        state: "S",
        elapsed: "00:10",
        command: "worker-one",
      },
    ]);
  });

  test("parses Linux memory fields from an injected filesystem fixture", async () => {
    const reads: Array<{ path: string; maxBytes: number | undefined }> = [];
    const result = await collectMemory({
      platform: "linux",
      readText: async (path, maxBytes) => {
        reads.push({ path, maxBytes });
        return "MemTotal:       4096 kB\nMemAvailable:   2048 kB\nSwapTotal:      512 kB\nSwapFree:       128 kB\n";
      },
    });

    expect(reads).toEqual([{ path: "/proc/meminfo", maxBytes: 262144 }]);
    expect(result.status).toBe("ok");
    expect(result.data).toMatchObject({
      availableBytes: 2_097_152,
      swapTotalBytes: 524_288,
      swapFreeBytes: 131_072,
      source: "node:os + /proc/meminfo",
    });
  });

  test("reports a capability as skipped when the platform is unsupported", async () => {
    const result = await collectBattery({ platform: "freebsd" });
    expect(result).toMatchObject({
      probeId: "battery",
      status: "skipped",
      reason: "battery probe is only implemented for Darwin and Linux",
      source: "platform capability",
      active: false,
    });
    expect(result.data).toBeUndefined();
  });
});

describe("schema boundaries and shared probe contract", () => {
  const report = {
    schemaVersion: "1",
    reportId: "report.fixture",
    startedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:01.000Z",
    hostScope: "local",
    platform: {
      kind: "linux",
      osPlatform: "linux",
      architecture: "arm64",
      release: "6.1.0",
      version: null,
      runtime: "bun",
      runtimeVersion: "1.2.3",
    },
    mode: "snapshot",
    summary: "fixture report",
    observations: [
      {
        id: "observation.fixture",
        kind: "memory.total",
        value: 1024,
        unit: "bytes",
        source: "fixture",
        observedAt: "2026-01-01T00:00:00.500Z",
        freshness: { status: "fresh", freshUntil: null },
        scope: "local",
        confidence: "high",
        redactions: [],
        probeId: "memory",
      },
    ],
    probes: [
      {
        probeId: "memory",
        status: "ok",
        reason: null,
        durationMs: 1,
        cost: "low",
        active: false,
        source: "fixture",
        data: { totalBytes: 1024 },
      },
    ],
    hypotheses: [],
    actions: [],
    limitations: [],
    sources: [],
  } satisfies AuditReport;

  test("decodes a valid report-like object at the schema boundary", () => {
    expect(Effect.runSync(decodeAuditReport(report))).toEqual(report);
  });

  test("rejects malformed probe status and schema version", () => {
    expect(() =>
      Effect.runSync(
        decodeAuditReport({
          ...report,
          probes: [{ ...report.probes[0]!, status: "unknown" }],
        }),
      ),
    ).toThrow();

    expect(() =>
      Effect.runSync(
        decodeAuditReport({
          ...report,
          schemaVersion: "2",
        }),
      ),
    ).toThrow();
  });

  test("encoding preserves the stable report JSON fields", () => {
    expect(Effect.runSync(encodeAuditReport(report))).toEqual(report);
    expect(JSON.stringify(Effect.runSync(encodeAuditReport(report)))).toBe(JSON.stringify(report));
  });

  test("normalizes an omitted probe reason while preserving its source", async () => {
    const result = await collectMemory({
      platform: "linux",
      readText: async () =>
        "MemTotal:       4096 kB\nMemAvailable:   2048 kB\nSwapTotal:      512 kB\nSwapFree:       128 kB\n",
    });

    expect(result).toMatchObject({
      status: "ok",
      reason: null,
      source: "node:os + /proc/meminfo",
      active: false,
    });
  });
});
