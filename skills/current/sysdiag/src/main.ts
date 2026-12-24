import { Effect, FileSystem, Option, Schema, Stdio, Stream } from "effect";
import { Argument, Command } from "effect/cli";
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import {
  decodeAuditReport,
  encodeAuditReport,
  type AuditReport,
  type Observation,
  type ProbeResult,
} from "./domain.ts";
import { collectBaseline, detectPlatform } from "./runner.ts";
import {
  collectAll,
  collectBattery,
  collectCpuLoad,
  collectDiskUsage,
  collectMemory,
  collectNetworkInterfaces,
  collectProcesses,
  collectStorage,
  collectWindowsDevices,
  collectWindowsPagefile,
  collectWindowsPower,
  collectWindowsRegistry,
  collectWindowsReliability,
  collectWindowsSecurity,
  collectWindowsServices,
  collectWindowsStartup,
  collectWindowsStorage,
  collectWindowsUpdates,
  collectWindowsWsl,
} from "./probes.ts";
import { correlateProbes, humanBytes } from "./correlate.ts";
import { executeClean, measureCleanTargets, resolveCleanSelection } from "./clean.ts";
import { permissionsReport } from "./permissions.ts";

const VERSION = "0.4.0";
const MAX_EXPLAIN_BYTES = 1024 * 1024;

type ReportMode = "snapshot" | "doctor" | "capabilities";
type ProbeSelection =
  | "all"
  | "cpu-load"
  | "memory"
  | "storage"
  | "network-interfaces"
  | "battery"
  | "processes"
  | "disk-usage"
  | "windows.pagefile"
  | "windows.storage"
  | "windows.power"
  | "windows.startup"
  | "windows.services"
  | "windows.updates"
  | "windows.security"
  | "windows.reliability"
  | "windows.devices"
  | "windows.registry"
  | "windows.wsl";

const probeCollectors: Readonly<
  Record<Exclude<ProbeSelection, "all" | "disk-usage">, () => Promise<ProbeResult>>
> = {
  "cpu-load": collectCpuLoad,
  memory: collectMemory,
  storage: collectStorage,
  "network-interfaces": collectNetworkInterfaces,
  battery: collectBattery,
  processes: collectProcesses,
  "windows.pagefile": () => collectWindowsPagefile(),
  "windows.storage": () => collectWindowsStorage(),
  "windows.power": () => collectWindowsPower(),
  "windows.startup": () => collectWindowsStartup(),
  "windows.services": () => collectWindowsServices(),
  "windows.updates": () => collectWindowsUpdates(),
  "windows.security": () => collectWindowsSecurity(),
  "windows.reliability": () => collectWindowsReliability(),
  "windows.devices": () => collectWindowsDevices(),
  "windows.registry": () => collectWindowsRegistry(),
  "windows.wsl": () => collectWindowsWsl(),
};

