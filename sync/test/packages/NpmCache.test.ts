import { afterEach, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { BunServices } from "@effect/platform-bun"
import { Array as Arr, Effect, Layer, Option, Schema } from "effect"
import type { FileSystem, Path } from "effect"

import {
  currentCachedPackage,
  npmCacheLayout,
  prepareNpmPackage,
  refreshNpmPackage,
} from "#packages/NpmCache"
import { Host } from "#platform/Host"
import type { Links } from "#platform/Links"
import { LinksPosix } from "#platform/Links"
import type { Lock } from "#platform/Lock"
import { LockPosix } from "#platform/Lock"
import { Proc } from "#platform/Proc"
import { RunningExecutables } from "#platform/RunningExecutables"
import { Http, HttpError, Live as HttpLive } from "#services/Http"
import { Output } from "#services/Output"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})
const spec = { tool: "tool", package: "@scope/tool", bin: "tool" }
const ok = { exitCode: 0, stdout: "", stderr: "", timedOut: false, outputLimited: false }

test("installs, rotates versions, and falls back to the healthy cache", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "npm-cache-"))
  dirs.push(home)
  const options = { home, cacheHome: path.join(home, "cache") }
  let version = "1.0.0"
  let fail = false
  const commands: string[][] = []
  const proc = Proc.of({
    runAttached: () => Effect.succeed(0),
    run: (args) =>
      Effect.sync(() => {
        commands.push([...args])
        if (args[1] === "view") {
          return { ...ok, exitCode: fail ? 1 : 0, stdout: version }
        }
        if (args[1] === "install") {
          const stage = args[3] ?? ""
          const binary = path.join(stage, "node_modules/.bin/tool")
          const pkg = path.join(stage, "node_modules/@scope/tool")
          mkdirSync(path.dirname(binary), { recursive: true })
          mkdirSync(pkg, { recursive: true })
          writeFileSync(binary, "#!/bin/sh\nexit 0\n")
          chmodSync(binary, 0o755)
          writeFileSync(path.join(pkg, "package.json"), `{ "name": "@scope/tool", "version": "${version}" }`)
        }
        return ok
      }),
    resolveExecutable: () => Effect.succeedNone,
    commandExists: () => Effect.succeed(true),
    outcome: () => Effect.succeed({ _tag: "Success" }),
  })
  const now = Effect.succeed(0)
  const running = RunningExecutables.of({ get: Effect.succeedSome(new Set<string>()) })
  const layer = Layer.mergeAll(
    BunServices.layer,
    LinksPosix,
    LockPosix,
    Layer.succeed(
      Host,
      Host.of({
        platform: "darwin",
        arch: "arm64",
        pid: 123,
        uid: 1,
        home,
        cacheHome: options.cacheHome,
        env: {},
        now,
        isPidAlive: () => Effect.succeed(true),
      }),
    ),
    Layer.succeed(Proc, proc),
    Layer.succeed(RunningExecutables, running),
    Layer.succeed(
      Http,
      Http.of({
        getOk: (url) => Effect.fail(HttpError.make({ url, message: "offline" })),
        redirectLocation: (url) =>
          Effect.fail(HttpError.make({ url, message: "unexpected redirect lookup" })),
      }),
    ),
    Layer.succeed(
      Output,
      Output.of({
        write: () => Effect.void,
        writeError: () => Effect.void,
        err: () => Effect.void,
        warn: () => Effect.void,
      }),
    ),
  )
  const run = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      Host | Http | Proc | RunningExecutables | Output | Lock | Links | FileSystem.FileSystem | Path.Path
    >,
  ) => Effect.runPromise(effect.pipe(Effect.provide(layer)))
  const first = await run(prepareNpmPackage(spec, options))
  expect(first.resolvedVersion).toBe("1.0.0")
  expect(readlinkSync(first.layout.currentLink)).toBe("versions/1.0.0")
  version = "2.0.0"
  expect(await run(refreshNpmPackage(spec, options))).toBe(true)
  expect(readlinkSync(first.layout.previousLink)).toBe("versions/1.0.0")
  fail = true
  const fallback = await run(prepareNpmPackage(spec, options))
  expect(fallback.resolvedVersion).toBe("2.0.0")
  const installs = Arr.filter<string[]>((cmd) => cmd[1] === "install")(commands)
  expect(installs).toHaveLength(2)
  writeFileSync(path.join(first.layout.versionsDir, "2.0.0/node_modules/@scope/tool/package.json"), "{}")
  const invalid = await run(currentCachedPackage(spec, options))
  expect(Option.isNone(invalid)).toBe(true)
})

