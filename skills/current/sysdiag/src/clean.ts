import * as os from "node:os";
import { access, lstat, readdir, realpath, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { runCommand } from "./runner.ts";
import { cleanStalePermissions, STALE_PERMISSIONS_ID } from "./permissions.ts";
import { resolveExecutable } from "./probes.ts";
import { directorySize } from "./walk.ts";

/** Remediation is separate from diagnosis: this module implements the explicit
 * `clean` command over a curated registry of safe-to-remove targets only.
 * Arbitrary paths are never accepted; every deletion is verified to resolve
 * inside the user's home directory, measured first for the audit record, and
 * reported as data. Plan mode (no target) performs no mutation at all. */

export interface CommandRemediation {
  /** First executable candidate wins. "~" expands to the user home. */
  readonly binaryCandidates: readonly string[];
  readonly args: readonly string[];
  readonly timeoutMs: number;
  /** The command must run from an elevated Windows shell. */
  readonly requiresAdmin?: boolean;
  /** Extract freed bytes from the tool's own output, when it reports them. */
  readonly parseFreedBytes?: (output: string) => number | undefined;
}

export interface CleanTarget {
  readonly id: string;
  readonly description: string;
  /** Home-relative exact paths. Existence is checked at runtime. */
  readonly paths: readonly string[];
  /** Home-relative directory whose entries are matched by lowercase substring. */
  readonly match?: { readonly dir: string; readonly contains: string };
  /** Delete matching entries inside each target path, never the directory itself. */
  readonly contentsOnly?: boolean;
  /** With contentsOnly, delete only entries whose mtime is older than this age. */
  readonly minAgeHours?: number;
  /** For each direct child of dir, add every dir/<child>/<sub> candidate. */
  readonly perEntry?: { readonly dir: string; readonly sub: readonly string[] };
  /** Command-execution remediation for stores that must not be deleted by hand
   * (the Nix store breaks if paths are removed outside the garbage collector). */
  readonly command?: CommandRemediation;
  readonly platforms: readonly NodeJS.Platform[];
}

export interface MeasuredTarget {
  readonly id: string;
  readonly description: string;
  readonly paths: readonly { readonly path: string; readonly bytes: number }[];
  readonly totalBytes: number;
  readonly command?: { readonly available: boolean; readonly binary?: string };
  readonly skippedReason?: string;
}

export interface CleanOutcome {
  readonly id: string;
  readonly status: "cleaned" | "missing" | "error" | "skipped";
  /** Bytes verified as freed; omitted when the tool does not report them. */
  readonly freedBytes?: number;
  readonly detail?: string;
}

export const CLEAN_TARGETS: readonly CleanTarget[] = [
  {
    id: "uv-cache",
    description: "uv Python package cache; re-downloaded on demand",
    paths: [".cache/uv", "AppData/Local/uv/cache"],
    platforms: ["darwin", "linux", "win32"],
  },
  {
    id: "pip-cache",
    description: "pip wheel/http cache; re-downloaded on demand",
    paths: [".cache/pip", "Library/Caches/pip", "AppData/Local/pip/Cache"],
    platforms: ["darwin", "linux", "win32"],
  },
  {
    id: "npm-cache",
    description: "npm content-addressable cache; re-downloaded on demand",
    paths: [".npm/_cacache", "AppData/Local/npm-cache/_cacache"],
    platforms: ["darwin", "linux", "win32"],
  },
  {
    id: "bun-cache",
    description: "bun install cache; re-downloaded on demand",
    paths: [".bun/install/cache"],
    platforms: ["darwin", "linux", "win32"],
  },
  {
    id: "homebrew-downloads",
    description: "Homebrew download cache of bottles and sources",
    paths: ["Library/Caches/Homebrew"],
    platforms: ["darwin"],
  },
  {
    id: "updater-caches",
    description:
      "Electron-style updater download artifacts (any ~/Library/Caches entry containing 'updater'); apps re-download updates when needed",
    paths: [],
    match: { dir: "Library/Caches", contains: "updater" },
    platforms: ["darwin"],
  },
  {
    id: "firefox-cache",
    description:
      "Firefox/Mozilla disk caches; rebuilt while browsing. Cleanest when Firefox is closed, harmless while running",
    paths: ["Library/Caches/Firefox", "Library/Caches/Mozilla", ".cache/mozilla"],
    perEntry: {
      dir: "AppData/Local/Mozilla/Firefox/Profiles",
      sub: ["cache2"],
    },
    platforms: ["darwin", "linux", "win32"],
  },
  {
    id: "chrome-cache",
    description:
      "Chrome disk cache; rebuilt while browsing. Cleanest when Chrome is closed, harmless while running",
    paths: ["Library/Caches/Google/Chrome", ".cache/google-chrome"],
    perEntry: {
      dir: "AppData/Local/Google/Chrome/User Data",
      sub: ["Cache", "Code Cache"],
    },
    platforms: ["darwin", "linux", "win32"],
  },
  {
    id: "edge-cache",
    description:
      "Microsoft Edge disk cache; rebuilt while browsing. Cleanest when Edge is closed, harmless while running",
    paths: [],
    perEntry: {
      dir: "AppData/Local/Microsoft/Edge/User Data",
      sub: ["Cache", "Code Cache"],
    },
    platforms: ["win32"],
  },
  {
    id: "windows-temp",
    description:
      "Temporary files older than 24 hours, matching Storage Sense semantics; recent files are left in place",
    paths: ["AppData/Local/Temp"],
    contentsOnly: true,
    minAgeHours: 24,
    platforms: ["win32"],
  },
  {
    id: "crash-dumps",
    description:
      "Windows user crash dumps; deletes crash evidence a developer may want when debugging",
    paths: ["AppData/Local/CrashDumps"],
    contentsOnly: true,
    platforms: ["win32"],
  },
  {
    id: "shader-caches",
    description:
      "Direct3D, NVIDIA, and AMD shader caches; regenerated by drivers. The cost is slower first game launches and shader-compilation stutter; files in use by a running game are skipped",
    paths: [
      "AppData/Local/D3DSCache",
      "AppData/Local/NVIDIA/DXCache",
      "AppData/Local/NVIDIA/GLCache",
      "AppData/LocalLow/NVIDIA/PerDriverVersion/DXCache",
      "AppData/Local/AMD/DxCache",
      "AppData/Local/AMD/DxcCache",
      "AppData/Local/AMD/GLCache",
    ],
    contentsOnly: true,
    platforms: ["win32"],
  },
  {
    id: "codex-runtimes",
    description: "codex runtime download cache; re-downloaded on demand",
    paths: [".cache/codex-runtimes"],
    platforms: ["darwin", "linux"],
  },
  {
    id: "nix-garbage",
    description:
      "Nix store garbage collection of unreferenced paths. Never delete /nix/store by hand; the collector is the only safe mechanism. User profile generations are GC roots and survive a plain collection",
    paths: [],
    command: {
      binaryCandidates: [
        "/run/current-system/sw/bin/nix-collect-garbage",
        "/nix/var/nix/profiles/default/bin/nix-collect-garbage",
        "~/.nix-profile/bin/nix-collect-garbage",
      ],
      // One line per deleted path would exceed the output limit and kill the
      // collector. The freed-space summary still prints.
      args: ["--quiet"],
      timeoutMs: 240_000,
      parseFreedBytes: parseNixGcFreedBytes,
    },
    platforms: ["darwin", "linux"],
  },
  {
    id: "brew-cleanup",
    description:
      "Homebrew cleanup of outdated versions and stale downloads; installed software is kept, re-downloadable artifacts are scrubbed",
    paths: [],
    command: {
      binaryCandidates: [
        "/opt/homebrew/bin/brew",
        "/usr/local/bin/brew",
        "/home/linuxbrew/.linuxbrew/bin/brew",
      ],
      args: ["cleanup", "-s"],
      timeoutMs: 180_000,
    },
    platforms: ["darwin", "linux"],
  },
  {
    id: "dism-component-cleanup",
    description:
      "The only supported way to shrink WinSxS; never delete WinSxS by hand. /ResetBase is never used, so update uninstall ability is preserved",
    paths: [],
    command: {
      binaryCandidates: ["%SystemRoot%\\System32\\Dism.exe"],
      args: ["/Online", "/Cleanup-Image", "/StartComponentCleanup"],
      timeoutMs: 1_800_000,
      requiresAdmin: true,
    },
    platforms: ["win32"],
  },
  {
    id: "delivery-optimization",
    description:
      "Delivery Optimization download cache; re-downloaded by Windows Update when needed",
    paths: [],
    command: {
      binaryCandidates: ["%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"],
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Delete-DeliveryOptimizationCache",
        "-Force",
      ],
      timeoutMs: 300_000,
      requiresAdmin: true,
    },
    platforms: ["win32"],
  },
];