const capabilityDefinitions = [
  {
    id: "baseline.runtime",
    status: "supported",
    cost: "low",
    active: false,
    description: "Portable runtime and operating-system facts",
  },
  {
    id: "system",
    status: "partial",
    cost: "low",
    active: false,
    description:
      "Kernel, runtime, uptime, operating-system version, boot semantics, and WSL detection",
  },
  {
    id: "cpu-load",
    status: "partial",
    cost: "low",
    active: false,
    description:
      "CPU counts plus Unix load average; Windows processor queue and instantaneous load samples",
  },
  {
    id: "memory",
    status: "partial",
    cost: "low",
    active: false,
    description:
      "Memory totals plus platform availability signals; Windows commit charge/limit and memory counters",
  },
  {
    id: "processes",
    status: "partial",
    cost: "medium",
    active: false,
    description:
      "Process ranking by lifetime-average CPU and resident memory, with per-application aggregation; no command arguments exposed",
  },
  {
    id: "process-groups",
    status: "supported",
    cost: "low",
    active: false,
    description: "Per-application memory and CPU rollup derived from the process snapshot",
  },
  {
    id: "memory-pressure",
    status: "partial",
    cost: "low",
    active: false,
    description:
      "Darwin memory-pressure level and compression/swap, Linux MemAvailable and swap, Windows commit pressure and paging counters",
  },
  {
    id: "disk-usage",
    status: "partial",
    cost: "high",
    active: false,
    description:
      "Opt-in bounded scan of fixed disk-consumption roots using depth-1 du on Darwin/Linux or the filesystem walker on Windows; only via the explicit disk-usage command, never in snapshot",
  },
  {
    id: "correlation",
    status: "supported",
    cost: "low",
    active: false,
    description:
      "Pure evidence correlation: ranked hypotheses and safe next actions derived from probe data",
  },
  {
    id: "storage",
    status: "partial",
    cost: "medium",
    active: false,
    description: "Filesystem or logical-drive capacity metadata",
  },
  {
    id: "network-interfaces",
    status: "partial",
    cost: "low",
    active: false,
    description: "Interface metadata without network traffic",
  },
  {
    id: "battery",
    status: "partial",
    cost: "low",
    active: false,
    description:
      "Battery charge, status, and capacity counters when exposed by the operating system",
  },
  {
    id: "power-assertions",
    status: "partial",
    cost: "low",
    active: false,
    description:
      "Darwin pmset sleep-prevention assertions with owning processes; skipped outside Darwin",
  },
  {
    id: "clean",
    status: "supported",
    cost: "high",
    active: false,
    description:
      "Explicit remediation command over curated cache and maintenance targets only: dry-run plan by default, deletion or tool execution on explicit target selection; never part of any report",
  },
  {
    id: "system-identity",
    status: "supported",
    cost: "low",
    active: false,
    description:
      "Distribution id/family, init or service manager (launchd, systemd, scm, others), and Nix/declarative-system detection; determines valid log, service, and path semantics",
  },
  {
    id: "windows",
    status: "partial",
    cost: "medium",
    active: false,
    description:
      "Windows 10/11 natively (Windows PowerShell 5.1, else PowerShell 7) and the Windows host from inside WSL through interop: every generic collector plus pagefile, storage extras, power/thermal, startup, services, updates/pending reboot, security posture, 7-day reliability event counts, problem devices, registry health signals, and WSL virtual disks. Administrator-only or absent sub-sources report as limited",
  },
  {
    id: "active-network",
    status: "unavailable",
    cost: "high",
    active: true,
    description: "Network-generating latency and reachability checks are not implemented",
  },
  {
    id: "active-power",
    status: "unavailable",
    cost: "high",
    active: true,
    description: "Privileged or sustained power sampling is not implemented",
  },
] as const;

function sourceList(): AuditReport["sources"] {
  return [
    { id: "node-os", description: "Portable runtime operating-system APIs", kind: "runtime" },
    {
      id: "bounded-command",
      description: "Allowlisted subprocesses with bounded output and timeout",
      kind: "command",
    },
    {
      id: "read-only-files",
      description: "Read-only pseudo-filesystem and metadata sources",
      kind: "file",
    },
  ];
}

function reportActions(): AuditReport["actions"] {
  return [
    {
      id: "focus-follow-up",
      description:
        "Use a focused alias or a second snapshot before drawing conclusions from a point-in-time measurement.",
      rank: 90,
      impact: "low",
      requiresConsent: false,
    },
  ];
}

function selectCollectors(
  selection: ProbeSelection,
): Effect.Effect<readonly ProbeResult[], unknown> {
  if (selection === "all") {
    return Effect.tryPromise(() => collectAll());
  }
  if (selection === "disk-usage") {
    return Effect.tryPromise(() => collectDiskUsage().then((result) => [result]));
  }
  if (selection === "storage" && process.platform === "win32") {
    // On Windows the storage question also covers system files and disk health.
    return Effect.tryPromise(() => Promise.all([collectStorage(), collectWindowsStorage()]));
  }
  return Effect.tryPromise(() => probeCollectors[selection]().then((result) => [result]));
}

function pointInTimeHypothesis(): AuditReport["hypotheses"][number] {
  return {
    id: "point-in-time",
    statement:
      "This report describes point-in-time observations and does not establish a sustained fault or root cause.",
    confidence: "high",
    supportingObservationIds: [],
    contradictingObservationIds: [],
  };
}

function collectReport(
  mode: ReportMode,
  selection: ProbeSelection,
): Effect.Effect<AuditReport, unknown> {
  return Effect.gen(function* () {
    const startedAt = yield* Effect.sync(() => new Date().toISOString());
    const baseline = yield* Effect.sync(collectBaseline);
    const collected = yield* selectCollectors(selection);
    const probes: readonly ProbeResult[] = [baseline.probe, ...collected];
    const completedAt = yield* Effect.sync(() => new Date().toISOString());
    const correlation = correlateProbes(probes, startedAt);
    const limitations = [
      ...baseline.limitations,
      "Measurements are local, read-only, and bounded; unavailable platform sources remain explicitly limited.",
      "ps CPU percentages are per-process lifetime averages, not current samples; sustained-consumer hypotheses only cite multi-hour processes.",
      "RSS sums across an application's processes overcount shared memory; treat group totals as relative rankings, not exact footprints.",
      ...(mode === "doctor"
        ? [
            "Doctor mode provides evidence collection only; it does not perform remediation or active network checks.",
          ]
        : []),
    ];
    const observations: readonly Observation[] = [
      ...baseline.observations,
      ...correlation.observations,
    ];
    const factSummary =
      correlation.summaryFacts.length > 0 ? ` Facts: ${correlation.summaryFacts.join("; ")}.` : "";
    return {
      schemaVersion: "1",
      reportId: `sysdiag-${startedAt}`,
      startedAt,
      completedAt,
      hostScope: "local",
      platform: baseline.platform,
      mode,
      summary:
        mode === "doctor"
          ? `Bounded system evidence was collected for diagnosis; no root cause is asserted.${factSummary}`
          : `Bounded, read-only system observations were collected.${factSummary}`,
      observations,
      probes,
      hypotheses: [pointInTimeHypothesis(), ...correlation.hypotheses],
      actions: [...correlation.actions, ...reportActions()],
      limitations,
      sources: sourceList(),
    };
  });
}

