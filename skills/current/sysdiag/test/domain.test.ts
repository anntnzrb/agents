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
    expect(baseline.platform.kind).toMatch(/^(darwin|linux|windows|other)$/);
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

describe("process selection and aggregation", () => {
  const psFixture = [
    "  PID UID PPID %CPU %MEM   RSS S ELAPSED COMMAND",
    "1 0 0 0.2 0.1 2048 Ss 16-08:54:23 /sbin/launchd",
    "627 0 1 24.1 0.6 97536 Ss 16-08:53:18 /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer",
    "3331 501 1 2.4 1.7 277504 S 08-07:24:18 /Applications/Firefox.app/Contents/MacOS/firefox",
    "3338 501 3331 2.2 0.9 150528 S 08-07:24:17 /Applications/Firefox.app/Contents/MacOS/plugin-container.app/Contents/MacOS/plugin-container",
    "81649 501 1 0.1 1.0 167936 S 16:50:30 /Users/annt/.cache/npm-tools/opencode/packages/18f71f195c99e2a4/current/node_modules/.bin/opencode",
    "83496 501 1 13.9 0.6 97024 S 01-06:11:02 /Applications/Herdr.app/Contents/MacOS/Herdr",
    "42707 501 1 1.2 1.4 225792 S 01-03:21:28 /Applications/Wispr Flow.app/Contents/MacOS/Wispr Flow",
    "42730 501 1 1.6 1.5 246784 S 01-03:21:26 /Applications/Wispr Flow.app/Contents/Frameworks/Wispr Flow Helper (Renderer).app/Contents/MacOS/Wispr Flow Helper (Renderer)",
  ].join("\n");

  test("parses all rows and ranks top-by-CPU and top-by-memory", async () => {
    const runCommand = async (): Promise<CommandOutput> => ({
      stdout: psFixture,
      stderr: "",
      exitCode: 0,
    });
    const result = await collectProcesses({ platform: "darwin", runCommand });
    expect(result.status).toBe("ok");
    const snapshot = result.data;
    expect(snapshot?.totalCount).toBe(8);
    expect(snapshot?.cpuSemantic).toBe("lifetime-average");
    expect(snapshot?.topByCpu[0]?.pid).toBe(627);
    expect(snapshot?.topByCpu[1]?.pid).toBe(83496);
    expect(snapshot?.topByMemory[0]?.pid).toBe(3331);
    const idleProcess = snapshot?.topByMemory.find((row) => row.pid === 81649);
    expect(idleProcess?.elapsedSeconds).toBe(16 * 3600 + 50 * 60 + 30);
  });

  test("parses elapsed shapes for both Darwin etime and Linux etimes", () => {
    expect(parseElapsedSeconds("16-08:54:23")).toBe(16 * 86400 + 8 * 3600 + 54 * 60 + 23);
    expect(parseElapsedSeconds("08:53:18")).toBe(8 * 3600 + 53 * 60 + 18);
    expect(parseElapsedSeconds("03:22")).toBe(3 * 60 + 22);
    expect(parseElapsedSeconds("3600")).toBe(3600);
    expect(parseElapsedSeconds("garbage")).toBeUndefined();
    expect(parseElapsedSeconds(undefined)).toBeUndefined();
  });

  test("merges helpers into the first .app bundle owner", () => {
    expect(processGroupKey("/Applications/Firefox.app/Contents/MacOS/firefox")).toBe("Firefox");
    expect(
      processGroupKey(
        "/Applications/Firefox.app/Contents/MacOS/plugin-container.app/Contents/MacOS/plugin-container",
      ),
    ).toBe("Firefox");
    expect(
      processGroupKey(
        "/Applications/Wispr Flow.app/Contents/Frameworks/Wispr Flow Helper (Renderer).app/Contents/MacOS/Wispr Flow Helper (Renderer)",
      ),
    ).toBe("Wispr Flow");
    expect(processGroupKey("/usr/libexec/opendirectoryd")).toBe("opendirectoryd");
    expect(processGroupKey("autofsd")).toBe("autofsd");
  });

  test("aggregates per-application groups sorted by total resident memory", () => {
    const rows = [
      {
        pid: 1,
        residentBytes: 100 * 1024,
        cpuPercent: 1,
        command: "/Applications/Firefox.app/Contents/MacOS/firefox",
      },
      {
        pid: 2,
        residentBytes: 200 * 1024,
        cpuPercent: 2,
        command:
          "/Applications/Firefox.app/Contents/MacOS/plugin-container.app/Contents/MacOS/plugin-container",
      },
      { pid: 3, residentBytes: 50 * 1024, cpuPercent: 0.5, command: "/usr/sbin/syslogd" },
    ];
    const groups = aggregateProcessGroups(rows);
    expect(groups[0]).toMatchObject({
      key: "Firefox",
      processCount: 2,
      totalResidentBytes: 300 * 1024,
      totalCpuPercent: 3,
    });
    expect(groups[1]).toMatchObject({ key: "syslogd", processCount: 1 });
  });
});

