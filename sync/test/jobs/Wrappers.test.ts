import { afterEach, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { BunServices } from "@effect/platform-bun"
import { Array as Arr, Effect, Layer, Order, Schema } from "effect"

import { syncEnvPaths } from "#domain/Harness"
import { joinPath } from "#domain/PathText"
import {
  WRAPPER_MARKER,
  readWrapperState,
  reconcileWrapperFiles,
  renderLaunchWrapper,
  renderManagedToolWrapper,
  wrapperDestinations,
} from "#jobs/Wrappers"
import { FilesPosix } from "#platform/Files"
import { Output } from "#services/Output"

const { join } = path
const json = Schema.fromJsonString(Schema.Unknown)
const roots: string[] = []
const fixture = () => {
  const home = mkdtempSync(join(tmpdir(), "sync-wrappers-"))
  roots.push(home)
  return { ...syncEnvPaths(home), harnesses: [], platform: "linux" as const }
}
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})
const warnings: string[] = []
const output = Layer.succeed(
  Output,
  Output.of({
    write: () => Effect.void,
    writeError: () => Effect.void,
    err: () => Effect.void,
    warn: (message) =>
      Effect.sync(() => {
        warnings.push(message)
      }),
  }),
)
const layer = Layer.mergeAll(BunServices.layer, FilesPosix, output)

test("rendered scripts quote arguments and forward caller arguments", () => {
  const script = renderLaunchWrapper("/home/o'hare/runtime", "a'b")
  expect(script).toContain("'/home/o'\"'\"'hare/runtime/sync-current/sync'")
  expect(script).toContain("launch 'a'\"'\"'b' -- \"$@\"")
  expect(renderManagedToolWrapper("/some tool", ["--config", "a'b"])).toContain(
    "exec '/some tool' '--config' 'a'\"'\"'b' \"$@\"",
  )
  const destinations = wrapperDestinations(fixture())
  expect(Arr.map((entry: { readonly path: string }) => path.basename(entry.path))(destinations)).toEqual([
    "mcporter",
    "paseo",
    "summarize",
  ])
})

test("Windows wrappers link to the installed runtime under the command name", () => {
  const env = { ...fixture(), platform: "win32" as const }
  const destinations = wrapperDestinations(env)
  const names = Arr.map((entry: { readonly path: string }) => path.basename(entry.path))(destinations)
  expect(names).toEqual(["mcporter.exe", "paseo.exe", "summarize.exe"])
  const executable = joinPath(env.runtimeHome, "sync-current", "sync.exe")
  expect(destinations).toEqual(
    Arr.map((name: string) => ({ path: joinPath(env.home, ".local", "bin", name), executable }))(names),
  )
})

test("reconciliation owns marked files, preserves conflicts and removes only safe stale files", async () => {
  const env = fixture()
  const bin = join(env.home, ".local", "bin")
  const state = join(env.managedStateHome, "wrappers.json")
  mkdirSync(bin, { recursive: true })
  mkdirSync(env.managedStateHome, { recursive: true })
  const stale = join(bin, "stale")
  const outside = join(env.home, "outside")
  const conflict = join(bin, "user")
  const link = join(bin, "link")
  const managed = join(bin, "managed")
  writeFileSync(stale, `# ${WRAPPER_MARKER}\n`)
  writeFileSync(outside, `# ${WRAPPER_MARKER}\n`)
  writeFileSync(conflict, "user script")
  symlinkSync(outside, link)
  const initial = await Effect.runPromise(
    Schema.encodeEffect(json)({ version: 1, entries: [stale, outside] }),
  )
  writeFileSync(state, initial)
  const content = `#!/bin/sh\n# ${WRAPPER_MARKER}\nexit 0\n`
  const desired = Arr.map((target: string) => ({ path: target, content }))([managed, conflict, link])
  const result = await Effect.runPromise(reconcileWrapperFiles(env, desired).pipe(Effect.provide(layer)))
  expect(result).toEqual({
    owned: [managed],
    conflicts: [link, conflict, outside],
    removed: [stale],
  })
  expect(existsSync(stale)).toBe(false)
  expect(readFileSync(outside, "utf8")).toContain(WRAPPER_MARKER)
  expect(readFileSync(conflict, "utf8")).toBe("user script")
  expect(lstatSync(link).isSymbolicLink()).toBe(true)
  expect(statSync(managed).mode & 0o777).toBe(0o755)
  const persisted = await Effect.runPromise(Schema.decodeEffect(json)(readFileSync(state, "utf8")))
  expect(persisted).toEqual({
    version: 1,
    entries: [managed],
  })
  const inode = statSync(managed).ino
  chmodSync(managed, 0o644)
  await Effect.runPromise(reconcileWrapperFiles(env, desired).pipe(Effect.provide(layer)))
  expect(statSync(managed).ino).toBe(inode)
  expect(statSync(managed).mode & 0o777).toBe(0o755)
})

