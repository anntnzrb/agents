import { afterEach, expect, test } from "bun:test"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Layer, String as Str } from "effect"

import { installRuntimeRelease, pruneUnreferencedReleases } from "#jobs/RuntimeRelease"
import { FilesPosix } from "#platform/Files"
import { PosixLayer } from "#platform/Host"
import { LinksPosix } from "#platform/Links"
import { ProcLive } from "#platform/Proc"
import { PosixLayer as OutputLive } from "#services/Output"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})
const layer = Layer.mergeAll(
  BunFileSystem.layer,
  BunPath.layer,
  FilesPosix,
  PosixLayer,
  LinksPosix,
  ProcLive,
  OutputLive,
)
const runtimeSource =
  'import { usage } from "fixture"\nif (process.argv[2] === "--help") console.log(usage)\n'
const fixture = () => {
  const root = mkdtempSync(path.join(tmpdir(), "runtime-release-"))
  roots.push(root)
  const sourceRoot = path.join(root, "source")
  cpSync(new URL("../fixtures/runtime", import.meta.url), sourceRoot, { recursive: true })
  writeFileSync(path.join(sourceRoot, "src", "main.ts"), runtimeSource)
  return {
    _tag: "SyncRuntimeInstall" as const,
    sourceRoot,
    releasesRoot: path.join(root, "releases"),
    currentLink: path.join(root, "current"),
    timeoutMs: 60_000,
  }
}

test("installs a compiled release, reuses it, and publishes changed sources atomically", async () => {
  const job = fixture()
  await Effect.runPromise(installRuntimeRelease(job).pipe(Effect.provide(layer)))
  const first = realpathSync(job.currentLink)
  const binary = process.platform === "win32" ? "sync.exe" : "sync"
  expect(existsSync(path.join(first, binary))).toBe(true)
  expect(readFileSync(path.join(first, ".release-complete"), "utf8")).toBe(`${path.basename(first)}\n`)
  expect(new Set(readdirSync(first))).toEqual(new Set([".release-complete", binary]))
  await Effect.runPromise(installRuntimeRelease(job).pipe(Effect.provide(layer)))
  expect(realpathSync(job.currentLink)).toBe(first)
  writeFileSync(path.join(job.sourceRoot, "src", "main.ts"), `${runtimeSource}// changed\n`)
  await Effect.runPromise(installRuntimeRelease(job).pipe(Effect.provide(layer)))
  expect(realpathSync(job.currentLink)).not.toBe(first)
  expect(existsSync(first)).toBe(true)
  await Effect.runPromise(
    pruneUnreferencedReleases(job.releasesRoot, job.currentLink, 60_000).pipe(Effect.provide(layer)),
  )
  expect(existsSync(first)).toBe(false)
})

test.each([127, 0])("rebuilds a cached release with silent --help (status %i)", async (status) => {
  const job = fixture()
  await Effect.runPromise(installRuntimeRelease(job).pipe(Effect.provide(layer)))
  const first = realpathSync(job.currentLink)
  const binary = path.join(first, process.platform === "win32" ? "sync.exe" : "sync")
  // Linux can still hold the smoke-tested binary; writing to a running file fails with ETXTBSY.
  rmSync(binary)
  writeFileSync(
    binary,
    process.platform === "win32" ? `@exit /b ${status}\r\n` : `#!/bin/sh\nexit ${status}\n`,
    { mode: 0o755 },
  )
  expect(statSync(binary).size).toBeLessThan(1024)
  await Effect.runPromise(installRuntimeRelease(job).pipe(Effect.provide(layer)))
  expect(realpathSync(job.currentLink)).toBe(first)
  expect(statSync(binary).size).toBeGreaterThan(1024)
})

test("failure leaves current intact and removes staging directory", async () => {
  const job = fixture()
  mkdirSync(job.releasesRoot)
  const previous = path.join(job.releasesRoot, "previous")
  mkdirSync(previous)
  symlinkSync(previous, job.currentLink, process.platform === "win32" ? "junction" : undefined)
  writeFileSync(path.join(job.sourceRoot, "src", "main.ts"), "this is not valid TypeScript !!!")
  const result = await Effect.runPromise(
    installRuntimeRelease(job).pipe(Effect.result, Effect.provide(layer)),
  )
  expect(result._tag).toBe("Failure")
  expect(realpathSync(job.currentLink)).toBe(realpathSync(previous))
  expect(readdirSync(job.releasesRoot)).toEqual(["previous"])
})

