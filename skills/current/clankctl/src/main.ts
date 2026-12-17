import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Cause, Effect, Exit, Schema } from "effect"

import type { Args } from "./args.ts"
import { backendFor } from "./backends/index.ts"
import { parse } from "./cli.ts"
import * as control from "./control.ts"
import { EFFORTS, SCHEMA_VERSION } from "./domain/constants.ts"
import { DoctorRecord, OUTPUT_RECORDS, SchemaRecord } from "./domain/records.ts"
import * as observe from "./observe.ts"
import { CommandFailure, emit, emitError, fail } from "./output.ts"
import { callerWorkerId, reapWorkers } from "./procs.ts"
import { runRunner } from "./runner.ts"
import { home, maxActive, validWorkerId } from "./store.ts"

const schema = () => {
  const records = Object.fromEntries(
    Object.entries(OUTPUT_RECORDS).map(([name, record]) => {
      const doc = Schema.toJsonSchemaDocument(record)
      return [name, { ...doc.schema, $defs: doc.definitions }]
    }),
  )
  return emit(SchemaRecord, { type: "schema", version: SCHEMA_VERSION, records }).pipe(Effect.as(0))
}

const doctor = Effect.fnUntraced(function* (args: Args) {
  const backend = backendFor(args.backend)
  const command = backend.command()
  if (command === undefined) return yield* fail("agent_missing", `${backend.label} executable not found`, 127)
  const report = yield* backend.doctor(command, args.full)
  yield* emit(DoctorRecord, {
    type: "doctor",
    backend: backend.name,
    ...report,
    efforts: EFFORTS,
    home: home(),
    max_active: maxActive(),
  })
  if (!report.gate.ok) return yield* fail("gate", report.gate.error || "backend gate failed", 1)
  return 0
})

export const commands = {
  run: control.commandRun,
  send: control.commandSend,
  cancel: control.commandCancel,
  close: control.commandClose,
  resume: control.commandResume,
  adopt: control.commandAdopt,
  set: control.commandSet,
  retry: control.commandRetry,
  rm: control.commandRm,
  messages: control.commandMessages,
  status: observe.commandStatus,
  inspect: observe.commandInspect,
  watch: observe.commandWatch,
  wait: observe.commandWait,
  stats: observe.commandStats,
  result: observe.commandResult,
  tail: observe.commandTail,
  logs: observe.commandLogs,
  doctor,
  schema,
}
const workerCommands = new Set(["run", "send", "messages", "status", "inspect", "tail", "result", "schema"])
const dispatch = Effect.fnUntraced(function* (args: Args) {
  const caller = callerWorkerId()
  if (caller && !workerCommands.has(args.command))
    return yield* fail("forbidden", `command ${args.command} is forbidden inside a worker`, 2, caller)
  yield* reapWorkers
  process.exitCode = yield* commands[args.command](args)
})

const main = (argv: string[]) => {
  if (argv[0] === "_runner") {
    const id = argv[1]
    if (argv.length !== 2 || !id || !validWorkerId(id))
      return Effect.fail(fail("usage", "expected a worker id", 2))
    if (callerWorkerId()) return Effect.fail(fail("forbidden", "runner may not be called inside a worker", 2))
    return runRunner(id).pipe(
      Effect.map((code) => {
        process.exitCode = code
      }),
    )
  }
  return parse(argv, dispatch).pipe(
    Effect.mapError((error) => {
      if (error instanceof CommandFailure) return error
      const message =
        error._tag === "ShowHelp" ? error.errors.map((item) => item.message).join("; ") : error.message
      return fail("usage", message || "invalid arguments", 2)
    }),
  )
}

BunRuntime.runMain(
  main(process.argv.slice(2)).pipe(
    Effect.catch((error) => {
      process.exitCode = error.exitCode
      return emitError(error.code, error.message, error.id)
    }),
    Effect.provide(BunServices.layer),
  ),
  {
    disableErrorReporting: true,
    teardown(exit, done) {
      if (Exit.isSuccess(exit)) return done(0)
      const interrupted = Cause.hasInterrupts(exit.cause)
      const message = interrupted ? "interrupted" : Cause.pretty(exit.cause)
      console.error(`clankctl: ${message}`)
      console.log(JSON.stringify({ type: "error", code: interrupted ? "interrupted" : "runtime", message }))
      done(interrupted ? 130 : 1)
    },
  },
)
