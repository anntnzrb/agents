import * as os from "node:os";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { CleanOutcome } from "./clean.ts";
import { runCommand } from "./runner.ts";

/** macOS privacy grants (TCC). Reading is diagnosis; removal is the explicit
 * `clean stale-permissions` target and only covers uninstalled apps. */

const DATABASE = "/Library/Application Support/com.apple.TCC/TCC.db";
const LSREGISTER =
const SERVICES: Readonly<Record<string, string>> = {
  kTCCServiceAccessibility: "Accessibility",
  kTCCServiceListenEvent: "ListenEvent",
  kTCCServicePostEvent: "PostEvent",
  kTCCServiceScreenCapture: "ScreenCapture",
  kTCCServiceSystemPolicyAllFiles: "SystemPolicyAllFiles",
};
const QUERY = `SELECT client, client_type AS clientType, service, auth_value AS auth FROM access WHERE service IN (${Object.keys(
  SERVICES,
)
  .map((service) => `'${service}'`)
  .join(",")}) ORDER BY client, service`;
const LOCATE_APPS =
  'ObjC.import("AppKit"); function run(ids) { const w = $.NSWorkspace.sharedWorkspace; return JSON.stringify(ids.map((id) => { const url = w.URLForApplicationWithBundleIdentifier(id); return url.isNil() ? null : ObjC.unwrap(url.path); })); }';
const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
const NOT_REGISTERED = "-10814";

export interface Grant {
  readonly client: string;
  readonly service: string;
  readonly allowed: boolean;
  readonly status: GrantStatus;
  /** An allowed interpreter extends the grant to scripts run through it. */
  readonly interpreter: boolean;
}

export interface PermissionDependencies {
  readonly run?: (argv: readonly string[]) => Promise<{
    readonly exitCode: number | null;
    readonly stdout: string;
    readonly stderr: string;
  }>;
  readonly home?: string;
  readonly platform?: NodeJS.Platform;
  readonly retryDelayMs?: number;
}

interface Row {
  readonly client: string;
  readonly clientType: number;
  readonly service: string;
  readonly auth: number;
}

function isRow(value: unknown): value is Row {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.client === "string" &&
    typeof row.clientType === "number" &&
    typeof row.service === "string" &&
    typeof row.auth === "number"
  );
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    // Only a confirmed absence counts; an unreadable path may still exist.
    const code = (error as NodeJS.ErrnoException).code;
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}

export async function readGrants(input: PermissionDependencies = {}): Promise<readonly Grant[]> {
  const run = input.run ?? runCommand;
  if ((input.platform ?? os.platform()) !== "darwin") {
    throw new Error("privacy permissions are only available on macOS");
  }
  const result = await run(["/usr/bin/sqlite3", "-readonly", "-json", DATABASE, QUERY]);
  if (result.exitCode !== 0) {
    throw new Error(
      `cannot read the privacy database; the terminal needs Full Disk Access: ${result.stderr.trim()}`,
    );
  }
  const parsed: unknown = JSON.parse(result.stdout.trim() || "[]");
  if (!Array.isArray(parsed) || !parsed.every(isRow)) {
    throw new Error("the privacy database has an unexpected shape");
  }
  const bundles = [
    ...new Set(parsed.filter((row) => row.clientType === 0).map((row) => row.client)),
  ];
  const located = new Map<string, boolean>();
  if (bundles.length > 0) {
    const lookup = await run([
      "/usr/bin/osascript",
      "-l",
      "JavaScript",
      "-e",
      LOCATE_APPS,
      ...bundles,
    ]);
    const paths: unknown = lookup.exitCode === 0 ? JSON.parse(lookup.stdout) : undefined;
    if (!Array.isArray(paths) || paths.length !== bundles.length) {
      throw new Error(`cannot look up installed apps: ${lookup.stderr.trim()}`);
    }
    for (const [index, bundle] of bundles.entries()) {
      const path: unknown = paths[index];
      located.set(bundle, typeof path === "string" && (await exists(path)));
    }
  }
  const grants: Grant[] = [];
  for (const row of parsed) {
    let status: GrantStatus;
    if (row.clientType !== 0) status = (await exists(row.client)) ? "file" : "missing-file";
    else if (located.get(row.client) === true) status = "installed";
    else status = row.client.startsWith("com.apple.") ? "system" : "missing-app";
    const allowed = row.auth > 0;
    grants.push({
      client: row.client,
      service: SERVICES[row.service] ?? row.service,
      allowed,
      status,
      interpreter: allowed && row.clientType !== 0 && INTERPRETER.test(basename(row.client)),
    });
  }
  return grants;
}

export async function permissionsReport(input: PermissionDependencies = {}) {
  const home = input.home ?? os.homedir();
  const grants = (await readGrants(input)).map((grant) => ({
    ...grant,
    client: grant.client.startsWith(`${home}/`)
      ? `~${grant.client.slice(home.length)}`
      : grant.client,
  }));
  const count = (status: GrantStatus) => grants.filter((grant) => grant.status === status).length;
  return {
    schemaVersion: "1" as const,
    mode: "permissions" as const,
    observedAt: new Date().toISOString(),
    summary: `${grants.length} privacy grants: ${count("missing-app")} for uninstalled apps, ${count("missing-file")} for missing files, ${grants.filter((grant) => grant.interpreter).length} allowed for interpreters.`,
    grants,
    actions: [
      ...(count("missing-app") > 0
        ? [`Remove grants of uninstalled apps with \`sysdiag clean ${STALE_PERMISSIONS_ID}\`.`]
        : []),
      ...(count("missing-file") > 0
        ? ["Remove missing files by hand in System Settings > Privacy & Security."]
        : []),
    ],
    limitations: [
      "Covers Accessibility, Input Monitoring, event posting, Screen Recording, and Full Disk Access.",
      "A missing app is one Launch Services cannot locate; an app on an unmounted volume also looks missing.",
    ],
  };