test("pruning preserves incomplete and foreign directories, and reclaims dead stages", async () => {
  const job = fixture()
  mkdirSync(job.releasesRoot)
  const current = path.join(job.releasesRoot, Str.repeat(64)("a"))
  const old = path.join(job.releasesRoot, Str.repeat(64)("b"))
  const incomplete = path.join(job.releasesRoot, Str.repeat(64)("c"))
  const stage = path.join(job.releasesRoot, ".stage-99999999-dead")
  for (const dir of [current, old, incomplete, stage]) {
    mkdirSync(dir)
  }
  for (const dir of [current, old]) {
    writeFileSync(path.join(dir, process.platform === "win32" ? "sync.exe" : "sync"), "binary")
    writeFileSync(path.join(dir, ".release-complete"), "complete\n")
  }
  symlinkSync(current, job.currentLink, process.platform === "win32" ? "junction" : undefined)
  await Effect.runPromise(
    pruneUnreferencedReleases(job.releasesRoot, job.currentLink, 60_000).pipe(Effect.provide(layer)),
  )
  expect(existsSync(current)).toBe(true)
  expect(existsSync(old)).toBe(false)
  expect(existsSync(incomplete)).toBe(true)
  expect(existsSync(stage)).toBe(false)
})

const binaryName = process.platform === "win32" ? "sync.exe" : "sync"

test("pruning retries a release whose earlier removal lost only its marker", async () => {
  const job = fixture()
  const current = path.join(job.releasesRoot, Str.repeat(64)("a"))
  const partial = path.join(job.releasesRoot, Str.repeat(64)("b"))
  const foreign = path.join(job.releasesRoot, Str.repeat(64)("c"))
  for (const dir of [current, partial, foreign]) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, binaryName), "binary")
  }
  writeFileSync(path.join(foreign, "notes.txt"), "user data")
  symlinkSync(current, job.currentLink, process.platform === "win32" ? "junction" : undefined)
  await Effect.runPromise(
    pruneUnreferencedReleases(job.releasesRoot, job.currentLink, 60_000).pipe(Effect.provide(layer)),
  )
  expect(existsSync(current)).toBe(true)
  expect(existsSync(partial)).toBe(false)
  expect(readdirSync(foreign)).toContain("notes.txt")
})

test.if(process.platform === "win32")("pruning removes a running release once it exits", async () => {
  const job = fixture()
  const current = path.join(job.releasesRoot, Str.repeat(64)("a"))
  const running = path.join(job.releasesRoot, Str.repeat(64)("b"))
  for (const dir of [current, running]) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, ".release-complete"), "complete\n")
  }
  writeFileSync(path.join(current, binaryName), "binary")
  const binary = path.join(running, binaryName)
  cpSync(process.execPath, binary)
  symlinkSync(current, job.currentLink, "junction")
  const prune = () =>
    Effect.runPromise(
      pruneUnreferencedReleases(job.releasesRoot, job.currentLink, 60_000).pipe(Effect.provide(layer)),
    )
  const child = Bun.spawn([binary, "-e", "setTimeout(() => {}, 60_000)"], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  })
  try {
    await prune()
    expect(existsSync(binary)).toBe(true)
    expect(child.exitCode).toBeNull()
  } finally {
    child.kill()
    await child.exited
  }
  await prune()
  expect(readdirSync(job.releasesRoot)).toEqual([path.basename(current)])
})

test.each(["export {}", 'console.log("unrelated output")'])(
  "rejects a successful runtime without sync help: %s",
  async (source) => {
    const job = fixture()
    writeFileSync(path.join(job.sourceRoot, "src/main.ts"), source)
    const result = await Effect.runPromise(
      installRuntimeRelease(job).pipe(Effect.result, Effect.provide(layer)),
    )
    expect(result._tag).toBe("Failure")
    expect(existsSync(job.currentLink)).toBe(false)
    expect(readdirSync(job.releasesRoot)).toEqual([])
  },
)
