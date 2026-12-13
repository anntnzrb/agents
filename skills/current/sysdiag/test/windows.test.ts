import { describe, expect, test } from "bun:test";
import { CONTROLLED_ENV_KEYS, WINDOWS_HOST_PREFIX, type ProbeResult } from "#domain";
import { correlateProbes } from "#correlate";
import {
  collectAll,
  collectBattery,
  collectCpuLoad,
  collectMemory,
  collectNetworkInterfaces,
  collectProcesses,
  collectStorage,
  collectSystem,
  collectWindowsDevices,
  collectWindowsHost,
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
  type CommandRunner,
  type MemoryInfo,
  type ProbeContext,
  type ProcessSnapshot,
  type SystemInfo,
} from "#probes";
import {
  buildScript,
  executableName,
  parseBatchOutput,
  parsePowerRequests,
  parseWslConfig,
  planLanes,
  psArgs,
  WindowsUnavailable,
  type SectionResult,
  type WindowsBatch,
  type WindowsSection,
} from "../src/windows.ts";
import {
  decodeProductState,
  normalizeWindowsSecurity,
  normalizeWindowsSystem,
} from "../src/windows-probes.ts";

const observedAt = "2026-01-01T00:00:00.000Z";

type BatchDocument = Omit<WindowsBatch, "via" | "shell">;

/** Trimmed and redacted from real PowerShell 5.1 output captured on a Windows
 * 11 host. The section shapes are the captured shapes; user paths are reduced
 * to %USERPROFILE% and machine-specific names are replaced. */
