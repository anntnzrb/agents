import { expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { BunFileSystem } from "@effect/platform-bun"
import { Effect, Fiber, Layer, Path } from "effect"
import { TestClock } from "effect/testing"

import { harnessFromAdapter } from "#domain/Harness"
import { HARNESS_ADAPTERS } from "#domain/HarnessAdapters"
import type { ExtensionDepsHookPlan } from "#domain/Plan"
import { FilesPosix } from "#platform/Files"
import { prepareExtensionHookStates, preservePathsByDst, withSyncDeadline } from "#programs/RunSync"
import { Output, PosixLayer as OutputLive } from "#services/Output"

const layer = Layer.mergeAll(BunFileSystem.layer, Path.layer, FilesPosix, OutputLive)

test("prepared hook state preserves generated entries only when the fingerprint matches", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "sync-hook-program-"))
  try {
    const adapter = HARNESS_ADAPTERS[0]
    if (adapter === undefined) {
      throw new Error("missing adapter")
    }
    const source = path.join(root, "source")
    const target = path.join(root, "target")
    mkdirSync(source)
    mkdirSync(target)
    writeFileSync(path.join(source, "index.ts"), "export {}")
    const hook: ExtensionDepsHookPlan = {
      _tag: "ExtensionDeps",
      harness: harnessFromAdapter(adapter, root),
      jobRoot: root,
      root: target,
      sourceRoot: source,
      relativeRoot: "extensions",
      statePath: path.join(root, "state.json"),
      timeoutMs: 1000,
    }
    const initial = await Effect.runPromise(prepareExtensionHookStates([hook]).pipe(Effect.provide(layer)))
    const prepared = initial.get(hook.statePath)
    expect(prepared?.state.shouldSkip).toBe(false)
    mkdirSync(path.join(target, "node_modules"))
    writeFileSync(
      hook.statePath,
      `{"fingerprint":"${prepared?.state.fingerprint ?? ""}","generatedEntries":["node_modules"]}`,
    )
    const matching = await Effect.runPromise(prepareExtensionHookStates([hook]).pipe(Effect.provide(layer)))
    expect(preservePathsByDst(matching).get(root)).toEqual(["extensions/node_modules"])
    writeFileSync(path.join(source, "index.ts"), "export const changed = true")
    const changed = await Effect.runPromise(prepareExtensionHookStates([hook]).pipe(Effect.provide(layer)))
    expect(preservePathsByDst(changed).size).toBe(0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("the sync deadline cancels work before reporting the timeout", async () => {
  const events: string[] = []
  const record = (message: string) => Effect.sync(() => void events.push(message))
  const output = Output.of({ write: record, writeError: record, err: record, warn: record })
  const clock = TestClock.layer()
  const status = await Effect.runPromise(
    Effect.gen(function* () {
      const work = Effect.never.pipe(Effect.ensuring(record("cleaned")))
      const child = yield* work.pipe(withSyncDeadline, Effect.forkChild)
      yield* TestClock.adjust("15 minutes")
      return yield* Fiber.join(child)
    }).pipe(Effect.provideService(Output, output), Effect.provide(clock)),
  )
  expect(status).toBe(124)
  expect(events).toEqual(["cleaned", "timed out after 900s"])
})

test("deadline cleanup cannot hold the process past its grace period", async () => {
  const timed = Layer.merge(OutputLive, TestClock.layer())
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const work = Effect.never.pipe(Effect.ensuring(Effect.sleep("31 seconds")))
      const child = yield* work.pipe(withSyncDeadline, Effect.result, Effect.forkChild)
      yield* TestClock.adjust("930 seconds")
      const outcome = yield* Fiber.join(child)
      yield* TestClock.adjust("1 second")
      return outcome
    }).pipe(Effect.provide(timed)),
  )
  expect(result._tag).toBe("Failure")
  if (result._tag === "Failure") {
    expect(result.failure._tag).toBe("DeadlineCleanupOverrun")
  }
})
