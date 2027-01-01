import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { Effect, Fiber, Option, String as Str } from "effect"

import { MAX_OUTPUT_BYTES } from "#domain/Constants"
import { detailFromOutput } from "#domain/ProcessDetail"
import { capturedSpawnOptions, Proc, ProcLive } from "#platform/Proc"

const run = <A, E>(program: Effect.Effect<A, E, Proc>) =>
  Effect.runPromise(program.pipe(Effect.provide(ProcLive)))

describe("Proc", () => {
  test("captures both streams and translates failures", async () => {
    const result = await run(
      Effect.gen(function* () {
        const proc = yield* Proc
        const captured = yield* proc.run(["/bin/sh", "-c", "printf out; printf err >&2; exit 4"])
        const outcome = yield* proc.outcome(["/bin/sh", "-c", "printf problem >&2; exit 2"])
        return { captured, outcome }
      }),
    )
    expect(result.captured).toEqual({
      exitCode: 4,
      stdout: "out",
      stderr: "err",
      timedOut: false,
      outputLimited: false,
    })
    expect(result.outcome).toEqual({ _tag: "Failure", detail: "problem" })
    expect(detailFromOutput(" yes ", " ")).toBe("yes")
    expect(detailFromOutput("", "")).toBe("unknown error")
    expect(detailFromOutput(Str.repeat(2001)("a"), "")).toBe(`${Str.repeat(2000)("a")}…[truncated]`)
  })

  test("resolves commands using the supplied PATH and reports missing commands", async () => {
    const result = await run(
      Effect.gen(function* () {
        const proc = yield* Proc
        return {
          shell: yield* proc.resolveExecutable("sh", undefined, { PATH: "/bin" }),
          missing: yield* proc.run(["not-a-command"], { env: { PATH: null } }),
          outcome: yield* proc.outcome([]),
        }
      }),
    )
    const shell = Option.getOrUndefined(result.shell)
    expect(shell).toBe("/bin/sh")
    expect(result.missing.exitCode).toBe(127)
    expect(result.outcome).toEqual({ _tag: "MissingCommand" })
  })

  test("overlays and removes environment variables", async () => {
    const result = await run(
      Effect.gen(function* () {
        const proc = yield* Proc
        return yield* proc.run(["/bin/sh", "-c", `printf '%s:%s' "$SYNC_TEST" "\${HOME-unset}"`], {
          env: { SYNC_TEST: "value", HOME: null },
        })
      }),
    )
    expect(result.stdout).toBe("value:unset")
  })

  test("detaches captured commands except on Windows, where it hides their console", () => {
    expect(capturedSpawnOptions(true)).toEqual({ detached: false, windowsHide: true })
    expect(capturedSpawnOptions(false)).toEqual({ detached: true, windowsHide: true })
  })

  test("times out and kills descendants holding captured pipes", async () => {
    const result = await run(
      Effect.gen(function* () {
        const proc = yield* Proc
        return yield* proc.run(["/bin/sh", "-c", "printf ready; sleep 30 & wait"], { timeoutMs: 100 })
      }),
    )
    expect(result.timedOut).toBe(true)
    expect(result.stdout).toBe("ready")
  }, 5000)

  test("enforces a shared output byte cap", async () => {
    const result = await run(
      Effect.gen(function* () {
        const proc = yield* Proc
        return yield* proc.run(["/bin/sh", "-c", "yes x"], { timeoutMs: 5000 })
      }),
    )
    expect(result.outputLimited).toBe(true)
    expect(Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr)).toBe(MAX_OUTPUT_BYTES)
  }, 10_000)
})

test("captured and attached children preserve signal exit status", async () => {
  const result = await run(
    Effect.gen(function* () {
      const proc = yield* Proc
      const captured = yield* proc.run(["/bin/sh", "-c", "kill -KILL $$"])
      const attached = yield* proc.runAttached(["/bin/sh", "-c", "kill -TERM $$"], {})
      return { captured: captured.exitCode, attached }
    }),
  )
  expect(result).toEqual({ captured: 137, attached: 143 })
})

test("interrupting an attached child waits for its shutdown handler", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "sync-attached-"))
  try {
    await run(
      Effect.gen(function* () {
        const proc = yield* Proc
        const script = `trap 'sleep 0.1; touch "$ROOT/done"; exit' TERM
        touch "$ROOT/ready"
        while :; do sleep 0.1; done`
        const child = yield* Effect.forkChild(proc.runAttached(["/bin/sh", "-c", script], { ROOT: root }))
        while (!existsSync(path.join(root, "ready"))) {
          yield* Effect.sleep("10 millis")
        }
        yield* Fiber.interrupt(child)
        expect(existsSync(path.join(root, "done"))).toBe(true)
      }).pipe(Effect.timeout("5 seconds")),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 10_000)