function capabilitiesReport(): Effect.Effect<AuditReport, never> {
  return Effect.sync(() => {
    const startedAt = new Date().toISOString();
    const platform = detectPlatform();
    const observations: Observation[] = capabilityDefinitions.map((capability) => ({
      id: `capability.${capability.id}`,
      kind: "capability",
      value: {
        status: capability.status,
        cost: capability.cost,
        active: capability.active,
        description: capability.description,
      },
      unit: null,
      source: capability.active ? "operations.policy" : "collector.registry",
      observedAt: startedAt,
      freshness: { status: "fresh", freshUntil: null },
      scope: "host",
      confidence: "high",
      redactions: [],
      probeId: "capabilities",
    }));
    return {
      schemaVersion: "1",
      reportId: `sysdiag-${startedAt}`,
      startedAt,
      completedAt: new Date().toISOString(),
      hostScope: "local",
      platform,
      mode: "capabilities",
      summary: "Read-only capability registry for the current platform and safe operating policy.",
      observations,
      probes: [
        {
          probeId: "capabilities",
          status: "ok",
          reason: null,
          durationMs: 0,
          cost: "low",
          active: false,
          source: "collector.registry",
        },
      ],
      hypotheses: [],
      actions: [],
      limitations: [
        "Capability status describes availability policy; it does not guarantee every optional source is readable.",
      ],
      sources: sourceList(),
    };
  });
}

function writeJson(value: unknown): Effect.Effect<void, unknown, Stdio.Stdio> {
  return Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio;
    // Pretty-printed by design: the primary consumer is an agent reading tool
    // output, not a byte-counting pipe. The JSON stays valid for jq either way.
    const text = `${JSON.stringify(value, null, 2)}\n`;
    yield* Stream.run(Stream.make(text), stdio.stdout({ endOnDone: false }));
  });
}

function errorJson(error: unknown): {
  readonly schemaVersion: "1";
  readonly error: { readonly message: string };
} {
  const message = error instanceof Error ? error.message : String(error);
  return { schemaVersion: "1", error: { message } };
}

function readJson(path: string): Effect.Effect<unknown, unknown, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const chunks = yield* Stream.runCollect(fs.stream(path, { bytesToRead: MAX_EXPLAIN_BYTES }));
    let total = 0;
    const bytes = new Uint8Array(MAX_EXPLAIN_BYTES);
    for (const chunk of chunks) {
      const remaining = MAX_EXPLAIN_BYTES - total;
      if (remaining <= 0) break;
      const copy = chunk.subarray(0, remaining);
      bytes.set(copy, total);
      total += copy.byteLength;
    }
    const text = new TextDecoder().decode(bytes.subarray(0, total));
    return yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text);
  });
}

function writeReport(report: AuditReport): Effect.Effect<void, unknown, Stdio.Stdio> {
  return encodeAuditReport(report).pipe(Effect.flatMap(writeJson));
}

const snapshot = Command.make("snapshot", {}, () =>
  collectReport("snapshot", "all").pipe(Effect.flatMap(writeReport)),
);
const doctor = Command.make("doctor", {}, () =>
  collectReport("doctor", "all").pipe(Effect.flatMap(writeReport)),
);
const capabilities = Command.make("capabilities", {}, () =>
  capabilitiesReport().pipe(Effect.flatMap(writeReport)),
);
const explain = Command.make("explain", { input: Argument.String("input") }, ({ input }) =>
  readJson(input).pipe(
    Effect.flatMap((report) => decodeAuditReport(report)),
    Effect.map((report) => ({
      schemaVersion: "1" as const,
      mode: "explain" as const,
      report,
      limitations: [
        "Evidence was read from the supplied JSON file; no host recollection was performed.",
      ],
    })),
    Effect.flatMap(writeJson),
  ),
);