describe("darwin memory parsers", () => {
  test("parses vm.swapusage with unit conversion", () => {
    expect(
      parseSwapusage("total = 2048.00M  used = 425.75M  free = 1622.25M  (encrypted)"),
    ).toEqual({
      totalBytes: 2048 * 1024 ** 2,
      usedBytes: Math.round(425.75 * 1024 ** 2),
      freeBytes: Math.round(1622.25 * 1024 ** 2),
    });
    expect(parseSwapusage("total = 1.00G  used = 0.25G  free = 0.75G  (encrypted)")).toEqual({
      totalBytes: 1024 ** 3,
      usedBytes: Math.round(0.25 * 1024 ** 3),
      freeBytes: Math.round(0.75 * 1024 ** 3),
    });
    expect(parseSwapusage("unrelated output")).toEqual({});
  });

  test("parses vm_stat counters with header page size", () => {
    const fixture = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                                    16235.",
      "Pages active:                                 281472.",
      "Pages wired down:                             149624.",
      "Pages stored in compressor:                   325550.",
      "Pages occupied by compressor:                 154363.",
      "Compressions:                              257252970.",
      "Pageins:                                    81250961.",
      "Pageouts:                                     233987.",
      "Swapouts:                                     786862.",
    ].join("\n");
    const parsed = parseVmStat(fixture);
    expect(parsed.pageSizeBytes).toBe(16384);
    expect(parsed.counters["compressions"]).toBe(257252970);
    expect(parsed.counters["pages occupied by compressor"]).toBe(154363);
    expect(parsed.counters["pageouts"]).toBe(233987);
    expect(parsed.counters["swapouts"]).toBe(786862);
    expect(parsed.counters["pages free"]).toBe(16235);
  });

  test("collects darwin memory with swap, pressure, and vm_stat sources", async () => {
    const commands: Record<string, string> = {
      "sysctl -n hw.memsize": "17179869184",
      "sysctl -n vm.swapusage": "total = 2048.00M  used = 425.75M  free = 1622.25M  (encrypted)",
      "sysctl -n kern.memorystatus_level": "68",
      "vm_stat ":
        "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages occupied by compressor: 154363.\nCompressions: 257252970.\nPageouts: 233987.\nSwapouts: 786862.\n",
    };
    const runCommand = async (
      command: string,
      args: readonly string[],
    ): Promise<CommandOutput> => ({
      stdout: commands[`${command} ${args.join(" ")}`] ?? "",
      stderr: "",
      exitCode: 0,
    });
    const result = await collectMemory({ platform: "darwin", runCommand });
    expect(result.status).toBe("ok");
    expect(result.data).toMatchObject({
      totalBytes: 17179869184,
      swapTotalBytes: 2048 * 1024 ** 2,
      pressureFreePercent: 68,
      pageSizeBytes: 16384,
      compressorBytes: 154363 * 16384,
      compressionsCumulative: 257252970,
      pageoutsCumulative: 233987,
      swapoutsCumulative: 786862,
    });
  });

  test("marks darwin memory limited when platform sources are missing", async () => {
    const runCommand = async (): Promise<CommandOutput> => {
      throw new Error("command not available");
    };
    const result = await collectMemory({ platform: "darwin", runCommand });
    expect(result.status).toBe("limited");
    expect(result.reason).toContain("hw.memsize");
    expect(result.data?.totalBytes).toBeGreaterThan(0);
  });
});