test("resolves latest from the registry document and falls back to npm view", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "npm-cache-"))
  dirs.push(home)
  const requested: string[] = []
  let registryUp = true
  const server = Bun.serve({
    port: 0,
    fetch: (request) => {
      requested.push(new URL(request.url).pathname)
      return registryUp
        ? Response.json({ name: "@scope/tool", version: "3.1.4-alpha-beta+build-info" })
        : new Response("", { status: 503 })
    },
  })
  const commands: string[][] = []
  const proc = Proc.of({
    runAttached: () => Effect.succeed(0),
    run: (args) =>
      Effect.sync(() => {
        commands.push([...args])
        if (args[1] === "view") {
          return { ...ok, stdout: "3.1.5\n" }
        }
        const stage = args[3] ?? ""
        const binary = path.join(stage, "node_modules/.bin/tool")
        const pkg = path.join(stage, "node_modules/@scope/tool")
        mkdirSync(path.dirname(binary), { recursive: true })
        mkdirSync(pkg, { recursive: true })
        writeFileSync(binary, "#!/bin/sh\nexit 0\n")
        chmodSync(binary, 0o755)
        const requestedSpec = args.at(-1) ?? ""
        const version = /@([^@]+)$/u.exec(requestedSpec)?.[1] ?? ""
        writeFileSync(path.join(pkg, "package.json"), `{ "name": "@scope/tool", "version": "${version}" }`)
        return ok
      }),
    resolveExecutable: () => Effect.succeedNone,
    commandExists: () => Effect.succeed(true),
    outcome: () => Effect.succeed({ _tag: "Success" }),
  })
  const host = Host.of({
    platform: "darwin",
    arch: "arm64",
    pid: 123,
    uid: 1,
    home,
    cacheHome: path.join(home, "cache"),
    env: {},
    now: Effect.succeed(0),
    isPidAlive: () => Effect.succeed(true),
  })
  const layer = Layer.mergeAll(
    BunServices.layer,
    LinksPosix,
    LockPosix,
    HttpLive,
    Layer.succeed(Host, host),
    Layer.succeed(Proc, proc),
    Layer.succeed(RunningExecutables, RunningExecutables.of({ get: Effect.succeedNone })),
    Layer.succeed(
      Output,
      Output.of({
        write: () => Effect.void,
        writeError: () => Effect.void,
        err: () => Effect.void,
        warn: () => Effect.void,
      }),
    ),
  )
  const options = {
    home,
    cacheHome: path.join(home, "cache"),
    registry: `http://127.0.0.1:${server.port}/npm`,
    running: Option.none(),
  }
  try {
    const fromRegistry = await Effect.runPromise(
      refreshNpmPackage(spec, options).pipe(Effect.as(true), Effect.provide(layer)),
    )
    expect(fromRegistry).toBe(true)
    expect(requested).toEqual(["/npm/@scope%2ftool/latest"])
    expect(Arr.some<string[]>((cmd) => cmd[1] === "view")(commands)).toBe(false)
    expect(readlinkSync(npmCacheLayout(spec, options).currentLink)).toBe(
      "versions/3.1.4-alpha-beta+build-info",
    )
    registryUp = false
    await Effect.runPromise(refreshNpmPackage(spec, options).pipe(Effect.provide(layer)))
    expect(Arr.some<string[]>((cmd) => cmd[1] === "view")(commands)).toBe(true)
    expect(readlinkSync(npmCacheLayout(spec, options).currentLink)).toBe("versions/3.1.5")
  } finally {
    await server.stop(true)
  }
})

test("cache keys distinguish packages and malformed current links are ignored", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "npm-cache-"))
  dirs.push(home)
  const options = { home, cacheHome: path.join(home, "cache") }
  const layout = npmCacheLayout(spec, options)
  expect(layout.versionsDir).not.toBe(npmCacheLayout({ ...spec, package: "other" }, options).versionsDir)
  mkdirSync(path.dirname(layout.currentLink), { recursive: true })
  symlinkSync("versions/missing", layout.currentLink)
  const now = Effect.succeed(0)
  const layer = Layer.mergeAll(
    BunServices.layer,
    LinksPosix,
    Layer.succeed(
      Host,
      Host.of({
        platform: "darwin",
        arch: "arm64",
        pid: 1,
        uid: 1,
        home,
        cacheHome: options.cacheHome,
        env: {},
        now,
        isPidAlive: () => Effect.succeed(true),
      }),
    ),
  )
  const current = await Effect.runPromise(currentCachedPackage(spec, options).pipe(Effect.provide(layer)))
  expect(Option.isNone(current)).toBe(true)
})

test("Windows resolves native, Node and Bun targets without invoking shell shims or escaping the package", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "npm-cache-win-"))
  dirs.push(home)
  const options = { home, cacheHome: path.join(home, "cache") }
  const layout = npmCacheLayout(spec, options)
  const root = path.join(layout.versionsDir, "1.0.0")
  const pkg = path.join(root, "node_modules/@scope/tool")
  mkdirSync(path.join(pkg, "bin"), { recursive: true })
  symlinkSync(root, layout.currentLink, "junction")
  const host = Host.of({
    platform: "win32",
    arch: "x64",
    pid: 123,
    uid: -1,
    home,
    cacheHome: options.cacheHome,
    env: {},
    now: Effect.succeed(0),
    isPidAlive: () => Effect.succeed(true),
  })
  const layer = Layer.mergeAll(BunServices.layer, LinksPosix, Layer.succeed(Host, host))
  const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))
  const cached = (target: string, content: string, engines = {}) => {
    writeFileSync(
      path.join(pkg, "package.json"),
      Effect.runSync(encode({ name: spec.package, version: "1.0.0", bin: { tool: target }, engines })),
    )
    writeFileSync(path.join(pkg, target), content)
    return Effect.runPromise(
      currentCachedPackage(spec, options).pipe(Effect.map(Option.getOrUndefined), Effect.provide(layer)),
    )
  }
  const bin = path.join(layout.currentLink, "node_modules/@scope/tool/bin")
  expect(await cached("bin/tool.exe", "MZ")).toMatchObject({
    currentBin: path.join(bin, "tool.exe"),
    leadingArgs: [],
  })
  expect(await cached("bin/tool", "#!/usr/bin/env node")).toMatchObject({
    currentBin: "node",
    leadingArgs: [path.join(bin, "tool")],
  })
  const shebang = await cached("bin/tool.js", "#!/usr/bin/env bun", { node: ">=20" })
  expect(shebang?.currentBin).toBe("bun")
  const engine = await cached("bin/tool.js", "Bun.version", { bun: ">=1" })
  expect(engine?.currentBin).toBe("bun")
  expect(await cached("../../evil.js", "evil")).toBeUndefined()
})