const batchFixture: BatchDocument = {
  meta: { psVersion: "5.1.26100.10248", psEdition: "Desktop", elevated: true },
  sections: {
    os: {
      ok: true,
      ms: 20,
      data: {
        caption: "Microsoft Windows 11 IoT Enterprise LTSC",
        version: "10.0.26100",
        build: "26100",
        ubr: 10251,
        displayVersion: "24H2",
        editionId: "IoTEnterpriseS",
        architecture: "AMD64",
        installDate: "2026-10-18T00:21:32.0000000Z",
        lastBoot: "2026-12-13T18:00:00.0000000Z",
        now: "2026-12-13T19:00:00.0000000Z",
        manufacturer: "ExampleOEM",
        model: "Example Desktop",
        pcSystemType: 1,
        hypervisorPresent: true,
        fastStartup: 1,
        hibernateEnabled: 0,
        secureBoot: 1,
        systemDrive: "C:",
        elevated: true,
      },
      missing: [],
    },
    cpu: {
      ok: true,
      ms: 20,
      data: {
        name: "12th Gen Intel(R) Core(TM) i5-12400",
        sockets: 1,
        cores: 6,
        logical: 12,
        currentMHz: 2500,
        maxMHz: 2500,
        loadPercentage: [57],
        queueLength: 0,
        threads: 4262,
        processes: 238,
      },
      missing: [],
    },
    memory: {
      ok: true,
      ms: 20,
      data: {
        totalBytes: 34087788544,
        freeBytes: 18006315008,
        commitLimitBytes: 36235272192,
        commitFreeBytes: 15152177152,
        pagingFilesBytes: 2147483648,
        pagingFilesFreeBytes: 2032730112,
        availableBytes: 17999585280,
        committedBytes: 21079244800,
        perfCommitLimitBytes: 36235272192,
        cacheBytes: 649547776,
        poolNonpagedBytes: 596688896,
        poolPagedBytes: 545304576,
        modifiedPageListBytes: 240594944,
        standbyBytes: 11507929088,
        pagesPerSec: 0,
      },
      missing: [],
    },
    pagefile: {
      ok: true,
      ms: 20,
      data: {
        automaticManaged: true,
        usage: [
          {
            path: "C:\\pagefile.sys",
            allocatedMB: 2048,
            currentUsageMB: 109,
            peakUsageMB: 114,
            temporary: false,
          },
        ],
        settings: [],
        registryPagingFiles: ["?:\\pagefile.sys"],
        clearAtShutdown: 0,
        crashDumpEnabled: 3,
      },
      missing: [],
    },
    processes: {
      ok: true,
      ms: 20,
      data: {
        rows: [
          {
            pid: 0,
            ppid: 0,
            name: "System Idle Process",
            path: "",
            elapsedSeconds: 600,
            cpuSeconds: 12000,
            workingSetBytes: 8192,
            privateBytes: 61440,
            handles: 0,
            threads: 36,
            sessionId: 0,
          },
          {
            pid: 4,
            ppid: 0,
            name: "System",
            path: "",
            elapsedSeconds: 600,
            cpuSeconds: 12,
            workingSetBytes: 3923968,
            privateBytes: 53248,
            handles: 5040,
            threads: 333,
            sessionId: 0,
          },
          {
            pid: 5204,
            ppid: 900,
            name: "chrome.exe",
            path: "%USERPROFILE%\\AppData\\Local\\imput\\Helium\\Application\\chrome.exe",
            elapsedSeconds: 600,
            cpuSeconds: 30,
            workingSetBytes: 325681152,
            privateBytes: 211730432,
            handles: 1523,
            threads: 46,
            sessionId: 1,
          },
          {
            pid: 16132,
            ppid: 5204,
            name: "chrome.exe",
            path: "%USERPROFILE%\\AppData\\Local\\imput\\Helium\\Application\\chrome.exe",
            elapsedSeconds: 600,
            cpuSeconds: 0,
            workingSetBytes: 10838016,
            privateBytes: 2600960,
            handles: 188,
            threads: 7,
            sessionId: 1,
          },
          {
            pid: 10088,
            ppid: 9980,
            name: "vmmemWSL",
            path: "",
            elapsedSeconds: 600,
            cpuSeconds: 80,
            workingSetBytes: 2515726336,
            privateBytes: 2582740992,
            handles: 1,
            threads: 67,
            sessionId: 0,
          },
        ],
      },
      missing: [],
    },
    disks: {
      ok: true,
      ms: 20,
      data: {
        systemDrive: "C:",
        logical: [
          {
            drive: "C:",
            driveType: 3,
            fileSystem: "NTFS",
            sizeBytes: 511058112512,
            freeBytes: 53865791488,
          },
        ],
        physical: [
          {
            name: "Example NVMe SSD",
            mediaType: "SSD",
            busType: "NVMe",
            health: "Healthy",
            operational: ["OK"],
            sizeBytes: 512110190592,
          },
        ],
      },
      missing: [],
    },
    storage: {
      ok: true,
      ms: 20,
      data: {
        systemFiles: { "pagefile.sys": null, "hiberfil.sys": null, "swapfile.sys": null },
        memoryDumpBytes: null,
        minidumps: { count: 0, latest: null },
        windowsOldPresent: false,
      },
      missing: [],
    },
    network: {
      ok: true,
      ms: 20,
      data: {
        adapters: [
          {
            name: "Ethernet",
            description: "Example 2.5GbE Controller",
            status: "Up",
            linkSpeedBps: 1000000000,
            mediaType: "802.3",
            virtual: false,
            mtu: 1500,
          },
          {
            name: "vEthernet (WSL)",
            description: "Hyper-V Virtual Ethernet Adapter",
            status: "Up",
            linkSpeedBps: 10000000000,
            mediaType: "802.3",
            virtual: true,
            mtu: 1500,
          },
        ],
        proxyEnabled: 0,
      },
      missing: [],
    },
    battery: {
      ok: true,
      ms: 20,
      data: { batteries: [], designedCapacity: [], fullChargedCapacity: [], cycleCount: [] },
      missing: [],
    },
    power: {
      ok: true,
      ms: 20,
      data: {
        activePlan: "High performance",
        fastStartup: 1,
        hibernateEnabled: 0,
        thermalZones: [
          {
            zone: "\\_TZ.TZ00",
            temperatureKelvin: 301,
            passiveLimitPercent: 100,
            throttleReasons: 0,
          },
        ],
        requestsLines: [
          "DISPLAY:",
          "None.",
          "",
          "SYSTEM:",
          "[DRIVER] Legacy Kernel Caller",
          "",
          "AWAYMODE:",
          "None.",
          "",
          "EXECUTION:",
          "None.",
          "",
          "PERFBOOST:",
          "None.",
          "",
          "ACTIVELOCKSCREEN:",
          "None.",
          "",
        ],
        requestsExitCode: 0,
      },
      missing: [],
    },
    startup: {
      ok: true,
      ms: 20,
      data: {
        entries: [
          {
            location: "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run",
            name: "SecurityHealth",
            command: "C:\\WINDOWS\\system32\\SecurityHealthSystray.exe",
          },
          {
            location: "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run",
            name: "Everything",
            command: '"C:\\Program Files\\Everything\\Everything.exe" -startup',
          },
          {
            location: "HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run",
            name: "Discord",
            command: "C:\\ProgramData\\SquirrelMachineInstalls\\Discord.exe --checkInstall",
          },
          {
            location: "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
            name: "Bitwarden",
            command:
              '"%USERPROFILE%\\AppData\\Local\\Programs\\Bitwarden\\Bitwarden.exe" --autostart',
          },
          { location: "StartupFolder", name: "Tailscale.lnk", command: "Tailscale.lnk" },
        ],
        disabledNames: ["Steam", "Everything", "Discord", "Tailscale.lnk"],
        scheduledTasks: {
          total: 259,
          thirdParty: 4,
          thirdPartyEnabled: 3,
          names: ["ExampleUpdater", "CreateExplorerShellUnelevatedTask", "ExampleDaemon"],
        },
      },
      missing: [],
    },
    services: {
      ok: true,
      ms: 20,
      data: {
        total: 289,
        running: 104,
        automatic: 66,
        automaticNotRunning: [
          {
            name: "edgeupdate",
            displayName: "Microsoft Edge Update Service (edgeupdate)",
            state: "Stopped",
            exitCode: 0,
            serviceExitCode: 0,
            delayed: true,
          },
          {
            name: "MapsBroker",
            displayName: "Downloaded Maps Manager",
            state: "Stopped",
            exitCode: 50,
            serviceExitCode: 0,
            delayed: true,
          },
        ],
      },
      missing: [],
    },
    updates: {
      ok: true,
      ms: 20,
      data: {
        rebootPendingCbs: false,
        rebootRequiredWu: false,
        pendingFileRenames: 2,
        hotfixCount: 3,
        latestHotfixDate: "2026-12-12T05:00:00.0000000Z",
        latestHotfixId: "KB5143579",
        updateServiceStartType: "Manual",
        pausedUntil: null,
      },
      missing: [],
    },
    security: {
      ok: true,
      ms: 20,
      data: {
        defender: {
          serviceEnabled: true,
          antivirusEnabled: true,
          realTimeProtectionEnabled: true,
          signatureAgeDays: 0,
          quickScanAgeDays: 0,
          tamperProtected: true,
          runningMode: "Normal",
        },
        antivirusProducts: [{ name: "Windows Defender", productState: 397568 }],
        firewallProfiles: [
          { profile: "Domain", enabled: "True" },
          { profile: "Private", enabled: "True" },
          { profile: "Public", enabled: "True" },
        ],
        uacEnabled: 1,
        uacConsentPromptBehaviorAdmin: 0,
        secureBoot: 1,
        systemDriveBitLocker: 2,
      },
      missing: [],
    },
    reliability: {
      ok: true,
      ms: 20,
      data: {
        windowDays: 7,
        kernelPower41: { count: 1, latest: "2026-12-08T02:24:10.2479220Z", capped: false },
        unexpectedShutdown6008: { count: 1, latest: "2026-12-08T02:24:17.8093133Z", capped: false },
        bugcheck1001: { count: 0, latest: null, capped: false },
        whea: { count: 2, latest: "2026-12-08T14:31:37.5684673Z", capped: false },
        resourceExhaustion2004: { count: 0, latest: null, capped: false },
        diskErrors: { count: 27, latest: "2026-12-13T18:58:13.5212846Z", capped: false },
        appCrashes: { count: 1, latest: "2026-12-07T23:23:35.7204086Z", capped: false },
        appCrashTop: [{ app: "powershell.exe", count: 1 }],
        appHangs: { count: 1, latest: "2026-12-13T19:05:07.6648352Z", capped: false },
        appHangTop: [{ app: "dllhost.exe", count: 1 }],
      },
      missing: [],
    },
    devices: {
      ok: true,
      ms: 20,
      data: {
        problemDevices: [
          {
            name: "HID-compliant game controller",
            pnpClass: "HIDClass",
            errorCode: 22,
            present: true,
          },
          { name: "RAID Controller", pnpClass: "", errorCode: 28, present: true },
        ],
      },
      missing: [],
    },
    registry: {
      ok: true,
      ms: 20,
      data: {
        profileListBakCount: 0,
        orphanProfileCount: 0,
        uninstallEntryCount: 94,
        orphanUninstallCount: 1,
        orphanUninstallNames: ["Example Removed Game"],
        imageFileDebuggers: [],
        longPathsEnabled: 1,
        hiveBytes: {
          SOFTWARE: 100401152,
          SYSTEM: 18612224,
          COMPONENTS: 68419584,
          "NTUSER.DAT": 1835008,
          "UsrClass.dat": 1835008,
        },
      },
      missing: [],
    },
    wsl: {
      ok: true,
      ms: 20,
      data: {
        distributions: [
          {
            name: "nixos-wsl",
            version: 2,
            isDefault: true,
            vhdPath:
              "%USERPROFILE%\\AppData\\Local\\wsl\\{5ce00c76-9760-447f-b179-d4423719c546}\\ext4.vhdx",
            vhdBytes: 37636538368,
            sparse: true,
          },
        ],
        wslconfig:
          "[wsl2]\nnetworkingMode=mirrored\ndnsTunneling=true\nautoProxy=true\n\n[experimental]\nautoMemoryReclaim=gradual\nsparseVhd=true\nhostAddressLoopback=true\n",
      },
      missing: [],
    },
  },
};