describe("power assertions", () => {
  const pmsetFixture = [
    "2026-12-04 23:06:13 -0500 ",
    "Assertion status system-wide:",
    "   BackgroundTask                 0",
    "   UserIsActive                   1",
    "   PreventUserIdleDisplaySleep    1",
    "   PreventSystemSleep             0",
    "   PreventUserIdleSystemSleep     1",
    "   NetworkClientActive            0",
    "Listed by owning process:",
    '   pid 90243(caffeinate): [0x00067ccf00019105] 00:00:35 PreventUserIdleSystemSleep named: "caffeinate command-line tool"  ',
    '   pid 4524(Melaffeine): [0x00066cd200058e1b] 01:08:48 PreventUserIdleDisplaySleep named: "Melaffeine"  ',
    '   pid 570(powerd): [0x00066cce00018e11] 01:08:52 PreventUserIdleSystemSleep named: "Powerd - Prevent sleep while display is on"  ',
    "No kernel assertions.",
  ].join("\n");

  test("parses system flags and owning-process assertion lines", () => {
    const parsed = parsePowerAssertions(pmsetFixture);
    expect(parsed.flags["PreventUserIdleSystemSleep"]).toBe(true);
    expect(parsed.flags["PreventSystemSleep"]).toBe(false);
    expect(parsed.flags["UserIsActive"]).toBe(true);
    expect(parsed.assertions).toHaveLength(3);
    expect(parsed.assertions[0]).toEqual({
      pid: 90243,
      process: "caffeinate",
      type: "PreventUserIdleSystemSleep",
      name: "caffeinate command-line tool",
    });
  });

  test("collects assertions on darwin and skips elsewhere", async () => {
    const runCommand = async (): Promise<CommandOutput> => ({
      stdout: pmsetFixture,
      stderr: "",
      exitCode: 0,
    });
    const result = await collectPowerAssertions({ platform: "darwin", runCommand });
    expect(result.status).toBe("ok");
    expect(result.data?.preventUserIdleSystemSleep).toBe(true);
    expect(result.data?.totalCount).toBe(3);
    const skipped = await collectPowerAssertions({ platform: "linux" });
    expect(skipped.status).toBe("skipped");
  });

  test("fires sleep-prevention hypothesis with owning process names", () => {
    const power = probeFixture("power.assertions", {
      preventSystemSleep: false,
      preventUserIdleSystemSleep: true,
      preventUserIdleDisplaySleep: true,
      assertions: [
        {
          pid: 90243,
          process: "caffeinate",
          type: "PreventUserIdleSystemSleep",
          name: "caffeinate command-line tool",
        },
        {
          pid: 4524,
          process: "Melaffeine",
          type: "PreventUserIdleDisplaySleep",
          name: "Melaffeine",
        },
      ],
      totalCount: 2,
      source: "fixture",
    });
    const result = correlateProbes([power], observedAt);
    const hypothesis = result.hypotheses.find(
      (candidate) => candidate.id === "sleep-prevention-active",
    );
    expect(hypothesis?.statement).toContain("caffeinate");
    expect(hypothesis?.statement).toContain("Melaffeine");
    expect(result.summaryFacts.some((fact) => fact.includes("sleep prevented"))).toBe(true);
  });

  test("does not fire sleep-prevention when nothing blocks sleep", () => {
    const power = probeFixture("power.assertions", {
      preventSystemSleep: false,
      preventUserIdleSystemSleep: false,
      preventUserIdleDisplaySleep: false,
      assertions: [],
      totalCount: 0,
      source: "fixture",
    });
    const result = correlateProbes([power], observedAt);
    expect(result.hypotheses.some((candidate) => candidate.id === "sleep-prevention-active")).toBe(
      false,
    );
    expect(result.summaryFacts).toContain("sleep not prevented");
  });
});

