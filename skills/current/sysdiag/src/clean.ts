import * as os from "node:os";
import { access, readdir, realpath, rm, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { runCommand } from "./runner.ts";

/** Remediation is separate from diagnosis: this module implements the explicit
 * `clean` command over a curated registry of regenerable cache targets only.
 * Arbitrary paths are never accepted; every deletion is verified to resolve
 * inside the user's home directory, measured first for the audit record, and
 * reported as data. Plan mode (no target) performs no mutation at all. */

export interface CommandRemediation {
  /** First executable candidate wins. "~" expands to the user home. */
  readonly binaryCandidates: readonly string[];
  readonly args: readonly string[];
  readonly timeoutMs: number;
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
  readonly status: "cleaned" | "missing" | "error";
  /** Bytes verified as freed; omitted when the tool does not report them. */
  readonly freedBytes?: number;
  readonly detail?: string;
}

export const CLEAN_TARGETS: readonly CleanTarget[] = [
  {
    id: "uv-cache",
    description: "uv Python package cache; re-downloaded on demand",
    paths: [".cache/uv"],
    platforms: ["darwin", "linux"],
  },
  {
    id: "pip-cache",
    description: "pip wheel/http cache; re-downloaded on demand",
    paths: [".cache/pip", "Library/Caches/pip"],
    platforms: ["darwin", "linux"],
  },
  {
    id: "npm-cache",
    description: "npm content-addressable cache; re-downloaded on demand",
    paths: [".npm/_cacache"],
    platforms: ["darwin", "linux"],
  },
  {
    id: "bun-cache",
    description: "bun install cache; re-downloaded on demand",
    paths: [".bun/install/cache"],
    platforms: ["darwin", "linux"],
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
    platforms: ["darwin", "linux"],
  },
  {
    id: "chrome-cache",
    description:
      "Chrome disk cache; rebuilt while browsing. Cleanest when Chrome is closed, harmless while running",
    paths: ["Library/Caches/Google/Chrome", ".cache/google-chrome"],
    platforms: ["darwin", "linux"],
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
      args: [],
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

const DU_TIMEOUT_MS = 60_000;

async function duBytes(path: string): Promise<number | undefined> {
  const result = await runCommand(["/usr/bin/du", "-sk", path], { timeoutMs: DU_TIMEOUT_MS });
  if (result.exitCode !== 0) return undefined;
  const kibibytes = Number(result.stdout.trim().split(/\s+/)[0]);
  return Number.isFinite(kibibytes) ? kibibytes * 1024 : undefined;
}

async function resolveTargetPaths(target: CleanTarget, home: string): Promise<readonly string[]> {
  const exact = target.paths.map((relative) => `${home}/${relative}`);
  if (target.match === undefined) return exact;
  const dir = `${home}/${target.match.dir}`;
  let entries: string[] = [];
  try {
    entries = await readdir(dir);
  } catch {
    return exact;
  }
  const matched = entries
    .filter((entry) => entry.toLowerCase().includes(target.match!.contains))
    .map((entry) => `${dir}/${entry}`);
  return [...exact, ...matched];
}

async function existingPaths(paths: readonly string[]): Promise<readonly string[]> {
  const present: string[] = [];
  for (const path of paths) {
    try {
      await stat(path);
      present.push(path);
    } catch {
      // Absent paths are normal for optional targets.
    }
  }
  return present;
}

function targetApplicable(target: CleanTarget, platform: NodeJS.Platform): boolean {
  return target.platforms.includes(platform);
}

async function resolveBinary(
  command: CommandRemediation,
  home: string,
): Promise<string | undefined> {
  for (const candidate of command.binaryCandidates) {
    const path = candidate.startsWith("~/") ? `${home}/${candidate.slice(2)}` : candidate;
    try {
      await access(path, constants.X_OK);
      return path;
    } catch {
      // Try the next candidate.
    }
  }
  return undefined;
}

/** Measure every applicable target without mutating anything. This is the
 * dry-run contract: same data shape as execution minus the deletion. */
export async function measureCleanTargets(input?: {
  home?: string;
  platform?: NodeJS.Platform;
}): Promise<readonly MeasuredTarget[]> {
  const home = input?.home ?? os.homedir();
  const platform = input?.platform ?? os.platform();
  const measured: MeasuredTarget[] = [];
  for (const target of CLEAN_TARGETS.filter((candidate) => targetApplicable(candidate, platform))) {
    const candidates = await resolveTargetPaths(target, home);
    const present = await existingPaths(candidates);
    const paths: { path: string; bytes: number }[] = [];
    for (const path of present) {
      const bytes = await duBytes(path);
      if (bytes !== undefined) paths.push({ path, bytes });
    }
    let command: MeasuredTarget["command"];
    if (target.command !== undefined) {
      const binary = await resolveBinary(target.command, home);
      command = { available: binary !== undefined, ...(binary === undefined ? {} : { binary }) };
    }
    const nothingToClean =
      present.length === 0 && (target.command === undefined || command?.available !== true);
    measured.push({
      id: target.id,
      description: target.description,
      paths,
      totalBytes: paths.reduce((sum, entry) => sum + entry.bytes, 0),
      ...(command === undefined ? {} : { command }),
      ...(nothingToClean
        ? { skippedReason: "nothing to clean: no matching paths or executable" }
        : {}),
    });
  }
  return measured;
}

/** Verify a deletion candidate: the path itself must live under home, and its
 * resolved parent must as well, so symlinked parents cannot escape. Both sides
 * are realpath-resolved because home itself can sit behind a symlink (macOS
 * /tmp, NixOS /home); comparing resolved-to-resolved is the actual invariant. */
export async function deletionAllowed(path: string, home: string): Promise<boolean> {
  const normalizedHome = home.endsWith("/") ? home.slice(0, -1) : home;
  if (!path.startsWith(`${normalizedHome}/`) || path.length <= normalizedHome.length + 1) {
    return false;
  }
  const parent = path.split("/").slice(0, -1).join("/");
  try {
    const [resolvedParent, resolvedHome] = await Promise.all([
      realpath(parent),
      realpath(normalizedHome),
    ]);
    return resolvedParent === resolvedHome || resolvedParent.startsWith(`${resolvedHome}/`);
  } catch {
    return false;
  }
}

export async function executeClean(input: {
  ids: readonly string[];
  home?: string;
  platform?: NodeJS.Platform;
}): Promise<readonly CleanOutcome[]> {
  const home = input?.home ?? os.homedir();
  const platform = input?.platform ?? os.platform();
  const outcomes: CleanOutcome[] = [];
  const selected = CLEAN_TARGETS.filter(
    (target) => targetApplicable(target, platform) && input.ids.includes(target.id),
  );
  for (const target of selected) {
    const candidates = await resolveTargetPaths(target, home);
    const present = await existingPaths(candidates);
    const binary =
      target.command === undefined ? undefined : await resolveBinary(target.command, home);
    if (present.length === 0 && binary === undefined) {
      outcomes.push({ id: target.id, status: "missing" });
      continue;
    }
    let freedBytes: number | undefined;
    let failed: string | undefined;
    const notes: string[] = [];
    for (const path of present) {
      if (!(await deletionAllowed(path, home))) {
        failed = `refused: ${path} does not verify inside the home directory`;
        continue;
      }
      const before = await duBytes(path);
      try {
        await rm(path, { recursive: true, force: true });
        if (before !== undefined) freedBytes = (freedBytes ?? 0) + before;
      } catch (error) {
        failed = error instanceof Error ? error.message : "deletion failed";
      }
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
  return outcomes;
}

export function resolveCleanSelection(
  argument: string | undefined,
): { ids: readonly string[] } | { error: string } {
  if (argument === undefined) return { ids: [] };
  if (argument === "all") return { ids: CLEAN_TARGETS.map((target) => target.id) };
  if (CLEAN_TARGETS.some((target) => target.id === argument)) return { ids: [argument] };
  return {
    error: `unknown clean target "${argument}". Known targets: ${CLEAN_TARGETS.map((target) => target.id).join(", ")}, or "all"`,
  };
}