function cloneBatch(): BatchDocument {
  return JSON.parse(JSON.stringify(batchFixture)) as BatchDocument;
}

function requestedSections(input: string | undefined): WindowsSection[] {
  const list = /foreach \(\$name in @\(([^)]*)\)\)/.exec(input ?? "")?.[1] ?? "";
  return [...list.matchAll(/'([^']+)'/g)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1] as WindowsSection],
  );
}

interface RunnerCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly input?: string;
}

function makeBatchRunner(
  mutate?: (
    sections: Partial<Record<WindowsSection, SectionResult>>,
    requested: WindowsSection[],
  ) => void,
): { calls: RunnerCall[]; runCommand: CommandRunner } {
  const calls: RunnerCall[] = [];
  const runCommand: CommandRunner = async (command, args, _timeoutMs, input) => {
    calls.push({ command, args: [...args], ...(input === undefined ? {} : { input }) });
    const batch = cloneBatch();
    const requested = requestedSections(input);
    const sections: Partial<Record<WindowsSection, SectionResult>> = {};
    for (const name of requested) {
      const result = batch.sections[name];
      if (result !== undefined) sections[name] = result;
    }
    mutate?.(sections, requested);
    return {
      stdout: `<# noisy host banner #>\n${JSON.stringify({ meta: batch.meta, sections })}`,
      stderr: "",
      exitCode: 0,
    };
  };
  return { calls, runCommand };
}

function win32Context(runCommand: CommandRunner): ProbeContext {
  return { platform: "win32", runCommand, windowsHost: { via: "native", shell: "powershell.exe" } };
}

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

function memoryData(overrides: Partial<MemoryInfo> = {}): MemoryInfo {
  return {
    totalBytes: 100 * 1024 ** 3,
    freeBytes: 50 * 1024 ** 3,
    availableBytes: 80 * 1024 ** 3,
    source: "fixture",
    ...overrides,
  };
}

function windowsSystem(overrides: Partial<SystemInfo> = {}): SystemInfo {
  return {
    platform: "win32",
    arch: "amd64",
    kernel: "10.0.26100",
    hostname: "redacted",
    runtime: "bun",
    runtimeVersion: "test",
    uptimeSeconds: 3600,
    ...overrides,
  };
}

function snapshotWithVmmem(key: string): ProcessSnapshot {
  return {
    totalCount: 1,
    cpuSemantic: "lifetime-average",
    topByCpu: [],
    topByMemory: [],
    groups: [
      {
        key,
        processCount: 1,
        totalResidentBytes: 4 * 1024 ** 3,
        totalCpuPercent: 3,
        maxResidentBytes: 4 * 1024 ** 3,
      },
    ],
  };
}

describe("windows batch script and lanes", () => {
  test("parseBatchOutput tolerates leading noise before the JSON document", () => {
    const document = {
      meta: { psVersion: "5.1", psEdition: "Desktop" },
      sections: { memory: { ok: true, data: { totalBytes: 1 } } },
    };
    const parsed = parseBatchOutput(`noise from a profile\n${JSON.stringify(document)}`);
    expect(parsed.meta.psVersion).toBe("5.1");
    expect(parsed.sections.memory?.ok).toBe(true);
  });

  test("planLanes uses non-zero lanes for expensive sections and preserves request order", () => {
    expect(
      planLanes([
        "os",
        "security",
        "memory",
        "disks",
        "cpu",
        "network",
        "startup",
        "updates",
        "pagefile",
      ]),
    ).toEqual([
      ["os", "memory", "pagefile"],
      ["security"],
      ["disks", "cpu"],
      ["network", "startup", "updates"],
    ]);
  });

  test("buildScript requests each section and contains no template hazards", () => {
    const script = buildScript(["memory", "processes", "security"]);
    expect(script).toContain("function S_memory");
    expect(script).toContain("function S_processes");
    expect(script).toContain("function S_security");
    expect(script).toContain("@('memory','processes','security')");
    expect(script).not.toContain("`");
    expect(script).not.toContain("${");
  });

  test("controlled child environment allowlists executable resolution inside child shells", () => {
    expect(CONTROLLED_ENV_KEYS).toContain("PATHEXT");
    expect(CONTROLLED_ENV_KEYS).toContain("ComSpec");
  });
});