describe("disk usage collection", () => {
  test("parses du -k output lines sorted by size descending", () => {
    const parsed = parseDuOutput(
      "5242880\t/Users/x/.cache/uv\n1024\t/Users/x/.cache/small\n2048000 /Users/x/.cache/npm-tools\n",
    );
    expect(parsed[0]).toEqual({ path: "/Users/x/.cache/uv", bytes: 5242880 * 1024 });
    expect(parsed[1]).toEqual({ path: "/Users/x/.cache/npm-tools", bytes: 2048000 * 1024 });
    expect(parsed).toHaveLength(3);
    expect(parseDuOutput("garbage\nlines\n")).toEqual([]);
  });

  test("keeps partial scan output on timeout and marks the scan incomplete", async () => {
    const run = async (argv: readonly string[]) => {
      const root = argv.at(-1) ?? "";
      if (root.endsWith("/Library")) {
        return {
          argv,
          status: "timeout" as const,
          exitCode: null,
          signal: "SIGTERM",
          stdout: "1048576\t/tmp/fakehome/Library/Caches\n",
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
          durationMs: 60000,
          reason: "command exceeded 60000ms",
        };
      }
      return {
        argv,
        status: "ok" as const,
        exitCode: 0,
        signal: null,
        stdout: `2048\t${root}/child\n`,
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        durationMs: 10,
        reason: null,
      };
    };
    const result = await collectDiskUsage({
      platform: "darwin",
      homeDir: "/tmp/fakehome",
      run,
    });
    expect(result.status).toBe("limited");
    const scans = result.data?.scans ?? [];
    const library = scans.find((scan) => scan.root === "/tmp/fakehome/Library");
    expect(library?.complete).toBe(false);
    expect(library?.entries[0]?.path).toBe("/tmp/fakehome/Library/Caches");
    const home = scans.find((scan) => scan.root === "/tmp/fakehome");
    expect(home?.complete).toBe(true);
  });
});

const observedAt = "2026-01-01T00:00:00.000Z";

function probeFixture<T>(probeId: string, data: T): ProbeResult<T> {
  return {
    probeId,
    status: "ok",
    reason: null,
    durationMs: 1,
    cost: "low",
    active: false,
    source: "fixture",
    data,
  };
}

describe("correlation", () => {
  test("fires sustained-cpu hypothesis only for long-lived hot processes", () => {
    const processes = probeFixture("processes", {
      totalCount: 3,
      cpuSemantic: "lifetime-average" as const,
      topByCpu: [
        {
          pid: 1,
          cpuPercent: 14,
          elapsedSeconds: 30 * 3600,
          residentBytes: 100 * 1024 ** 2,
          command: "/Applications/Herdr.app/Contents/MacOS/Herdr",
        },
        {
          pid: 2,
          cpuPercent: 90,
          elapsedSeconds: 30,
          residentBytes: 50 * 1024 ** 2,
          command: "/tmp/shortlived",
        },
      ],
      topByMemory: [],
      groups: [],
    });
    const result = correlateProbes([processes], observedAt);
    const hypothesis = result.hypotheses.find(
      (candidate) => candidate.id === "sustained-cpu-consumers",
    );
    expect(hypothesis?.statement).toContain("Herdr");
    expect(hypothesis?.statement).not.toContain("shortlived");
    expect(hypothesis?.supportingObservationIds.length).toBeGreaterThan(0);
    const supporting = result.observations.find((observation) =>
      hypothesis?.supportingObservationIds.includes(observation.id),
    );
    expect(supporting).toBeDefined();
  });

  test("fires idle-cruft hypothesis for non-root idle memory-heavy processes only", () => {
    const processes = probeFixture("processes", {
      totalCount: 3,
      cpuSemantic: "lifetime-average" as const,
      topByCpu: [],
      topByMemory: [
        {
          pid: 10,
          userId: 501,
          cpuPercent: 0.1,
          elapsedSeconds: 16 * 3600,
          residentBytes: 171 * 1024 ** 2,
          command: "/Users/annt/.cache/opencode/opencode",
        },
        {
          pid: 11,
          userId: 0,
          cpuPercent: 0.0,
          elapsedSeconds: 16 * 3600,
          residentBytes: 200 * 1024 ** 2,
          command: "systemd-journal",
        },
        {
          pid: 12,
          userId: 1000,
          cpuPercent: 0.0,
          elapsedSeconds: 16 * 3600,
          residentBytes: 200 * 1024 ** 2,
          command: "/nix/store/xyz-firefox/bin/firefox",
        },
      ],
      groups: [],
    });
    const result = correlateProbes([processes], observedAt);
    const hypothesis = result.hypotheses.find((candidate) => candidate.id === "idle-memory-cruft");
    expect(hypothesis?.statement).toContain("opencode");
    expect(hypothesis?.statement).not.toContain("systemd-journal");
    expect(hypothesis?.statement).toContain("firefox");
  });

  test("fires memory-pressure hypothesis when pressure free percent is low", () => {
    const memory = probeFixture("memory", {
      totalBytes: 16 * 1024 ** 3,
      freeBytes: 100 * 1024 ** 2,
      pressureFreePercent: 18,
      swapTotalBytes: 2 * 1024 ** 3,
      swapUsedBytes: 1.5 * 1024 ** 3,
      source: "fixture",
    });
    const result = correlateProbes([memory], observedAt);
    const hypothesis = result.hypotheses.find(
      (candidate) => candidate.id === "memory-pressure-elevated",
    );
    expect(hypothesis?.statement).toContain("18%");
    expect(result.actions.some((action) => action.id === "reduce-memory-pressure")).toBe(true);
  });

  test("does not fire memory-pressure hypothesis when pressure is healthy", () => {
    const memory = probeFixture("memory", {
      totalBytes: 16 * 1024 ** 3,
      freeBytes: 100 * 1024 ** 2,
      pressureFreePercent: 68,
      source: "fixture",
    });
    const result = correlateProbes([memory], observedAt);
    expect(result.hypotheses.some((candidate) => candidate.id === "memory-pressure-elevated")).toBe(
      false,
    );
  });

  test("flags small volumes not backed by the system disk as possible remnants", () => {
    const storage = probeFixture("storage", [
      {
        filesystem: "/dev/disk3s1s1",
        mount: "/",
        capacityBytes: 245 * 1024 ** 3,
        availableBytes: 70 * 1024 ** 3,
        usedPercent: 70,
      },
      { filesystem: "/dev/disk3s3", mount: "/Volumes/Recovery", capacityBytes: 245 * 1024 ** 3 },
      {
        filesystem: "/dev/disk5s1",
        mount: "/Volumes/Devin",
        capacityBytes: 1.6 * 1024 ** 3,
        usedPercent: 86,
      },
    ]);
    const result = correlateProbes([storage], observedAt);
    const remnant = result.hypotheses.find(
      (candidate) => candidate.id === "volume-remnant./Volumes/Devin",
    );
    expect(remnant).toBeDefined();
    expect(result.hypotheses.some((candidate) => candidate.id.includes("Recovery"))).toBe(false);
  });

  test("emits no hypotheses when probe data is absent", () => {
    const result = correlateProbes([], observedAt);
    expect(result.hypotheses).toEqual([]);
    expect(result.observations).toEqual([]);
  });
});

