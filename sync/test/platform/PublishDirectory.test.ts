import { expect, test } from "bun:test"

import { Effect, Fiber, FileSystem, Layer, PlatformError } from "effect"
import { TestClock } from "effect/testing"

import { Host, PosixLayer } from "#platform/Host"
import { publishDirectory } from "#platform/PublishDirectory"

const denied = (reason: PlatformError.SystemErrorTag) =>
  PlatformError.systemError({ _tag: reason, module: "FileSystem", method: "rename" })

const publish = async (platform: string, reason: PlatformError.SystemErrorTag, failures: number) => {
  let attempts = 0
  const files = FileSystem.layerNoop({
    rename: () =>
      Effect.suspend(() => {
        attempts += 1
        return attempts > failures ? Effect.void : Effect.fail(denied(reason))
      }),
  })
  const host = Layer.effect(
    Host,
    Effect.gen(function* () {
      const service = yield* Host
      return Host.of({ ...service, platform })
    }),
  ).pipe(Layer.provide(PosixLayer))
  const clock = TestClock.layer()
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const child = yield* publishDirectory("stage", "release").pipe(Effect.result, Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      return yield* Fiber.join(child)
    }).pipe(Effect.provide([files, host, clock])),
  )
  return { attempts, outcome: result._tag }
}

test.each(["PermissionDenied", "Busy"] as const)(
  "Windows publication survives a transient %s rename failure",
  async (reason) => {
    expect(await publish("win32", reason, 3)).toEqual({ attempts: 4, outcome: "Success" })
  },
)

test("Windows publication reports a lock that never clears", async () => {
  const { attempts, outcome } = await publish("win32", "PermissionDenied", Infinity)
  expect(outcome).toBe("Failure")
  expect(attempts).toBeGreaterThan(1)
})

test.each([
  ["linux", "PermissionDenied"],
  ["win32", "NotFound"],
] as const)("%s publication fails immediately on %s", async (platform, reason) => {
  expect(await publish(platform, reason, 1)).toEqual({ attempts: 1, outcome: "Failure" })
})