describe("windows batching", () => {
  test("same-tick memory, process, and pagefile probes share one lane process", async () => {
    const { calls, runCommand } = makeBatchRunner();
    const context = win32Context(runCommand);
    const [memory, processes, pagefile] = await Promise.all([
      collectMemory(context),
      collectProcesses(context),
      collectWindowsPagefile(context),
    ]);

    expect(memory.status).toBe("ok");
    expect(processes.status).toBe("ok");
    expect(pagefile.status).toBe("ok");
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.command).toBe("powershell.exe");
    expect(call?.args).toEqual(psArgs());
    expect(call?.input).toBeDefined();
    expect(call?.input).toContain("'memory'");
    expect(call?.input).toContain("'processes'");
    expect(call?.input).toContain("'pagefile'");
    expect(requestedSections(call?.input).sort()).toEqual(["memory", "pagefile", "processes"]);
  });
});

describe("windows host collection from WSL", () => {
  test("prefixes generic host probes while keeping Windows-only probe ids", async () => {
    const { runCommand } = makeBatchRunner();
    const results = await collectWindowsHost({
      platform: "linux",
      runCommand,
      windowsHost: { via: "wsl-interop", shell: "powershell.exe" },
    });
    const ids = results.map((result) => result.probeId);

    expect(ids).toContain(`${WINDOWS_HOST_PREFIX}system`);
    expect(ids).toContain(`${WINDOWS_HOST_PREFIX}memory`);
    expect(ids).toContain(`${WINDOWS_HOST_PREFIX}processes`);
    expect(ids).toContain("windows.pagefile");
    expect(ids).toContain("windows.wsl");
    expect(ids.some((id) => id.startsWith(`${WINDOWS_HOST_PREFIX}windows.`))).toBe(false);
    expect(
      results.find((result) => result.probeId === `${WINDOWS_HOST_PREFIX}system`)?.data,
    ).toMatchObject({
      distributionId: "windows",
      windows: { via: "wsl-interop" },
    });
  });
});

describe("windows generic collectors", () => {
  test("normalize the redacted real batch into the documented sysdiag shapes", async () => {
    const { runCommand } = makeBatchRunner();
    const context = win32Context(runCommand);
    const [system, cpu, memory, processes, storage, network, battery] = await Promise.all([
      collectSystem(context),
      collectCpuLoad(context),
      collectMemory(context),
      collectProcesses(context),
      collectStorage(context),
      collectNetworkInterfaces(context),
      collectBattery(context),
    ]);

    expect(system.status).toBe("ok");
    expect(system.data).toMatchObject({
      distributionId: "windows",
      osVersion: "26100.10251",
      uptimeSeconds: 3600,
      windows: { fastStartup: true, hibernateEnabled: false, secureBoot: true, via: "native" },
    });

    expect(cpu.status).toBe("ok");
    expect(cpu.data).toMatchObject({
      logicalCpus: 12,
      physicalCpus: 6,
      loadAverage: [],
      processorQueueLength: 0,
      loadPercentSample: 57,
    });

    expect(memory.status).toBe("ok");
    expect(memory.data).toMatchObject({
      totalBytes: 34087788544,
      availableBytes: 17999585280,
      commitLimitBytes: 36235272192,
      committedBytes: 21079244800,
      swapTotalBytes: 2147483648,
      swapUsedBytes: 114753536,
      swapFreeBytes: 2032730112,
    });

    expect(processes.status).toBe("ok");
    expect(processes.data?.totalCount).toBe(4);
    expect(processes.data?.topByMemory.some((row) => row.pid === 0)).toBe(false);
    const chrome = processes.data?.topByMemory.find((row) => row.pid === 5204);
    expect(chrome).toMatchObject({ cpuPercent: 5, sessionId: 1 });
    expect(processes.data?.groups.some((group) => group.key === "chrome.exe")).toBe(true);

    expect(storage.status).toBe("ok");
    expect(storage.data?.find((volume) => volume.mount === "C:")).toMatchObject({
      filesystem: "NTFS",
      system: true,
      usedPercent: 89,
    });

    expect(network.status).toBe("ok");
    expect(network.data?.length).toBe(2);
    for (const iface of network.data ?? []) {
      expect(iface.addresses).toBe(0);
      expect(iface.families).toEqual([]);
    }

    expect(battery).toMatchObject({
      status: "skipped",
      reason: "no battery reported by Win32_Battery",
    });
    expect(battery.data).toBeUndefined();
  });
});

