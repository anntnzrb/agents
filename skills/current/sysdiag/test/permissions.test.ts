import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveCleanSelection } from "#clean";
import { cleanStalePermissions, permissionsReport, readGrants } from "#permissions";

interface FakeRow {
  client: string;
  clientType: number;
  service: string;
  auth: number;
}

async function fakeMac(options: { stubborn?: string } = {}) {
  const home = await mkdtemp(join(tmpdir(), "sysdiag-permissions-"));
  const installed = join(home, "Installed.app");
  const python = join(home, "bin", "python3.14");
  await mkdir(installed);
  await mkdir(dirname(python));
  await writeFile(python, "");
  const row = (client: string, clientType: number, service: string, auth: number): FakeRow => ({
    client,
    clientType,
    service: `kTCCService${service}`,
    auth,
  });
  let rows = [
    row("com.apple.example", 0, "Accessibility", 2),
    row("com.example.Gone", 0, "Accessibility", 2),
    row("com.example.Gone", 0, "ScreenCapture", 0),
    row("com.example.Installed", 0, "Accessibility", 2),
    row(python, 1, "SystemPolicyAllFiles", 2),
    row(join(home, "missing"), 1, "SystemPolicyAllFiles", 2),
  ];
  const registered = new Set<string>();
  const resets: string[] = [];
  const ok = (stdout = "") => ({ exitCode: 0, stdout, stderr: "" });
  const run = async (argv: readonly string[]) => {
    const command = argv[0] ?? "";
    if (command.endsWith("sqlite3")) return ok(JSON.stringify(rows));
    if (command.endsWith("osascript")) {
      return ok(
        JSON.stringify(
          argv.slice(5).map((id) => (id === "com.example.Installed" ? installed : null)),
        ),
      );
    }
    if (command.endsWith("lsregister")) {
      const plist = await readFile(join(argv[2] ?? "", "Contents", "Info.plist"), "utf8");
      const id = /CFBundleIdentifier<\/key><string>([^<]+)/.exec(plist)?.[1] ?? "";
      if (argv[1] === "-f") registered.add(id);
      else registered.delete(id);
      return ok();
    }
    const [service, id] = [argv[2] ?? "", argv[3] ?? ""];
    resets.push(`${service} ${id}`);
    if (!registered.has(id) || service === options.stubborn) {
      return { exitCode: 1, stdout: "", stderr: "No such bundle identifier (OSStatus -10814)" };
    }
    rows = rows.filter((r) => r.client !== id || r.service !== `kTCCService${service}`);
    return ok();
  };
  const input = { run, home, platform: "darwin" as const, retryDelayMs: 0 };
  return { input, home, registered, resets };
}

describe("privacy permissions", () => {
  test("classifies every grant and redacts the home directory", async () => {
    const { input } = await fakeMac();
    const report = await permissionsReport(input);
    expect(report.grants.map((g) => [g.client, g.status, g.allowed, g.interpreter])).toEqual([
      ["com.apple.example", "system", true, false],
      ["com.example.Gone", "missing-app", true, false],
      ["com.example.Gone", "missing-app", false, false],
      ["com.example.Installed", "installed", true, false],
      ["~/bin/python3.14", "file", true, true],
      ["~/missing", "missing-file", true, false],
    ]);
  });

  test("removes only grants of uninstalled apps and leaves no placeholder", async () => {
    const { input, home, registered, resets } = await fakeMac();
    const outcome = await cleanStalePermissions(input);
    expect(outcome.status).toBe("cleaned");
    expect(new Set(resets)).toEqual(
      new Set(["Accessibility com.example.Gone", "ScreenCapture com.example.Gone"]),
    );
    expect((await readGrants(input)).some((g) => g.status === "missing-app")).toBe(false);
    expect(registered.size).toBe(0);
    expect(await readdir(join(home, "Applications"))).toEqual([]);
    expect((await cleanStalePermissions(input)).status).toBe("missing");
  });

  test("reports a grant that survives the reset", async () => {
    const { input } = await fakeMac({ stubborn: "ScreenCapture" });
    const outcome = await cleanStalePermissions(input);
    expect(outcome.status).toBe("error");
    expect(outcome.detail).toContain("removed: Accessibility com.example.Gone");
    expect(outcome.detail).toContain("still present: ScreenCapture com.example.Gone");
  });

  test("removes nothing when installed apps cannot be looked up", async () => {
    const { input, resets } = await fakeMac();
    const run: typeof input.run = async (argv) =>
      argv[0]?.endsWith("osascript")
        ? { exitCode: 1, stdout: "", stderr: "failed" }
        : input.run(argv);
    await expect(cleanStalePermissions({ ...input, run })).rejects.toThrow("cannot look up");
    expect(resets).toEqual([]);
  });

  test("is macOS only and never part of clean all", async () => {
    const { input } = await fakeMac();
    await expect(readGrants({ ...input, platform: "linux" })).rejects.toThrow("only available");
    expect(resolveCleanSelection("stale-permissions")).toEqual({ ids: ["stale-permissions"] });
    const all = resolveCleanSelection("all");
    expect("ids" in all && all.ids.includes("stale-permissions")).toBe(false);
  });
});
