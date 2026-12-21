import { expect, test } from "bun:test"

import { Effect, Layer, Option } from "effect"

import { ProcLive } from "#platform/Proc"
import { RunningExecutables, RunningExecutablesLive } from "#platform/RunningExecutables"

test("detects the current process executable when the platform can inspect it", async () => {
  const layer = RunningExecutablesLive.pipe(Layer.provide(ProcLive))
  const program = Effect.gen(function* () {
    const running = yield* RunningExecutables
    return yield* running.get
  })
  const result = await Effect.runPromise(program.pipe(Effect.provide(layer)))
  if (Option.isSome(result)) {
    expect(result.value.size).toBeGreaterThan(0)
  }
})
