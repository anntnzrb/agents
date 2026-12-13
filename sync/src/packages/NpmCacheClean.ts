import { Effect, FileSystem, Option, String as Str } from "effect"

import { joinPath } from "#domain/PathText"
import { Host } from "#platform/Host"
import { Lock } from "#platform/Lock"
import { Proc, processSucceeded } from "#platform/Proc"
import { Output } from "#services/Output"

const allocatedBytes = Effect.fn("NpmCacheClean.allocatedBytes")(function* (
  path: string,
): Effect.fn.Return<bigint, never, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  const entries = yield* fs.readDirectory(path).pipe(Effect.orElseSucceed(() => [] as string[]))
  let bytes = 0n
  for (const entry of entries) {
    const child = joinPath(path, entry)
    const info = yield* fs.lstat(child).pipe(Effect.option)
    if (Option.isNone(info)) {
      continue
    }
    if (info.value.type === "Directory") {
      bytes += yield* allocatedBytes(child)
    } else if (Option.isSome(info.value.blocks)) {
      bytes += info.value.blocks.value * 512n
    }
  }
  return bytes
})

const lockPaths = Effect.fn("NpmCacheClean.lockPaths")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const names = yield* fs
    .readDirectory(root)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([] as string[])))
  const paths: string[] = []
  for (const name of names) {
    const path = joinPath(root, name, "lock")
    if (yield* fs.exists(path)) {
      paths.push(path)
    }
  }
  return paths
})

const runClean = Effect.fn("NpmCacheClean.runClean")(function* () {
  const proc = yield* Proc
  const output = yield* Output
  const result = yield* proc.run(["npm", "cache", "clean", "--force"], { timeoutMs: 600_000 })
  if (result.timedOut || result.outputLimited) {
    yield* output.err(`npm cache clean --force ${result.timedOut ? "timed out" : "exceeded output limit"}`)
    return result.timedOut ? 124 : 1
  }
  if (result.exitCode !== 0) {
    const detail = Str.split(Str.trim(result.stderr || result.stdout), "\n").at(-1) ?? ""
    yield* output.err(
      `npm cache clean --force exited ${result.exitCode}${detail === "" ? "" : `: ${detail}`}`,
    )
    return result.exitCode
  }
  return 0
})

const cachePath = Effect.fn("NpmCacheClean.cachePath")(function* (home?: string) {
  const host = yield* Host
  if (host.platform !== "win32") {
    return joinPath(home ?? host.home, ".npm", "_cacache")
  }
  const proc = yield* Proc
  const config = yield* proc.run(["npm", "config", "get", "cache"], { timeoutMs: 10_000 })
  const directory = Str.trim(config.stdout)
  return processSucceeded(config) && directory !== "" ? joinPath(directory, "_cacache") : undefined
})

export const cleanNpmCache = Effect.fn("NpmCacheClean.cleanNpmCache")(function* (
  options: { readonly home?: string; readonly cacheHome?: string; readonly dryRun?: boolean } = {},
) {
  const host = yield* Host
  const fs = yield* FileSystem.FileSystem
  const proc = yield* Proc
  const lock = yield* Lock
  const output = yield* Output
  const say = (message: string) => output.write(`npm-cache-clean: ${message}\n`)
  if (!(yield* proc.commandExists("npm"))) {
    yield* say("skip npm: not installed")
    return 0
  }
  const cache = yield* cachePath(options.home)
  if (cache === undefined) {
    yield* output.err("cannot resolve npm cache directory")
    return 1
  }
  const info = yield* fs
    .stat(cache)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)))
  if (info?.type !== "Directory") {
    yield* say("skip npm: cache directory does not exist")
    return 0
  }
  const before = (yield* allocatedBytes(cache)) / 1_048_576n
  const paths = yield* lockPaths(joinPath(options.cacheHome ?? host.cacheHome, "npm-tools"))
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const acquired = yield* lock.tryAcquireAll(paths)
      if (Option.isNone(acquired)) {
        yield* say("skip npm: a launcher holds an npm-tools lock")
        return 0
      }
      if (options.dryRun === true) {
        yield* say("would run: npm cache clean --force")
        return 0
      }
      const status = yield* runClean()
      if (status !== 0) {
        return status
      }
      const after = (yield* allocatedBytes(cache)) / 1_048_576n
      yield* say(`npm cache ${before}M -> ${after}M`)
      return 0
    }),
  )
})