test("linked launchers follow the runtime, replace scripts, preserve conflicts and clean up", async () => {
  const env = fixture()
  const bin = join(env.home, ".local", "bin")
  mkdirSync(bin, { recursive: true })
  mkdirSync(env.managedStateHome, { recursive: true })
  const release = (name: string) => {
    const file = join(env.home, name)
    // Invalid UTF-8 around the marker, as in a compiled executable.
    writeFileSync(file, Buffer.concat([Buffer.from([255, 254]), Buffer.from(WRAPPER_MARKER + name)]))
    return file
  }
  const [first, second] = [release("first.exe"), release("second.exe")]
  const script = join(bin, "tool.cmd")
  const launcher = join(bin, "tool.exe")
  const foreign = join(bin, "user.exe")
  writeFileSync(script, `@echo off\r\nrem ${WRAPPER_MARKER}\r\n`)
  writeFileSync(foreign, "user program")
  writeFileSync(`${launcher}.tmp`, "user download")
  const state = await Effect.runPromise(Schema.encodeEffect(json)({ version: 1, entries: [script] }))
  writeFileSync(join(env.managedStateHome, "wrappers.json"), state)
  const reconcile = (executable: string | null) => {
    const desired =
      executable === null
        ? []
        : Arr.map((target: string) => ({ path: target, executable }))([launcher, foreign])
    return Effect.runPromise(reconcileWrapperFiles(env, desired).pipe(Effect.provide(layer)))
  }
  // A failed link leaves the previous launcher in place.
  expect(await reconcile(join(env.home, "missing.exe")).catch(() => "failed")).toBe("failed")
  expect(existsSync(script)).toBe(true)
  expect(await reconcile(first)).toEqual({ owned: [launcher], conflicts: [foreign], removed: [script] })
  expect(statSync(launcher).ino).toBe(statSync(first).ino)
  await reconcile(first)
  expect(statSync(launcher).ino).toBe(statSync(first).ino)
  await reconcile(second)
  expect(statSync(launcher).ino).toBe(statSync(second).ino)
  expect(await reconcile(null)).toEqual({ owned: [], conflicts: [], removed: [launcher] })
  expect(Arr.sort(readdirSync(bin), Order.String)).toEqual(["tool.exe.tmp", "user.exe"])
  expect(readFileSync(foreign, "utf8")).toBe("user program")
  expect(existsSync(second)).toBe(true)
})

test("invalid and JSONC state is handled without trusting relative paths", async () => {
  const env = fixture()
  mkdirSync(env.managedStateHome, { recursive: true })
  const state = join(env.managedStateHome, "wrappers.json")
  writeFileSync(state, '{ // comment\n "version": 1, "entries": ["relative", "/z", "/z", "/a",], }')
  const valid = await Effect.runPromise(readWrapperState(state).pipe(Effect.provide(layer)))
  expect(valid).toEqual({ version: 1, entries: ["/a", "/z"] })
  writeFileSync(state, '{"version": 2, "entries": []}')
  warnings.length = 0
  const invalid = await Effect.runPromise(readWrapperState(state).pipe(Effect.provide(layer)))
  expect(invalid).toEqual({ version: 1, entries: [] })
  expect(warnings).toHaveLength(1)
})