describe("windows-only collectors", () => {
  test("normalize every Windows-only fixture section", async () => {
    const { runCommand } = makeBatchRunner();
    const context = win32Context(runCommand);
    const [
      pagefile,
      storage,
      power,
      startup,
      services,
      updates,
      security,
      reliability,
      devices,
      registry,
      wsl,
    ] = await Promise.all([
      collectWindowsPagefile(context),
      collectWindowsStorage(context),
      collectWindowsPower(context),
      collectWindowsStartup(context),
      collectWindowsServices(context),
      collectWindowsUpdates(context),
      collectWindowsSecurity(context),
      collectWindowsReliability(context),
      collectWindowsDevices(context),
      collectWindowsRegistry(context),
      collectWindowsWsl(context),
    ]);

    for (const result of [
      pagefile,
      storage,
      power,
      startup,
      services,
      updates,
      security,
      reliability,
      devices,
      registry,
      wsl,
    ]) {
      expect(result.status).toBe("ok");
    }

    expect(pagefile.data?.files[0]).toMatchObject({
      path: "C:\\pagefile.sys",
      allocatedBytes: 2048 * 1024 ** 2,
      currentUsageBytes: 109 * 1024 ** 2,
    });
    expect(pagefile.data).toMatchObject({
      automaticManaged: true,
      clearAtShutdown: false,
      crashDumpType: 3,
    });

    expect(storage.data?.systemFiles).toEqual({});
    expect(storage.data?.physicalDisks[0]).toMatchObject({
      name: "Example NVMe SSD",
      mediaType: "SSD",
      health: "Healthy",
    });

    expect(power.data).toMatchObject({
      activePlan: "High performance",
      fastStartup: true,
      hibernateEnabled: false,
    });
    expect(power.data?.requests?.some((request) => request.requesterType === "DRIVER")).toBe(true);

    expect(startup.data?.enabledCount).toBe(2);
    expect(startup.data?.entries.find((entry) => entry.name === "Everything")).toMatchObject({
      executable: "Everything.exe",
      enabled: false,
    });
    expect(startup.data?.entries.find((entry) => entry.name === "Discord")?.executable).toBe(
      "Discord.exe",
    );
    expect(startup.data?.entries.find((entry) => entry.name === "Tailscale.lnk")?.executable).toBe(
      "Tailscale.lnk",
    );

    expect(services.data).toMatchObject({ total: 289, running: 104, automatic: 66 });
    expect(services.data?.automaticNotRunning).toHaveLength(2);

    expect(updates.data).toMatchObject({
      rebootPending: false,
      rebootSignals: [],
      pendingFileRenames: 2,
      latestHotfixId: "KB5143579",
    });

    expect(security.data?.antivirusProducts[0]).toMatchObject({
      name: "Windows Defender",
      enabled: true,
      upToDate: true,
    });
    expect(security.data).toMatchObject({
      uacEnabled: true,
      uacSilentAdminElevation: true,
      systemDriveBitLocker: "off",
    });

    expect(reliability.data?.diskErrors?.count).toBe(27);
    expect(reliability.data?.appCrashTop[0]).toEqual({ app: "powershell.exe", count: 1 });

    expect(devices.data?.problemDevices).toHaveLength(2);
    expect(devices.data?.problemDevices.some((device) => device.errorCode === 28)).toBe(true);

    expect(registry.data).toMatchObject({
      orphanUninstallCount: 1,
      orphanUninstallNames: ["Example Removed Game"],
      longPathsEnabled: true,
    });
    expect(registry.data?.hiveBytes["SOFTWARE"]).toBe(100401152);

    expect(wsl.data?.distributions[0]).toMatchObject({
      name: "nixos-wsl",
      vhdPath:
        "%USERPROFILE%\\AppData\\Local\\wsl\\{5ce00c76-9760-447f-b179-d4423719c546}\\ext4.vhdx",
      sparse: true,
    });
    expect(wsl.data?.wslconfig).toMatchObject({
      "wsl2.networkingmode": "mirrored",
      "experimental.sparsevhd": "true",
      "experimental.automemoryreclaim": "gradual",
    });
    expect(wsl.data?.wslconfig).not.toHaveProperty("experimental.hostaddressloopback");
  });
});

describe("windows failure semantics", () => {
  test("a failed primary section makes its probe an error with the section message", async () => {
    const { runCommand } = makeBatchRunner((sections) => {
      sections.memory = { ok: false, error: "CIM memory query exploded" };
    });
    const result = await collectMemory(win32Context(runCommand));
    expect(result.status).toBe("error");
    expect(result.reason).toContain("memory: CIM memory query exploded");
  });

  test("a missing sub-source makes its probe limited", async () => {
    const { runCommand } = makeBatchRunner((sections) => {
      const memory = sections.memory;
      if (memory !== undefined)
        sections.memory = { ...memory, missing: ["Win32_PerfFormattedData_PerfOS_Memory"] };
    });
    const result = await collectMemory(win32Context(runCommand));
    expect(result.status).toBe("limited");
    expect(result.reason).toContain("Win32_PerfFormattedData_PerfOS_Memory");
    expect(result.data?.totalBytes).toBe(34087788544);
  });

  test("WindowsUnavailable from the runner marks probes skipped", async () => {
    const runCommand: CommandRunner = async () => {
      throw new WindowsUnavailable("powershell.exe not found");
    };
    const result = await collectMemory(win32Context(runCommand));
    expect(result).toMatchObject({ status: "skipped", reason: "powershell.exe not found" });
  });

  test("one generic lane failure marks only that lane's sections failed", async () => {
    const calls: RunnerCall[] = [];
    const runCommand: CommandRunner = async (command, args, _timeoutMs, input) => {
      calls.push({ command, args: [...args], ...(input === undefined ? {} : { input }) });
      if (requestedSections(input).includes("security"))
        throw new Error("Defender module exploded");
      const batch = cloneBatch();
      const sections: Partial<Record<WindowsSection, SectionResult>> = {};
      for (const name of requestedSections(input)) {
        const result = batch.sections[name];
        if (result !== undefined) sections[name] = result;
      }
      return { stdout: JSON.stringify({ meta: batch.meta, sections }), stderr: "", exitCode: 0 };
    };
    const context = win32Context(runCommand);
    const [memory, security] = await Promise.all([
      collectMemory(context),
      collectWindowsSecurity(context),
    ]);

    expect(calls).toHaveLength(2);
    expect(memory.status).toBe("ok");
    expect(security.status).toBe("error");
    expect(security.reason).toContain("security: Defender module exploded");
  });
});

