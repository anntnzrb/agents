// Pi backend: `pi --mode rpc`, model- and provider-agnostic through Pi's own model selection.
import { Effect, FileSystem } from "effect"

import { MODEL_PATTERN } from "../../domain/constants.ts"
import { capture } from "../../host.ts"
import { fail } from "../../output.ts"
import { shellSplit } from "../../shell.ts"
import {
  type BackendModule,
  type Classified,
  type DoctorReport,
  resolveCommand,
  TRANSIENT_PATTERN,
} from "../types.ts"
import { inspectActiveTurn, projection, toolEvents, unfinishedPrompts } from "./protocol.ts"
import { openPi } from "./session.ts"

const RATE_LIMIT_PATTERN = /rate.?limit|usage.?limit|quota|\b429\b|cooling down/i
const RESET_SECONDS_PATTERN = /reset_seconds"?\s*[:=]\s*(\d+)/i
const DEFAULT_RATE_RESET_SECONDS = 180

const classify = (error: string): Classified | undefined => {
  if (RATE_LIMIT_PATTERN.test(error))
    return {
      _tag: "rate",
      resetSeconds: Number(RESET_SECONDS_PATTERN.exec(error)?.[1] ?? DEFAULT_RATE_RESET_SECONDS),
    }
  return TRANSIENT_PATTERN.test(error) ? { _tag: "transient" } : undefined
}

/** Probe Pi: version, then one RPC session with the default model and no tools or prompt. */
const doctor = Effect.fn("pi.doctor")(function* (command: ReadonlyArray<string>, _full: boolean) {
  const [executable = "pi", ...prefix] = command
  const version = yield* capture(executable, [...prefix, "--version"], { timeoutMs: 10000 })
  const fs = yield* FileSystem.FileSystem
  const state = yield* Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "clankctl-doctor-" })
      const child = Bun.spawn([executable, ...prefix, "--mode", "rpc", "--no-session", "--no-tools"], {
        cwd,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => child.kill()))
      child.stdin.write(`${JSON.stringify({ id: "s", type: "get_state" })}\n`)
      child.stdin.end()
      const text = yield* Effect.tryPromise(() => new Response(child.stdout).text())
      const line = text.split("\n").find((row) => row.includes('"command":"get_state"'))
      return line === undefined
        ? undefined
        : (JSON.parse(line) as {
            data?: { model?: { provider?: string; id?: string }; thinkingLevel?: string }
          })
    }),
  ).pipe(
    Effect.timeoutOption(30000),
    Effect.map((option) => (option._tag === "Some" ? option.value : undefined)),
    Effect.orElseSucceed(() => undefined),
  )
  if (version === undefined) return yield* fail("runtime", "pi --version failed", 1)
  const model = state?.data?.model
  const current = model?.id ? `${model.provider ?? "?"}/${model.id}` : null
  return {
    version: (version.stdout || version.stderr).trim().split(/\r?\n/)[0] ?? "",
    path: Bun.which(executable),
    auth_ok: current !== null,
    config_options: {
      model: { current, values: [] },
      thought_level: { current: state?.data?.thinkingLevel ?? null, values: [] },
    },
    gate:
      current === null ? { ok: false, error: "pi has no usable default model" } : { ok: true, error: null },
  } satisfies DoctorReport
})

export const pi: BackendModule = {
  name: "pi",
  label: "Pi",
  command: () => resolveCommand(process.env["CLANKCTL_PI"], "pi", shellSplit),
  resolveModel: (requested) => {
    if (requested === undefined) return null
    return MODEL_PATTERN.test(requested) ? requested : { error: `invalid model: ${requested}` }
  },
  open: openPi,
  classify,
  doctor,
  projection,
  inspectActiveTurn,
  toolEvents,
  unfinishedPrompts,
}
