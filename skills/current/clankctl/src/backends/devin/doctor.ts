import { Effect, FileSystem, Option, Queue } from "effect"

import { DEFAULT_EFFORT, EFFORT_MODELS, EFFORTS, HANDSHAKE_TIMEOUT } from "../../domain/constants.ts"
import { DoctorRecord, type ConfigOptionInfo } from "../../domain/records.ts"
import { capture } from "../../host.ts"
import { emit, fail } from "../../output.ts"
import { home, maxActive } from "../../store.ts"
import { configOptions, hasError, initializeParams, sessionResult, type SessionConfigOption } from "./acp.ts"
import { openAcp } from "./connection.ts"
import {
  acpArguments,
  ALLOWED_MODEL_PATTERN,
  devinCommand,
  devinExecutablePath,
  gateSettings,
  sanitizedEnvironment,
  validateConfigOptions,
} from "./gate.ts"

const summary = (options: ReadonlyArray<SessionConfigOption>, full: boolean) => {
  const output: Record<string, ConfigOptionInfo> = {}
  for (const option of options) {
    if (option.id == null) continue
    const values = (option.options ?? []).flatMap(({ value }) =>
      value == null || (!full && option.id === "model" && !ALLOWED_MODEL_PATTERN.test(value)) ? [] : [value],
    )
    output[option.id] = { current: option.currentValue ?? null, values }
  }
  return output
}

const outcome = (error: string | undefined, options: ReadonlyArray<SessionConfigOption> = []) => ({
  options,
  gate: { ok: error === undefined, error: error ?? null },
})

const probe = Effect.fn("devin.probe")(
  function* (command: ReadonlyArray<string>) {
    const fs = yield* FileSystem.FileSystem
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "clankctl-doctor-" })
    const connection = yield* openAcp({
      command: [...command, ...acpArguments(EFFORT_MODELS[DEFAULT_EFFORT])],
      cwd,
      env: sanitizedEnvironment(),
      stderr: "ignore",
      logSkipped: false,
    })
    let nextId = 1
    const call = Effect.fnUntraced(
      function* (method: string, params: object) {
        const id = nextId++
        if (!(yield* connection.send({ jsonrpc: "2.0", id, method, params }))) return undefined
        while (true) {
          const item = yield* Queue.take(connection.inbound)
          if (item._tag === "eof") return undefined
          if (item.message.id === id) return item.message
        }
      },
      Effect.timeoutOption(HANDSHAKE_TIMEOUT * 1000),
      Effect.map(Option.getOrUndefined),
    )
    const init = yield* call("initialize", initializeParams)
    if (!init || hasError(init)) return outcome("initialize failed")
    const session = sessionResult((yield* call("session/new", { cwd, mcpServers: [] }))?.result)
    if (session?.sessionId == null) return outcome("session handshake missing sessionId")
    let last: unknown
    for (const [configId, value] of gateSettings(DEFAULT_EFFORT)) {
      const response = yield* call("session/set_config_option", {
        sessionId: session.sessionId,
        configId,
        value,
      })
      if (!response || hasError(response))
        return outcome(`model gate: ${configId}=error`, configOptions(last) ?? session.configOptions ?? [])
      last = response.result
    }
    const options = configOptions(last) ?? session.configOptions ?? []
    return outcome(validateConfigOptions(options, DEFAULT_EFFORT)[1], options)
  },
  Effect.scoped,
  Effect.catch((error) => Effect.succeed(outcome(`cannot start devin: ${error.message}`))),
)

export const doctor = Effect.fn("devin.doctor")(function* (full: boolean) {
  const command = devinCommand()
  if (command === undefined || command[0] === undefined)
    return yield* fail("devin_missing", "Devin executable not found", 127)
  const options = { timeoutMs: 10000, env: sanitizedEnvironment() }
  const version = yield* capture(command[0], [...command.slice(1), "--version"], options)
  const auth = yield* capture(command[0], [...command.slice(1), "auth", "status"], options)
  const result = yield* probe(command)
  yield* emit(DoctorRecord, {
    type: "doctor",
    devin_version: (version?.stdout || version?.stderr || "").trim().split(/\r?\n/)[0] ?? "",
    devin_path: devinExecutablePath(command),
    auth_ok: auth?.exitCode === 0,
    config_options: summary(result.options, full),
    gate: result.gate,
    efforts: EFFORTS,
    home: home(),
    max_active: maxActive(),
  })
  if (!result.gate.ok) return yield* fail("gate", result.gate.error || "model gate failed", 1)
  return 0
})
