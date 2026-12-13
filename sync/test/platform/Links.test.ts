import { afterEach, expect, test } from "bun:test"
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import pathModule from "node:path"

import { Effect, Option } from "effect"

import { Links, LinksPosix } from "#platform/Links"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const directory = (): string => {
  const dir = mkdtempSync(pathModule.join(tmpdir(), "sync-links-"))
  dirs.push(dir)
  return dir
}

test("reads missing and dangling links and atomically replaces targets", async () => {
  const dir = directory()
  const path = pathModule.join(dir, "current")
  await Effect.runPromise(
    Effect.gen(function* () {
      const links = yield* Links
      const missing = yield* links.readLinkTarget(path)
      expect(Option.isNone(missing)).toBe(true)
      yield* links.replaceLink(path, "missing-first")
      const first = yield* links.readLinkTarget(path)
      expect(first).toEqual(Option.some("missing-first"))
      yield* links.replaceLink(path, "../other")
      const second = yield* links.readLinkTarget(path)
      expect(second).toEqual(Option.some(pathModule.join("..", "other")))
      expect(readdirSync(dir)).toEqual(["current"])
    }).pipe(Effect.provide(LinksPosix)),
  )
})

test("refuses regular files and cleans up the temporary link", async () => {
  const dir = directory()
  const path = pathModule.join(dir, "current")
  writeFileSync(path, "unmanaged")
  await Effect.runPromise(
    Effect.gen(function* () {
      const links = yield* Links
      expect((yield* Effect.result(links.readLinkTarget(path)))._tag).toBe("Failure")
      expect((yield* Effect.result(links.replaceLink(path, "target")))._tag).toBe("Failure")
      expect(readFileSync(path, "utf8")).toBe("unmanaged")
      expect(readdirSync(dir)).toEqual(["current"])
    }).pipe(Effect.provide(LinksPosix)),
  )
})

test("refuses unmanaged real directories", async () => {
  const dir = directory()
  const path = pathModule.join(dir, "current")
  mkdirSync(pathModule.join(path, "nested"), { recursive: true })
  await Effect.runPromise(
    Effect.gen(function* () {
      const links = yield* Links
      expect((yield* Effect.result(links.readLinkTarget(path)))._tag).toBe("Failure")
      expect((yield* Effect.result(links.replaceLink(path, "target")))._tag).toBe("Failure")
      expect(lstatSync(path).isSymbolicLink()).toBe(false)
      expect(readdirSync(dir)).toEqual(["current"])
    }).pipe(Effect.provide(LinksPosix)),
  )
})

test("replaces a managed link repeatedly and keeps the directory clean", async () => {
  const dir = directory()
  const path = pathModule.join(dir, "current")
  await Effect.runPromise(
    Effect.gen(function* () {
      const links = yield* Links
      for (const target of ["one", "two", "three"]) {
        yield* links.replaceLink(path, target)
      }
      const third = yield* links.readLinkTarget(path)
      expect(third).toEqual(Option.some("three"))
      expect(readdirSync(dir)).toEqual(["current"])
    }).pipe(Effect.provide(LinksPosix)),
  )
})

test("republishing the resolved target is a no-op", async () => {
  const dir = directory()
  const path = pathModule.join(dir, "current")
  await Effect.runPromise(
    Effect.gen(function* () {
      const links = yield* Links
      yield* links.replaceLink(path, "one")
      const inode = lstatSync(path).ino
      yield* links.replaceLink(path, "one")
      expect(lstatSync(path).ino).toBe(inode)
      const target = yield* links.readLinkTarget(path)
      expect(target).toEqual(Option.some("one"))
      expect(readdirSync(dir)).toEqual(["current"])
    }).pipe(Effect.provide(LinksPosix)),
  )
})

test("publishes targets that do not exist yet", async () => {
  const dir = directory()
  const path = pathModule.join(dir, "current")
  await Effect.runPromise(
    Effect.gen(function* () {
      const links = yield* Links
      yield* links.replaceLink(path, "missing-version")
      const first = yield* links.readLinkTarget(path)
      expect(first).toEqual(Option.some("missing-version"))
      yield* links.replaceLink(path, "other-missing-version")
      const second = yield* links.readLinkTarget(path)
      expect(second).toEqual(Option.some("other-missing-version"))
    }).pipe(Effect.provide(LinksPosix)),
  )
})

test.if(process.platform !== "win32")("reads an existing relative symlink verbatim", async () => {
  const dir = directory()
  const path = pathModule.join(dir, "current")
  symlinkSync("../version", path)
  const target = await Effect.runPromise(
    Effect.gen(function* () {
      const links = yield* Links
      return yield* links.readLinkTarget(path)
    }).pipe(Effect.provide(LinksPosix)),
  )
  expect(target).toEqual(Option.some("../version"))
})