describe("windows normalizer edge cases", () => {
  test("executableName handles quoted paths, unquoted paths with spaces, arguments, and links", () => {
    expect(executableName('"C:\\Program Files\\X\\x.exe" --flag')).toBe("x.exe");
    expect(executableName("C:\\Program Files\\X\\x.exe --flag")).toBe("x.exe");
    expect(executableName("rundll32.exe a,b")).toBe("rundll32.exe");
    expect(executableName("Tailscale.lnk")).toBe("Tailscale.lnk");
    expect(executableName('"C:\\Users\\example\\Startup\\Tailscale.lnk"')).toBe("Tailscale.lnk");
  });

  test("parseWslConfig keeps allowlisted keys by section and strips comments", () => {
    const parsed = parseWslConfig(
      [
        "[wsl2]",
        "memory=8GB # cap the VM",
        "processors=4 ; leave host cores",
        "kernel=C:\\Users\\example\\custom-vmlinux",
        "networkingMode=mirrored",
        "",
        "[experimental]",
        "sparseVhd=true",
        "hostAddressLoopback=true",
        "autoMemoryReclaim=gradual # reclaim",
      ].join("\n"),
    );
    expect(parsed).toEqual({
      "wsl2.memory": "8GB",
      "wsl2.processors": "4",
      "wsl2.networkingmode": "mirrored",
      "experimental.sparsevhd": "true",
      "experimental.automemoryreclaim": "gradual",
    });
  });

  test("parsePowerRequests maps localized section headers by position and keeps basenames", () => {
    const requests = parsePowerRequests([
      "PANTALLA:",
      "[PROCESS] \\Device\\HarddiskVolume3\\Windows\\foo.exe",
      "",
      "SISTEMA:",
      "Ninguno.",
      "",
      "MODO DE AUSENCIA:",
      "Ninguno.",
      "",
      "EJECUCIÓN:",
      "[PROCESS] C:\\Windows\\System32\\bar.exe",
      "",
      "PERFBOOST:",
      "Ninguno.",
      "",
      "ACTIVELOCKSCREEN:",
      "Ninguno.",
    ]);
    expect(requests).toEqual([
      { kind: "display", requesterType: "PROCESS", requester: "foo.exe" },
      { kind: "execution", requesterType: "PROCESS", requester: "bar.exe" },
    ]);
  });

  test("decodeProductState decodes enabled/up-to-date and disabled states", () => {
    expect(decodeProductState(397568)).toEqual({ enabled: true, upToDate: true });
    expect(decodeProductState(393472)).toEqual({ enabled: false, upToDate: true });
  });

  test("registry DWORD flags normalize 1, 0, and null distinctly", () => {
    const system = normalizeWindowsSystem(
      {
        build: "26100",
        ubr: 10251,
        architecture: "AMD64",
        version: "10.0.26100",
        lastBoot: "2026-12-13T18:00:00.0000000Z",
        now: "2026-12-13T19:00:00.0000000Z",
        fastStartup: 1,
        hibernateEnabled: 0,
        secureBoot: null,
      },
      {},
      "native",
      "test",
    );
    expect(system.windows).toMatchObject({ fastStartup: true, hibernateEnabled: false });
    expect(system.windows?.secureBoot).toBeUndefined();

    const security = normalizeWindowsSecurity({
      antivirusProducts: [],
      firewallProfiles: [],
      uacEnabled: 1,
      secureBoot: 0,
    });
    expect(security.uacEnabled).toBe(true);
    expect(security.secureBoot).toBe(false);
  });
});