function alias(name: string, selection: Exclude<ProbeSelection, "all">) {
  return Command.make(name, {}, () =>
    collectReport("snapshot", selection).pipe(Effect.flatMap(writeReport)),
  );
}

class CleanError extends Schema.TaggedError<CleanError>()("CleanError", {
  message: Schema.String,
}) {}

const clean = Command.make(
  "clean",
  { target: Argument.optional(Argument.String("target")) },
  ({ target }) => {
    const selection = resolveCleanSelection(Option.isSome(target) ? target.value : undefined);
    if ("error" in selection) return writeError(new CleanError({ message: selection.error }));
    const ids = selection.ids;
    return Effect.tryPromise({
      try: async () => {
        const platform = detectPlatform();
        const startedAt = new Date().toISOString();
        if (ids.length === 0) {
          // No target is the dry-run contract: measure, never mutate.
          const targets = await measureCleanTargets();
          const totalBytes = targets.reduce((sum, entry) => sum + entry.totalBytes, 0);
          return {
            schemaVersion: "1" as const,
            mode: "clean-plan" as const,
            startedAt,
            completedAt: new Date().toISOString(),
            platform,
            targets,
            totalBytes,
            summary: `Clean plan (no deletion performed): ${humanBytes(totalBytes)} measured. Applicable target count: ${targets.filter((entry) => entry.skippedReason === undefined).length}. Execute with \`sysdiag clean <id>\` or \`sysdiag clean all\`.`,
            limitations: [
              "Only curated remediation targets exist; arbitrary paths are never accepted.",
              "stale-permissions runs only by name, never through `all`; review it first with `sysdiag permissions`.",
              "Command targets cannot be pre-measured; their freed bytes are parsed from tool output at execution time when reported.",
            ],
          };
        }
        const outcomes = await executeClean({ ids });
        const totalFreedBytes = outcomes.reduce((sum, entry) => sum + (entry.freedBytes ?? 0), 0);
        return {
          schemaVersion: "1" as const,
          mode: "clean" as const,
          startedAt,
          completedAt: new Date().toISOString(),
          platform,
          outcomes,
          totalFreedBytes,
          summary: `Clean executed: ${humanBytes(totalFreedBytes)} verified freed. Cleaned target count: ${outcomes.filter((entry) => entry.status === "cleaned").length}. Invocation of this command is the explicit consent.`,
          limitations: [
            "Deletion targets are verified to resolve inside the user home before removal.",
            "This output is the audit record; freedBytes is omitted where the tool does not report it.",
          ],
        };
      },
      catch: (cause) =>
        new CleanError({ message: cause instanceof Error ? cause.message : String(cause) }),
    }).pipe(Effect.flatMap(writeJson));
  },
);

class PermissionsError extends Schema.TaggedError<PermissionsError>()("PermissionsError", {
  message: Schema.String,
}) {}

const permissions = Command.make("permissions", {}, () =>
  Effect.tryPromise({
    try: () => permissionsReport(),
    catch: (cause) =>
      new PermissionsError({ message: cause instanceof Error ? cause.message : String(cause) }),
  }).pipe(Effect.flatMap(writeJson)),
);

const app = Command.make("sysdiag").pipe(
  Command.withSubcommands([
    snapshot,
    doctor,
    capabilities,
    explain,
    clean,
    permissions,
    alias("cpu", "cpu-load"),
    alias("memory", "memory"),
    alias("storage", "storage"),
    alias("network", "network-interfaces"),
    alias("battery", "battery"),
    alias("processes", "processes"),
    alias("disk-usage", "disk-usage"),
    alias("pagefile", "windows.pagefile"),
    alias("power", "windows.power"),
    alias("startup", "windows.startup"),
    alias("services", "windows.services"),
    alias("updates", "windows.updates"),
    alias("security", "windows.security"),
    alias("reliability", "windows.reliability"),
    alias("devices", "windows.devices"),
    alias("registry", "windows.registry"),
    alias("wsl", "windows.wsl"),
  ]),
);

function writeError(error: unknown): Effect.Effect<void, unknown, Stdio.Stdio> {
  return Effect.gen(function* () {
    process.exitCode = 1;
    yield* writeJson(errorJson(error));
  });
}

const program = Command.runWith(app, { version: VERSION, renderErrors: false })(
  Bun.argv.slice(2),
).pipe(
  Effect.catch((error) => writeError(error)),
  Effect.provide(BunServices.layer),
);

BunRuntime.runMain({ disableErrorReporting: true })(program);