describe("injected probe fixtures", () => {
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
      reason: "battery probe is only implemented for Darwin, Linux, and Windows",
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

describe("system identity collection", () => {
  test("parses distribution, init system, and NixOS management on linux", async () => {
    const result = await collectSystem({
      platform: "linux",
      readText: async (path) => {
        if (path === "/etc/os-release") {
          return 'PRETTY_NAME="NixOS 26.05 (Yarara)"\nID=nixos\nID_LIKE=""\nVERSION_ID="26.05"\n';
        }
        if (path === "/proc/1/comm") return "systemd\n";
        throw new Error(`unexpected read: ${path}`);
      },
      pathExists: async (path) =>
        ["/nix/store", "/etc/NIXOS", "/run/current-system"].includes(path),
    });

    expect(result.status).toBe("ok");
    expect(result.data).toMatchObject({
      distribution: "NixOS 26.05 (Yarara)",
      distributionId: "nixos",
      initSystem: "systemd",
      systemManager: "nixos",
      nixStorePresent: true,
    });
    // Empty ID_LIKE on NixOS must not surface as noise.
    expect(result.data).not.toHaveProperty("distributionLike");
  });

  test("reports a non-Nix distribution family without nix fields", async () => {
    const result = await collectSystem({
      platform: "linux",
      readText: async (path) => {
        if (path === "/etc/os-release") {
          return 'PRETTY_NAME="Ubuntu 24.04 LTS"\nID=ubuntu\nID_LIKE=debian\nVERSION_ID="24.04"\n';
        }
        if (path === "/proc/1/comm") return "init\n";
        throw new Error(`unexpected read: ${path}`);
      },
      pathExists: async () => false,
    });

    expect(result.data).toMatchObject({
      distributionId: "ubuntu",
      distributionLike: "debian",
      initSystem: "init",
    });
    expect(result.data).not.toHaveProperty("systemManager");
    expect(result.data).not.toHaveProperty("nixStorePresent");
  });

  test("detects nix-darwin management on darwin", async () => {
    const result = await collectSystem({
      platform: "darwin",
      runCommand: async () => ({ stdout: "26.1\n", stderr: "", exitCode: 0 }),
      pathExists: async (path) => path === "/run/current-system" || path === "/nix/store",
    });

    expect(result.data).toMatchObject({
      initSystem: "launchd",
      systemManager: "nix-darwin",
      nixStorePresent: true,
    });
  });

  test("emits a system identity observation in correlation", () => {
    const correlation = correlateProbes(
      [
        probeFixture("system", {
          platform: "linux",
          arch: "x86_64",
          kernel: "6.12.0",
          hostname: "redacted",
          runtime: "bun",
          runtimeVersion: "1.4.4",
          distributionId: "nixos",
          initSystem: "systemd",
          systemManager: "nixos",
          nixStorePresent: true,
          uptimeSeconds: 3600,
        }),
      ],
      observedAt,
    );
    const identity = correlation.observations.find(
      (observation) => observation.kind === "system.identity",
    );
    expect(identity?.value).toMatchObject({
      distributionId: "nixos",
      initSystem: "systemd",
      systemManager: "nixos",
    });
    expect(correlation.summaryFacts.some((fact) => fact.includes("nixos"))).toBe(true);
  });
});

describe("clean remediation", () => {
  test("parses nix garbage-collector freed-bytes output with units", async () => {
    expect(parseNixGcFreedBytes("1423 store paths deleted, 4310.27 MiB freed\n")).toBe(
      Math.round(4310.27 * 1024 ** 2),
    );
    expect(parseNixGcFreedBytes("10 store paths deleted, 1.5 GiB freed")).toBe(
      Math.round(1.5 * 1024 ** 3),
    );
    expect(parseNixGcFreedBytes("nothing to do")).toBeUndefined();
  });

  test("resolves target selection for plan, one target, all, and unknown", async () => {
    expect(resolveCleanSelection(undefined)).toEqual({ ids: [] });
    expect(resolveCleanSelection("uv-cache")).toEqual({ ids: ["uv-cache"] });
    const all = resolveCleanSelection("all");
    expect("ids" in all && all.ids.length).toBe(CLEAN_TARGETS.length);
    expect("error" in resolveCleanSelection("rm -rf ~")).toBe(true);
  });

  test("measures and executes deletion only inside the injected home", async () => {
    const { mkdtemp, mkdir, writeFile, access } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const home = await mkdtemp(join(tmpdir(), "sysdiag-clean-test-"));
    const cacheDir = join(home, ".cache", "uv");
    await mkdir(cacheDir, { recursive: true });
    await writeFile(join(cacheDir, "blob"), "x".repeat(4096));

    const measured = await measureCleanTargets({ home, platform: "linux" });
    const uv = measured.find((target) => target.id === "uv-cache");
    expect(uv?.totalBytes).toBeGreaterThan(0);
    expect(uv?.skippedReason).toBeUndefined();
    const firefox = measured.find((target) => target.id === "firefox-cache");
    expect(firefox?.skippedReason).toBeDefined();

    // A symlinked parent escaping home must be refused even under home.
    const outside = await mkdtemp(join(tmpdir(), "sysdiag-outside-"));
    expect(await deletionAllowed(join(outside, "anything"), home)).toBe(false);
    expect(await deletionAllowed(home, home)).toBe(false);
    expect(await deletionAllowed(join(home, ".cache", "uv"), home)).toBe(true);
    const outcomes = await executeClean({ ids: ["uv-cache"], home, platform: "linux" });
    const outcome = outcomes.find((entry) => entry.id === "uv-cache");
    expect(outcome?.status).toBe("cleaned");
    expect(outcome?.freedBytes).toBeGreaterThan(0);
    await expect(access(cacheDir)).rejects.toThrow();

    const again = await executeClean({ ids: ["uv-cache"], home, platform: "linux" });
    expect(again.find((entry) => entry.id === "uv-cache")?.status).toBe("missing");
  });

  test("refuses a target whose parent symlink escapes the home directory", async () => {
    const { mkdtemp, writeFile, symlink, access } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const home = await mkdtemp(join(tmpdir(), "sysdiag-clean-escape-"));
    const outside = await mkdtemp(join(tmpdir(), "sysdiag-escape-target-"));
    await writeFile(join(outside, "loot"), "precious");
    await symlink(outside, join(home, "evil-link"));

    // home/evil-link/loot is textually inside home but resolves outside.
    expect(await deletionAllowed(join(home, "evil-link", "loot"), home)).toBe(false);
    // The escaped file is untouched: access throwing would fail the test.
    await access(join(outside, "loot"));
  });
});
