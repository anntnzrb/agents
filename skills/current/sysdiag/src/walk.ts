import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

/** Bounded directory sizing for hosts without `du` (Windows). Symbolic links
 * and junctions are never followed: Node reports both as symbolic links, and
 * the profile compatibility junctions ("Application Data") loop otherwise.
 * Unreadable entries and an expired deadline mark the result incomplete
 * instead of being counted as empty. Sizes are logical file lengths. */

export interface SizeResult {
  readonly bytes: number;
  readonly complete: boolean;
}

const STAT_BATCH = 32;

export async function directorySize(root: string, deadline: number): Promise<SizeResult> {
  let bytes = 0;
  let complete = true;
  const stack = [root];
  while (stack.length > 0) {
    if (Date.now() > deadline) return { bytes, complete: false };
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      complete = false;
      continue;
    }
    const fileEntries: string[] = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(path);
      else if (entry.isFile()) fileEntries.push(path);
    }
    for (let index = 0; index < fileEntries.length; index += STAT_BATCH) {
      const sizes = await Promise.all(
        fileEntries.slice(index, index + STAT_BATCH).map((path) =>
          lstat(path).then(
            (info) => info.size,
            () => undefined,
          ),
        ),
      );
      for (const size of sizes) {
        if (size === undefined) complete = false;
        else bytes += size;
      }
    }
  }
  return { bytes, complete };
}

/** Depth-1 breakdown: each direct child directory sized recursively, plus
 * the root's own files as one `<files>` entry. */
export async function depthOneSizes(
  root: string,
  deadline: number,
): Promise<{ entries: { path: string; bytes: number }[]; complete: boolean } | undefined> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return undefined;
  }
  let complete = true;
  let looseBytes = 0;
  const results: { path: string; bytes: number }[] = [];
  const dirs = entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink());
  for (const entry of entries) {
    if (entry.isFile()) {
      try {
        looseBytes += (await lstat(join(root, entry.name))).size;
      } catch {
        complete = false;
      }
    }
  }
  const sized = await Promise.all(
    dirs.map(async (entry) => {
      const path = join(root, entry.name);
      return { path, result: await directorySize(path, deadline) };
    }),
  );
  for (const { path, result } of sized) {
    if (!result.complete) complete = false;
    results.push({ path, bytes: result.bytes });
  }
  if (looseBytes > 0) results.push({ path: join(root, "<files>"), bytes: looseBytes });
  return { entries: results.sort((a, b) => b.bytes - a.bytes), complete };
}