describe("windows correlation", () => {
  test("commit-charge-high is medium at 85 percent and high at 95 percent", () => {
    const cases = [
      { committedBytes: 85 * 1024 ** 3, commitLimitBytes: 100 * 1024 ** 3, confidence: "medium" },
      { committedBytes: 95 * 1024 ** 3, commitLimitBytes: 100 * 1024 ** 3, confidence: "high" },
    ] as const;
    for (const value of cases) {
      const result = correlateProbes([probeFixture("memory", memoryData(value))], observedAt);
      const hypothesis = result.hypotheses.find(
        (candidate) => candidate.id === "memory.commit-charge-high",
      );
      expect(hypothesis?.confidence).toBe(value.confidence);
    }
    const below = correlateProbes(
      [
        probeFixture(
          "memory",
          memoryData({ committedBytes: 84 * 1024 ** 3, commitLimitBytes: 100 * 1024 ** 3 }),
        ),
      ],
      observedAt,
    );
    expect(below.hypotheses.some((candidate) => candidate.id === "memory.commit-charge-high")).toBe(
      false,
    );
  });

  test("pagefile-disabled fires when no paging file is active", () => {
    const result = correlateProbes(
      [probeFixture("windows.pagefile", { automaticManaged: false, files: [], settings: [] })],
      observedAt,
    );
    expect(
      result.hypotheses.some((candidate) => candidate.id === "windows.pagefile-disabled"),
    ).toBe(true);
  });

  test("Fast Startup with three days of uptime fires the stale-kernel hypothesis", () => {
    const result = correlateProbes(
      [
        probeFixture(
          "system",
          windowsSystem({
            uptimeSeconds: 3 * 86400,
            windows: { via: "native", fastStartup: true, lastBoot: "2025-12-29T00:00:00.000Z" },
          }),
        ),
      ],
      observedAt,
    );
    expect(
      result.hypotheses.some((candidate) => candidate.id === "system.fast-startup-stale-kernel"),
    ).toBe(true);
  });

  test("reboot-pending fires for servicing signals but not for pending file renames alone", () => {
    for (const signal of [
      "Component Based Servicing RebootPending",
      "Windows Update RebootRequired",
    ]) {
      const result = correlateProbes(
        [
          probeFixture("windows.updates", {
            rebootPending: true,
            rebootSignals: [signal],
            pendingFileRenames: 0,
          }),
        ],
        observedAt,
      );
      expect(result.hypotheses.some((candidate) => candidate.id === "windows.reboot-pending")).toBe(
        true,
      );
    }

    const renameOnly = correlateProbes(
      [
        probeFixture("windows.updates", {
          rebootPending: false,
          rebootSignals: [],
          pendingFileRenames: 2,
        }),
      ],
      observedAt,
    );
    expect(
      renameOnly.hypotheses.some((candidate) => candidate.id === "windows.reboot-pending"),
    ).toBe(false);
    expect(
      renameOnly.summaryFacts.some((fact) => fact.includes("pending file rename count: 2")),
    ).toBe(true);
  });

  test("disk-errors fires from the reliability disk error count", () => {
    const result = correlateProbes(
      [
        probeFixture("windows.reliability", {
          windowDays: 7,
          diskErrors: { count: 3 },
          appCrashTop: [],
          appHangTop: [],
        }),
      ],
      observedAt,
    );
    expect(result.hypotheses.some((candidate) => candidate.id === "windows.disk-errors")).toBe(
      true,
    );
  });

  test("corrected-only WHEA is low confidence and fatal WHEA is high confidence", () => {
    const corrected = correlateProbes(
      [
        probeFixture("windows.reliability", {
          windowDays: 7,
          whea: { count: 2 },
          wheaFatal: { count: 0 },
          appCrashTop: [],
          appHangTop: [],
        }),
      ],
      observedAt,
    );
    expect(
      corrected.hypotheses.find((candidate) => candidate.id === "windows.hardware-errors")
        ?.confidence,
    ).toBe("low");

    const fatal = correlateProbes(
      [
        probeFixture("windows.reliability", {
          windowDays: 7,
          whea: { count: 2 },
          wheaFatal: { count: 1 },
          appCrashTop: [],
          appHangTop: [],
        }),
      ],
      observedAt,
    );
    expect(
      fatal.hypotheses.find((candidate) => candidate.id === "windows.hardware-errors")?.confidence,
    ).toBe("high");
  });

  test("device problem codes 22 and 45 are ignored while code 28 fires", () => {
    const benign = correlateProbes(
      [
        probeFixture("windows.devices", {
          problemDevices: [
            { name: "disabled audio endpoint", errorCode: 22 },
            { name: "remembered controller", errorCode: 45, present: false },
          ],
        }),
      ],
      observedAt,
    );
    expect(benign.hypotheses.some((candidate) => candidate.id === "windows.device-problems")).toBe(
      false,
    );

    const missingDriver = correlateProbes(
      [
        probeFixture("windows.devices", {
          problemDevices: [
            { name: "disabled audio endpoint", errorCode: 22 },
            { name: "RAID Controller", errorCode: 28 },
          ],
        }),
      ],
      observedAt,
    );
    const hypothesis = missingDriver.hypotheses.find(
      (candidate) => candidate.id === "windows.device-problems",
    );
    expect(hypothesis?.statement).toContain("RAID Controller (code 28)");
    expect(hypothesis?.statement).not.toContain("remembered controller");
  });

  test("automatic services with exit 1077 are ignored", () => {
    const result = correlateProbes(
      [
        probeFixture("windows.services", {
          automaticNotRunning: [{ name: "TriggerStartService", state: "Stopped", exitCode: 1077 }],
        }),
      ],
      observedAt,
    );
    expect(result.hypotheses.some((candidate) => candidate.id === "windows.services-failed")).toBe(
      false,
    );
  });

  test("WSL vhd bloat fires for a non-sparse 40 GB disk but not a sparse one", () => {
    const nonSparse = correlateProbes(
      [
        probeFixture("windows.wsl", {
          distributions: [{ name: "nixos-wsl", vhdBytes: 40 * 1024 ** 3, sparse: false }],
          wslconfig: null,
        }),
      ],
      observedAt,
    );
    expect(
      nonSparse.hypotheses.some((candidate) => candidate.id === "windows.wsl-vhd-bloat.nixos-wsl"),
    ).toBe(true);
    const action = nonSparse.actions.find(
      (candidate) => candidate.id === "windows.wsl-sparse.nixos-wsl",
    );
    expect(action?.description).toContain("experimental");
    expect(action?.description).toContain("wsl --version");
    expect(action?.description).toContain("release notes");
    expect(action?.description).toContain("wsl --export");

    const sparse = correlateProbes(
      [
        probeFixture("windows.wsl", {
          distributions: [{ name: "nixos-wsl", vhdBytes: 40 * 1024 ** 3, sparse: true }],
          wslconfig: null,
        }),
      ],
      observedAt,
    );
    expect(
      sparse.hypotheses.some((candidate) => candidate.id === "windows.wsl-vhd-bloat.nixos-wsl"),
    ).toBe(false);
  });

  test("root summary uses df usedPercent instead of counting reserved blocks", () => {
    const reservedBlocks = {
      filesystem: "/dev/root",
      mount: "/",
      capacityBytes: 1000 * 1024 ** 3,
      usedBytes: 40 * 1024 ** 3,
      availableBytes: 910 * 1024 ** 3,
      usedPercent: 4,
    };
    const probed = correlateProbes([probeFixture("storage", [reservedBlocks])], observedAt);
    expect(probed.summaryFacts).toContain("root volume 4% used");
    expect(probed.summaryFacts).not.toContain("root volume 9% used");

    const { usedPercent: _usedPercent, ...withoutUsedPercent } = reservedBlocks;
    const fallback = correlateProbes([probeFixture("storage", [withoutUsedPercent])], observedAt);
    expect(fallback.summaryFacts).toContain("root volume 4% used");

    const lowSpace = correlateProbes(
      [
        probeFixture("storage", [
          {
            ...reservedBlocks,
            capacityBytes: 100 * 1024 ** 3,
            usedBytes: 40 * 1024 ** 3,
            availableBytes: 10 * 1024 ** 3,
          },
        ]),
      ],
      observedAt,
    );
    expect(lowSpace.hypotheses.some((candidate) => candidate.id === "root-volume-low-space")).toBe(
      true,
    );
  });

  test("low-space disk-usage actions are platform-neutral and WSL-aware", () => {
    const systemFor = (platform: NodeJS.Platform): SystemInfo => ({
      platform,
      arch: "amd64",
      kernel: "test",
      hostname: "redacted",
      runtime: "bun",
      runtimeVersion: "test",
      uptimeSeconds: 3600,
    });
    const windowsVolume = {
      filesystem: "NTFS",
      mount: "C:",
      system: true,
      capacityBytes: 100 * 1024 ** 3,
      availableBytes: 1024 ** 3,
    };
    const windowsResult = correlateProbes(
      [probeFixture("system", systemFor("win32")), probeFixture("storage", [windowsVolume])],
      observedAt,
    );
    expect(
      windowsResult.actions.find((candidate) => candidate.id === "scan-disk-usage")?.description,
    ).toContain("profile, AppData, system drive, ProgramData, Recycle Bin");

    const unixVolume = { ...windowsVolume, mount: "/", system: undefined };
    const linuxResult = correlateProbes(
      [probeFixture("system", systemFor("linux")), probeFixture("storage", [unixVolume])],
      observedAt,
    );
    expect(
      linuxResult.actions.find((candidate) => candidate.id === "scan-disk-usage")?.description,
    ).toContain("home and XDG caches");
    const darwinResult = correlateProbes(
      [probeFixture("system", systemFor("darwin")), probeFixture("storage", [unixVolume])],
      observedAt,
    );
    expect(
      darwinResult.actions.find((candidate) => candidate.id === "scan-disk-usage")?.description,
    ).toContain("caches, Library, home");

    const hostResult = correlateProbes(
      [
        probeFixture(`${WINDOWS_HOST_PREFIX}system`, systemFor("win32")),
        probeFixture(`${WINDOWS_HOST_PREFIX}storage`, [windowsVolume]),
      ],
      observedAt,
    );
    expect(
      hostResult.actions.find(
        (candidate) => candidate.id === `${WINDOWS_HOST_PREFIX}scan-disk-usage`,
      )?.description,
    ).toBe(
      "Run sysdiag disk-usage in a native Windows bun installation, or open Settings > System > Storage. disk-usage run from WSL scans only the Linux side.",
    );
  });

  test("vmmem memory groups produce a low-confidence VM-memory hypothesis and safe action", () => {
    const result = correlateProbes(
      [probeFixture("processes", snapshotWithVmmem("vmmemWSL"))],
      observedAt,
    );
    const observation = result.observations.find(
      (candidate) => candidate.id === "processes.vmmem.memory",
    );
    expect(observation).toBeDefined();
    const hypothesis = result.hypotheses.find(
      (candidate) => candidate.id === "windows.vmmem-vm-memory",
    );
    expect(hypothesis?.confidence).toBe("low");
    expect(hypothesis?.statement).toContain("WSL/Hyper-V");
    expect(hypothesis?.supportingObservationIds).toContain("processes.vmmem.memory");
    const action = result.actions.find((candidate) => candidate.id === "windows.cap-vmmem-memory");
    expect(action?.description).toContain(".wslconfig");
    expect(action?.description).toContain("[wsl2]");
    expect(action?.description).toContain("memory=");
    expect(action?.description).toContain("wsl --shutdown");
    expect(action?.description).not.toMatch(/kill/i);
  });

  test("vmmem detection uses windows-host.processes when running inside WSL", () => {
    const result = correlateProbes(
      [probeFixture(`${WINDOWS_HOST_PREFIX}processes`, snapshotWithVmmem("vmmem"))],
      observedAt,
    );
    expect(
      result.observations.some(
        (candidate) => candidate.id === `${WINDOWS_HOST_PREFIX}processes.vmmem.memory`,
      ),
    ).toBe(true);
    expect(
      result.hypotheses.some(
        (candidate) => candidate.id === `${WINDOWS_HOST_PREFIX}vmmem-vm-memory`,
      ),
    ).toBe(true);
  });

  test("host hypotheses and observations carry windows-host while Linux rules stay unprefixed", () => {
    const linuxMemory = memoryData({ totalBytes: 100 * 1024 ** 3, availableBytes: 20 * 1024 ** 3 });
    const hostMemory = memoryData({ totalBytes: 100 * 1024 ** 3, availableBytes: 10 * 1024 ** 3 });
    const result = correlateProbes(
      [
        probeFixture("memory", linuxMemory),
        probeFixture(`${WINDOWS_HOST_PREFIX}memory`, hostMemory),
      ],
      observedAt,
    );

    expect(result.hypotheses.some((candidate) => candidate.id === "memory-pressure-elevated")).toBe(
      true,
    );
    expect(
      result.hypotheses.some(
        (candidate) => candidate.id === `${WINDOWS_HOST_PREFIX}memory-pressure-elevated`,
      ),
    ).toBe(true);
    expect(
      result.observations.some((candidate) => candidate.id === "memory.availablePercent"),
    ).toBe(true);
    expect(
      result.observations.some(
        (candidate) => candidate.id === `${WINDOWS_HOST_PREFIX}memory.availablePercent`,
      ),
    ).toBe(true);
    expect(result.summaryFacts).toContain("memory available 20%");
    expect(result.summaryFacts).toContain("windows host: memory available 10%");
  });
});

