import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { BunFileSystem } from "@effect/platform-bun"
import { Effect, Layer } from "effect"

import { supportedHarness } from "#domain/Harness"
import { syncJsonConfig } from "#jobs/JsonConfig"
import { FilesPosix } from "#platform/Files"

const { join } = path
const live = Layer.mergeAll(FilesPosix, BunFileSystem.layer)

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})
test("preserves destination-only paths while managed values win", async () => {
  const root = mkdtempSync(join(tmpdir(), "json-config-"))
  roots.push(root)
  const src = join(root, "source")
  const dst = join(root, "dest")
  writeFileSync(src, '{ // comment\n "nested": {"managed": 1},\n}')
  writeFileSync(dst, '{"nested":{"managed":2,"local":3}}')
  await Effect.runPromise(
    syncJsonConfig(src, dst, ["nested.managed", "nested.local"]).pipe(Effect.provide(live)),
  )
  expect(readFileSync(dst, "utf8")).toBe('{\n  "nested": {\n    "managed": 1,\n    "local": 3\n  }\n}\n')
})
test("copies original JSONC verbatim when nothing is preserved", async () => {
  const root = mkdtempSync(join(tmpdir(), "json-config-"))
  roots.push(root)
  const src = join(root, "source")
  const dst = join(root, "dest")
  const text = '{ /* comment */ "x": 1, }'
  writeFileSync(src, text)
  await Effect.runPromise(syncJsonConfig(src, dst).pipe(Effect.provide(live)))
  expect(readFileSync(dst, "utf8")).toBe(text)
})
test("manages the opencode server switch without losing the machine's own server settings", async () => {
  const root = mkdtempSync(join(tmpdir(), "json-config-"))
  roots.push(root)
  const src = join(root, "source")
  const dst = join(root, "dest")
  const local = '"password":"local","port":4100,"remote":{"route":"abc"},"env":{"A":"1"}'
  writeFileSync(src, '{"disabled":true}')
  writeFileSync(dst, `{"disabled":false,${local}}`, { mode: 0o600 })
  const paths = supportedHarness(root, "opencode", "linux")?.preserveJsonKeys["service.json"]
  await Effect.runPromise(syncJsonConfig(src, dst, paths).pipe(Effect.provide(live)))
  expect(await Bun.file(dst).json()).toEqual({
    disabled: true,
    password: "local",
    port: 4100,
    remote: { route: "abc" },
    env: { A: "1" },
  })
  expect(statSync(dst).mode & 0o777).toBe(0o600)
})
