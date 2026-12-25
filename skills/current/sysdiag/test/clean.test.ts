import { describe, expect, test } from "bun:test";
import { access, mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  CLEAN_TARGETS,
  deletionAllowed,
  executeClean,
  measureCleanTargets,
  resolveCleanSelection,
} from "#clean";

async function tempHome(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

async function writeSized(path: string, bytes: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "x".repeat(bytes));
}

describe("portable clean remediation", () => {
  test("contentsOnly keeps the directory and respects minAgeHours", async () => {
    const home = await tempHome("sysdiag-clean-contents-");
    const temp = join(home, "AppData", "Local", "Temp");
    const stale = join(temp, "stale.tmp");
    const fresh = join(temp, "fresh.tmp");
    await writeSized(stale, 2048);
    await writeSized(fresh, 1024);
    const staleTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
    await utimes(stale, staleTime, staleTime);

    const measured = await measureCleanTargets({ home, platform: "win32", elevated: true });
    const plan = measured.find((target) => target.id === "windows-temp");
    expect(plan?.paths.map((entry) => entry.path)).toEqual([stale]);
    expect(plan?.totalBytes).toBe(2048);
    await access(stale);
    await access(fresh);

    const outcomes = await executeClean({
      ids: ["windows-temp"],
      home,
      platform: "win32",
      elevated: true,
    });
    const outcome = outcomes.find((entry) => entry.id === "windows-temp");
    expect(outcome?.status).toBe("cleaned");
    expect(outcome?.freedBytes).toBe(2048);
    await expect(access(stale)).rejects.toThrow();
    await access(fresh);
    await access(temp);
  });

  test("perEntry discovers browser profile cache directories", async () => {
    const home = await tempHome("sysdiag-clean-perentry-");
    const userData = join(home, "AppData", "Local", "Google", "Chrome", "User Data");
    const defaultCache = join(userData, "Default", "Cache");
    const profileCache = join(userData, "Profile 1", "Cache");
    await writeSized(join(defaultCache, "blob"), 512);
    await writeSized(join(profileCache, "blob"), 512);

    const measured = await measureCleanTargets({ home, platform: "win32", elevated: true });
    const chrome = measured.find((target) => target.id === "chrome-cache");
    expect(chrome?.paths.map((entry) => entry.path).sort()).toEqual(
      [defaultCache, profileCache].sort(),
    );

    const outcomes = await executeClean({
      ids: ["chrome-cache"],
      home,
      platform: "win32",
      elevated: true,
    });
    expect(outcomes.find((entry) => entry.id === "chrome-cache")?.status).toBe("cleaned");
    await expect(access(defaultCache)).rejects.toThrow();
    await expect(access(profileCache)).rejects.toThrow();
    await access(join(userData, "Default"));
    await access(join(userData, "Profile 1"));
  });

  test("Windows targets are listed only for the win32 platform", async () => {
    const home = await tempHome("sysdiag-clean-platforms-");
    const windows = await measureCleanTargets({ home, platform: "win32", elevated: false });
    const linux = await measureCleanTargets({ home, platform: "linux", elevated: false });
    const windowsIds = new Set(windows.map((target) => target.id));
    const linuxIds = new Set(linux.map((target) => target.id));
    for (const id of [
      "edge-cache",
      "windows-temp",
      "crash-dumps",
      "shader-caches",
      "dism-component-cleanup",
      "delivery-optimization",
    ]) {
      expect(windowsIds.has(id)).toBe(true);
      expect(linuxIds.has(id)).toBe(false);
    }
  });

  test("admin targets are skipped when not elevated in plan and execution", async () => {
    const home = await tempHome("sysdiag-clean-admin-");
    const reason = "requires an elevated (Administrator) shell";
    const measured = await measureCleanTargets({ home, platform: "win32", elevated: false });
    for (const id of ["dism-component-cleanup", "delivery-optimization"]) {
      expect(measured.find((target) => target.id === id)?.skippedReason).toBe(reason);
    }

    const outcomes = await executeClean({
      ids: ["dism-component-cleanup", "delivery-optimization"],
      home,
      platform: "win32",
      elevated: false,
    });
    for (const id of ["dism-component-cleanup", "delivery-optimization"]) {
      const outcome = outcomes.find((entry) => entry.id === id);
      expect(outcome?.status).toBe("skipped");
      expect(outcome?.detail).toBe(reason);
    }
  });

  test("Windows admin command targets keep the supported invocation shape", () => {
    const dism = CLEAN_TARGETS.find((target) => target.id === "dism-component-cleanup");
    expect(dism?.command?.requiresAdmin).toBe(true);
    expect(dism?.command?.timeoutMs).toBe(1_800_000);
    expect(dism?.command?.args).not.toContain("/ResetBase");
    const delivery = CLEAN_TARGETS.find((target) => target.id === "delivery-optimization");
    expect(delivery?.command?.requiresAdmin).toBe(true);
    expect(delivery?.command?.args.join(" ")).toContain("Delete-DeliveryOptimizationCache");
  });

  test("Nix garbage collection suppresses per-path output that would hit the output limit", () => {
    const nix = CLEAN_TARGETS.find((target) => target.id === "nix-garbage");
    expect(nix?.command?.args).toEqual(["--quiet"]);
    expect(
      nix?.command?.parseFreedBytes?.("1423 store paths deleted, 4310.27 MiB freed"),
    ).toBeGreaterThan(0);
  });

  test("deletionAllowed rejects traversal and accepts nested paths inside home", async () => {
    const home = await tempHome("sysdiag-clean-traversal-");
    const nested = join(home, "nested", "deeper", "entry");
    await writeSized(nested, 1);

    expect(await deletionAllowed(join(home, "..", "x"), home)).toBe(false);
    expect(await deletionAllowed(nested, home)).toBe(true);
  });

  test("unknown targets still error", () => {
    expect("error" in resolveCleanSelection("definitely-not-a-target")).toBe(true);
  });
});