describe("linux test isolation", () => {
  test("collectAll on linux keeps any Windows host shell behind the injected runner", async () => {
    const commands: string[] = [];
    const runCommand: CommandRunner = async (command) => {
      commands.push(command);
      if (/powershell|pwsh/i.test(command))
        throw new WindowsUnavailable("windows host unavailable in test");
      return { stdout: "", stderr: "", exitCode: 1 };
    };
    const results = await collectAll({
      platform: "linux",
      runCommand,
      windowsHost: { via: "wsl-interop", shell: "powershell.exe" },
      readText: async (path) => {
        if (path === "/etc/os-release")
          return 'PRETTY_NAME="NixOS 26.05"\nID=nixos\nVERSION_ID="26.05"\n';
        if (path === "/proc/1/comm") return "systemd\n";
        if (path === "/proc/sys/kernel/osrelease") return "6.18.58.1-microsoft-standard-WSL2\n";
        if (path === "/proc/meminfo") return "MemTotal: 4096 kB\nMemAvailable: 2048 kB\n";
        if (path === "/proc/loadavg") return "0.10 0.20 0.30 1/100 123\n";
        throw new Error(`unexpected read: ${path}`);
      },
      pathExists: async () => false,
    });

    const hostResults = results.filter((result) => result.probeId.startsWith(WINDOWS_HOST_PREFIX));
    expect(results.length).toBeGreaterThan(0);
    expect(hostResults.length).toBeGreaterThan(0);
    expect(commands.some((command) => /powershell\.exe|pwsh\.exe/i.test(command))).toBe(true);
    expect(hostResults.every((result) => result.status === "skipped")).toBe(true);
  });
});