const UNIT_BYTES: Readonly<Record<string, number>> = {
  B: 1,
  KiB: 1024,
  MiB: 1024 ** 2,
  GiB: 1024 ** 3,
  TiB: 1024 ** 4,
};

/** nix-collect-garbage ends with a line like
 * "1423 store paths deleted, 4310.27 MiB freed". */
export function parseNixGcFreedBytes(output: string): number | undefined {
  const match = /([\d.]+)\s*(TiB|GiB|MiB|KiB|B) freed/.exec(output);
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  const amount = Number(match[1]);
  const unit = UNIT_BYTES[match[2]];
  return Number.isFinite(amount) && unit !== undefined ? Math.round(amount * unit) : undefined;
}

const SIZE_TIMEOUT_MS = 60_000;
const ADMIN_REASON = "requires an elevated (Administrator) shell";
const ELEVATED_SID = "S-1-16-12288";
const WHOAMI_TIMEOUT_MS = 10_000;

async function sizeBytes(path: string, platform: NodeJS.Platform): Promise<number | undefined> {
  if (platform === "win32") {
    try {
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) return info.size;
      const result = await directorySize(path, Date.now() + SIZE_TIMEOUT_MS);
      return result.bytes;
    } catch {
      return undefined;
    }
  }
  const executable = await resolveExecutable("du").catch(() => undefined);
  if (executable === undefined) return undefined;
  const result = await runCommand([executable, "-sk", path], { timeoutMs: SIZE_TIMEOUT_MS });
  if (result.exitCode !== 0) return undefined;
  const kibibytes = Number(result.stdout.trim().split(/\s+/)[0]);
  return Number.isFinite(kibibytes) ? kibibytes * 1024 : undefined;
}

async function perEntryPaths(
  home: string,
  spec: { readonly dir: string; readonly sub: readonly string[] },
): Promise<readonly string[]> {
  const dir = join(home, spec.dir);
  let children: string[];
  try {
    children = await readdir(dir);
  } catch {
    return [];
  }
  return children.flatMap((child) => spec.sub.map((sub) => join(dir, child, sub)));
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function existingPaths(paths: readonly string[]): Promise<readonly string[]> {
  const present: string[] = [];
  for (const path of paths) {
    if (await pathExists(path)) present.push(path);
  }
  return present;
}

async function contentsEntries(
  roots: readonly string[],
  minAgeHours: number | undefined,
): Promise<readonly string[]> {
  const minimumAgeMs = minAgeHours === undefined ? undefined : minAgeHours * 60 * 60 * 1000;
  const now = Date.now();
  const entries: string[] = [];
  for (const root of roots) {
    let children: string[];
    try {
      children = await readdir(root);
    } catch {
      continue;
    }
    for (let index = 0; index < children.length; index += 32) {
      const selected = await Promise.all(
        children.slice(index, index + 32).map(async (child): Promise<string | undefined> => {
          const path = join(root, child);
          if (minimumAgeMs !== undefined) {
            try {
              const info = await lstat(path);
              if (now - info.mtimeMs < minimumAgeMs) return undefined;
            } catch {
              return undefined;
            }
          }
          return path;
        }),
      );
      for (const path of selected) if (path !== undefined) entries.push(path);
    }
  }
  return entries;
}

async function resolveTargetPaths(target: CleanTarget, home: string): Promise<readonly string[]> {
  const exact = target.paths.map((relativePath) => join(home, relativePath));
  const matched: string[] = [];
  if (target.match !== undefined) {
    const { dir: matchDir, contains } = target.match;
    const dir = join(home, matchDir);
    try {
      const entries = await readdir(dir);
      matched.push(
        ...entries
          .filter((entry) => entry.toLowerCase().includes(contains))
          .map((entry) => join(dir, entry)),
      );
    } catch {
      // An absent match root is normal for optional targets.
    }
  }
  const perEntry = target.perEntry === undefined ? [] : await perEntryPaths(home, target.perEntry);
  const present = await existingPaths([...new Set([...exact, ...matched, ...perEntry])]);
  if (target.contentsOnly !== true) return present;
  return contentsEntries(present, target.minAgeHours);
}

function targetApplicable(target: CleanTarget, platform: NodeJS.Platform): boolean {
  return target.platforms.includes(platform);
}

function expandSystemRoot(candidate: string): string {
  const systemRoot = process.env.SystemRoot || process.env.windir;
  if (systemRoot === undefined) return candidate;
  return candidate.replace(/%SystemRoot%/gi, () => systemRoot);
}

async function resolveBinary(
  command: CommandRemediation,
  home: string,
): Promise<string | undefined> {
  for (const candidate of command.binaryCandidates) {
    const expanded = expandSystemRoot(candidate);
    const path = expanded.startsWith("~/") ? join(home, expanded.slice(2)) : expanded;
    try {
      await access(path, constants.X_OK);
      return path;
    } catch {
      // Try the next candidate.
    }
  }
  return undefined;
}

async function detectElevated(
  platform: NodeJS.Platform,
  override: boolean | undefined,
): Promise<boolean> {
  if (override !== undefined) return override;
  if (platform !== "win32") return true;
  const whoami = expandSystemRoot("%SystemRoot%\\System32\\whoami.exe");
  const result = await runCommand([whoami, "/groups"], { timeoutMs: WHOAMI_TIMEOUT_MS });
  return `${result.stdout}\n${result.stderr}`.includes(ELEVATED_SID);
}

function requiresAdmin(target: CleanTarget): boolean {
  return target.command?.requiresAdmin === true;
}

/** Measure every applicable target without mutating anything. This is the
 * dry-run contract: same data shape as execution minus the deletion. */
export async function measureCleanTargets(input?: {
  home?: string;
  platform?: NodeJS.Platform;
  elevated?: boolean;
}): Promise<readonly MeasuredTarget[]> {
  const home = input?.home ?? os.homedir();
  const platform = input?.platform ?? os.platform();
  const applicable = CLEAN_TARGETS.filter((candidate) => targetApplicable(candidate, platform));
  const elevated = applicable.some(requiresAdmin)
    ? await detectElevated(platform, input?.elevated)
    : true;
  const measured: MeasuredTarget[] = [];
  for (const target of applicable) {
    const candidates = await resolveTargetPaths(target, home);
    const paths: { path: string; bytes: number }[] = [];
    for (const path of candidates) {
      const bytes = await sizeBytes(path, platform);
      if (bytes !== undefined) paths.push({ path, bytes });
    }
    let command: MeasuredTarget["command"];
    if (target.command !== undefined) {
      const binary = await resolveBinary(target.command, home);
      command = { available: binary !== undefined, ...(binary === undefined ? {} : { binary }) };
    }
    const nothingToClean =
      candidates.length === 0 && (target.command === undefined || command?.available !== true);
    const adminBlocked = requiresAdmin(target) && !elevated;
    measured.push({
      id: target.id,
      description: target.description,
      paths,
      totalBytes: paths.reduce((sum, entry) => sum + entry.bytes, 0),
      ...(command === undefined ? {} : { command }),
      ...(adminBlocked
        ? { skippedReason: ADMIN_REASON }
        : nothingToClean
          ? { skippedReason: "nothing to clean: no matching paths or executable" }
          : {}),
    });
  }
  return measured;
}

function insideOrEqual(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function strictlyInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Verify a deletion candidate: the path itself must live under home, and its
 * resolved parent must as well, so symlinked parents cannot escape. Both sides
 * are realpath-resolved because home itself can sit behind a symlink (macOS
 * /tmp, NixOS /home); comparing resolved-to-resolved is the actual invariant. */
export async function deletionAllowed(path: string, home: string): Promise<boolean> {
  const lexicalHome = resolve(home);
  const lexicalCandidate = resolve(path);
  if (!strictlyInside(lexicalHome, lexicalCandidate)) return false;
  try {
    const [resolvedParent, resolvedHome] = await Promise.all([
      realpath(dirname(lexicalCandidate)),
      realpath(lexicalHome),
    ]);
    if (!insideOrEqual(resolvedHome, resolvedParent)) return false;
    try {
      const resolvedCandidate = await realpath(lexicalCandidate);
      return strictlyInside(resolvedHome, resolvedCandidate);
    } catch {
      return true;
    }
  } catch {
    return false;
  }
}

async function removeCandidate(
  path: string,
  platform: NodeJS.Platform,
): Promise<{ readonly removed: boolean; readonly freedBytes?: number }> {
  const before = await sizeBytes(path, platform);
  try {
    await rm(path, { recursive: true, force: true });
    return { removed: true, ...(before === undefined ? {} : { freedBytes: before }) };
  } catch {
    const existsAfter = await pathExists(path);
    const after = existsAfter ? await sizeBytes(path, platform) : 0;
    const freedBytes =
      before !== undefined && after !== undefined ? Math.max(0, before - after) : undefined;
    return { removed: false, ...(freedBytes === undefined ? {} : { freedBytes }) };
  }
}

export async function executeClean(input: {
  ids: readonly string[];
  home?: string;
  platform?: NodeJS.Platform;
  elevated?: boolean;
}): Promise<readonly CleanOutcome[]> {
  const home = input?.home ?? os.homedir();
  const platform = input?.platform ?? os.platform();
  const outcomes: CleanOutcome[] = [];
  const selected = CLEAN_TARGETS.filter(
    (target) => targetApplicable(target, platform) && input.ids.includes(target.id),
  );
  const elevated = selected.some(requiresAdmin)
    ? await detectElevated(platform, input?.elevated)
    : true;
  for (const target of selected) {
    if (requiresAdmin(target) && !elevated) {
      outcomes.push({ id: target.id, status: "skipped", detail: ADMIN_REASON });
      continue;
    }
    const present = await resolveTargetPaths(target, home);
    const binary =
      target.command === undefined ? undefined : await resolveBinary(target.command, home);
    if (present.length === 0 && binary === undefined) {
      outcomes.push({ id: target.id, status: "missing" });
      continue;
    }
    let freedBytes: number | undefined;
    let failed: string | undefined;
    let skippedEntries = 0;
    const notes: string[] = [];
    for (const path of present) {
      if (!(await deletionAllowed(path, home))) {
        failed = `refused: ${path} does not verify inside the home directory`;
        continue;
      }
      const removal = await removeCandidate(path, platform);
      if (removal.freedBytes !== undefined) freedBytes = (freedBytes ?? 0) + removal.freedBytes;
      if (!removal.removed) skippedEntries += 1;
    }
    if (skippedEntries > 0) {
      notes.push(
        `${skippedEntries} ${skippedEntries === 1 ? "entry" : "entries"} skipped (in use or locked)`,
      );
    }
    if (binary !== undefined && target.command !== undefined) {
      const result = await runCommand([binary, ...target.command.args], {
        timeoutMs: target.command.timeoutMs,
      });
      const output = `${result.stdout}\n${result.stderr}`.trim();
      const parsed = target.command.parseFreedBytes?.(output);
      if (parsed !== undefined) freedBytes = (freedBytes ?? 0) + parsed;
      if (result.exitCode !== 0) {
        failed = `command failed (${result.reason ?? result.status}): ${output.slice(-400)}`;
      } else if (output.length > 0) {
        notes.push(output.slice(-400));
      }
    }
    const detail = [failed, ...notes].filter(Boolean).join(" | ");
    outcomes.push({
      id: target.id,
      status: failed !== undefined ? "error" : "cleaned",
      ...(freedBytes === undefined ? {} : { freedBytes }),
      ...(detail.length === 0 ? {} : { detail }),
    });
  }
  if (input.ids.includes(STALE_PERMISSIONS_ID)) outcomes.push(await cleanStalePermissions());
  return outcomes;
}

export function resolveCleanSelection(
  argument: string | undefined,
): { ids: readonly string[] } | { error: string } {
  if (argument === undefined) return { ids: [] };
  if (argument === "all") return { ids: CLEAN_TARGETS.map((target) => target.id) };
  // Revoking permissions is not cache cleanup, so "all" never includes it.
  const known = [...CLEAN_TARGETS.map((target) => target.id), STALE_PERMISSIONS_ID];
  if (known.includes(argument)) return { ids: [argument] };
  return {
    error: `unknown clean target "${argument}". Known targets: ${known.join(", ")}, or "all"`,
  };
}
