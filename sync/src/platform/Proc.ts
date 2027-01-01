import { execFileSync, spawn } from "node:child_process"
import type { ChildProcessByStdio } from "node:child_process"
import { accessSync, constants, existsSync, statSync } from "node:fs"
import { constants as osConstants } from "node:os"
import path from "node:path"
import type { Readable } from "node:stream"

import { Context, Effect, Layer, Option, Record as Rec, Schema, String as Str } from "effect"

import { MAX_OUTPUT_BYTES } from "#domain/Constants"
import { detailFromOutput } from "#domain/ProcessDetail"

export const ProcessResult = Schema.Struct({
  exitCode: Schema.Finite,
  stdout: Schema.String,
  stderr: Schema.String,
  timedOut: Schema.Boolean,
  outputLimited: Schema.Boolean,
})
export type ProcessResult = typeof ProcessResult.Type

export const processSucceeded = (result: ProcessResult): boolean =>
  result.exitCode === 0 && !result.timedOut && !result.outputLimited

export const CommandOutcome = Schema.Union([
  Schema.TaggedStruct("Success", {}),
  Schema.TaggedStruct("MissingCommand", {}),
  Schema.TaggedStruct("Failure", { detail: Schema.String }),
  Schema.TaggedStruct("TimedOut", {}),
  Schema.TaggedStruct("OutputLimit", { detail: Schema.String }),
])
export type CommandOutcome = typeof CommandOutcome.Type
export interface RunProcessOptions {
  readonly cwd?: string | undefined
  readonly env?: Readonly<Record<string, string | null>> | undefined
  readonly timeoutMs?: number | undefined
}
export class ProcError extends Schema.TaggedError<ProcError, { readonly brand: unique symbol }>()(
  "ProcError",
  {
    command: Schema.Array(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `run ${this.command[0] ?? "command"}: ${String(this.cause)}`
  }
}

const isWindows = process.platform === "win32"

const buildEnv = (overrides: Readonly<Record<string, string | null>> | undefined): NodeJS.ProcessEnv => {
  // Windows environment names are case-insensitive, plain JS object keys aren't.
  const env: NodeJS.ProcessEnv = isWindows ? {} : { ...process.env }
  if (isWindows) {
    for (const key of Rec.keys({ ...process.env })) {
      const value = process.env[key]
      if (value !== undefined) {
        env[Str.toUpperCase(key)] = value
      }
    }
  }
  for (const [name, value] of Rec.toEntries(overrides ?? {})) {
    const key = isWindows ? Str.toUpperCase(name) : name
    if (value === null) {
      Reflect.deleteProperty(env, key)
    } else {
      env[key] = value
    }
  }
  return env
}

const executableExists = (candidate: string, enforceExecBits: boolean): boolean => {
  try {
    const stat = statSync(candidate)
    if (stat.isDirectory() || (enforceExecBits && (stat.mode & 0o111) === 0)) {
      return false
    }
    accessSync(candidate, constants.X_OK)
    return true
  } catch {
    return false
  }
}

const resolve = (
  command: string,
  cwd: string | undefined,
  searchPath: string | undefined,
): Option.Option<string> => {
  if (isWindows) {
    return Option.fromNullishOr(Bun.which(command, { PATH: searchPath ?? "", cwd: cwd ?? process.cwd() }))
  }
  if (Str.includes("/")(command)) {
    const direct =
      cwd !== undefined && cwd !== "" && !path.isAbsolute(command) ? path.join(cwd, command) : command
    return executableExists(direct, false) ? Option.some(direct) : Option.none()
  }
  for (const directory of Str.split(searchPath ?? "", path.delimiter)) {
    if (directory === "") {
      continue
    }
    const candidate = path.join(directory, command)
    if (executableExists(candidate, true)) {
      return Option.some(candidate)
    }
  }
  return Option.none()
}

const exitStatus = (code: number | null, signal: NodeJS.Signals | null): number => {
  if (code !== null) {
    return code
  }
  if (signal === null) {
    return 1
  }
  return 128 + (osConstants.signals[signal] ?? 0)
}

type CapturedChild = ChildProcessByStdio<null, Readable, Readable>

const killPid = (child: CapturedChild): void => {
  try {
    child.kill("SIGKILL")
  } catch {
    /* Already gone. */
  }
}

interface Captured {
  readonly child: CapturedChild
  readonly done: Promise<number>
  readonly stdout: Buffer[]
  readonly stderr: Buffer[]
  outputLimited: boolean
  finished: boolean
  discard: boolean
}

const killCaptured = (captured: Captured): void => {
  try {
    if (captured.child.pid !== undefined) {
      if (isWindows) {
        // Stop descendants holding the pipes before terminating their parent.
        execFileSync("taskkill.exe", ["/pid", String(captured.child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        })
      } else {
        process.kill(-captured.child.pid, "SIGKILL")
      }
      return
    }
  } catch {
    // The process group may already have exited.
  }
  killPid(captured.child)
}

// On Windows, a detached child has no console, so the console programs it starts open visible windows.
// Elsewhere, `killCaptured` needs the child to lead its own process group.
export const capturedSpawnOptions = (windows: boolean) => ({ detached: !windows, windowsHide: true })

const start = (
  executable: string,
  args: readonly string[],
  options: RunProcessOptions,
  env: NodeJS.ProcessEnv,
): Captured => {
  const child = spawn(executable, args, {
    cwd: options.cwd,
    env,
    ...capturedSpawnOptions(isWindows),
    stdio: ["ignore", "pipe", "pipe"],
  })
  const { promise, resolve: resolveDone, reject } = Promise.withResolvers<number>()
  child.once("error", reject)
  const captured: Captured = {
    child,
    stdout: [],
    stderr: [],
    outputLimited: false,
    finished: false,
    discard: false,
    done: promise,
  }
  child.once("close", (code, signal) => {
    captured.finished = true
    resolveDone(exitStatus(code, signal))
  })
  let total = 0
  const drain =
    (chunks: Buffer[]) =>
    (data: Buffer): void => {
      if (captured.outputLimited || captured.discard) {
        return
      }
      const available = MAX_OUTPUT_BYTES - total
      if (data.length > available) {
        if (available > 0) {
          chunks.push(data.subarray(0, available))
        }
        captured.outputLimited = true
        killCaptured(captured)
      } else {
        chunks.push(data)
        total += data.length
      }
    }
  child.stdout.on("data", drain(captured.stdout))
  child.stderr.on("data", drain(captured.stderr))
  return captured
}

const emptyResult = (): ProcessResult => ({
  exitCode: 127,
  stdout: "",
  stderr: "",
  timedOut: false,
  outputLimited: false,
})

const releaseCaptured = (resource: Captured) =>
  Effect.gen(function* () {
    if (!resource.finished) {
      killCaptured(resource)
    }
    yield* Effect.promise(() => resource.done.then(() => undefined).catch(() => undefined))
  })

const resolveCommand = (command: readonly string[], cwd: string | undefined, env: NodeJS.ProcessEnv) => {
  const [first, ...args] = command
  if (first === undefined || first === "") {
    return undefined
  }
  // Run npm's JS entrypoint instead of interpolating package arguments into cmd.exe.
  const npm = isWindows && first === "npm"
  const resolved = resolve(npm ? "node" : first, cwd, env["PATH"])
  if (Option.isNone(resolved)) {
    return undefined
  }
  const executable = resolved.value
  if (npm) {
    const cli = path.join(path.dirname(executable), "node_modules", "npm", "bin", "npm-cli.js")
    if (!existsSync(cli)) {
      return undefined
    }
    args.unshift(cli)
  }
  return { executable, args }
}

const run = Effect.fn("Proc.run")(function* (command: readonly string[], options: RunProcessOptions = {}) {
  const env = buildEnv(options.env)
  const resolved = resolveCommand(command, options.cwd, env)
  if (resolved === undefined) {
    return emptyResult()
  }
  const { executable, args } = resolved
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const captured = yield* Effect.acquireRelease(
        Effect.try({
          try: () => start(executable, args, options, env),
          catch: (cause) => ProcError.make({ command, cause }),
        }),
        releaseCaptured,
      )
      const wait = Effect.tryPromise({
        try: () => captured.done,
        catch: (cause) => ProcError.make({ command, cause }),
      })
      const completed = yield* options.timeoutMs === undefined
        ? Effect.asSome(wait)
        : Effect.timeoutOption(wait, Math.max(0, options.timeoutMs))
      const timedOut = Option.isNone(completed)
      if (timedOut) {
        captured.discard = true
        killCaptured(captured)
      }
      const exitCode = Option.isNone(completed) ? yield* wait : completed.value
      return {
        exitCode,
        stdout: Buffer.concat(captured.stdout).toString("utf8"),
        stderr: Buffer.concat(captured.stderr).toString("utf8"),
        timedOut,
        outputLimited: captured.outputLimited,
      }
    }),
  )
})

// Runs a command that shares this process's stdio and process group: output
// streams live and terminal signals reach it. Returns its exit status;
// interruption kills the child.
const runAttached = (command: readonly string[], env: Readonly<Record<string, string>>) => {
  const [executable, ...args] = command
  if (executable === undefined || executable === "") {
    return Effect.succeed(127)
  }
  return Effect.callback<number, ProcError>((resume) => {
    const child = spawn(executable, args, { env: buildEnv(env), stdio: "inherit" })
    const closed = Promise.withResolvers<undefined>()
    child.once("error", (cause) => {
      resume(Effect.fail(ProcError.make({ command, cause })))
    })
    child.once("close", (code, signal) => {
      closed.resolve(undefined)
      resume(Effect.succeed(exitStatus(code, signal)))
    })
    return Effect.gen(function* () {
      child.kill("SIGTERM")
      const wait = Effect.promise(() => closed.promise)
      const finished = yield* Effect.timeoutOption(wait, "30 seconds")
      if (Option.isNone(finished)) {
        child.kill("SIGKILL")
        yield* wait
      }
    })
  })
}
export class Proc extends Context.Service<
  Proc,
  {
    readonly run: (
      command: readonly string[],
      options?: RunProcessOptions,
    ) => Effect.Effect<ProcessResult, ProcError>
    readonly runAttached: (
      command: readonly string[],
      env: Readonly<Record<string, string>>,
    ) => Effect.Effect<number, ProcError>
    readonly resolveExecutable: (
      command: string,
      cwd?: string,
      env?: Readonly<Record<string, string | null>>,
    ) => Effect.Effect<Option.Option<string>>
    readonly commandExists: (command: string, cwd?: string) => Effect.Effect<boolean>
    readonly outcome: (
      command: readonly string[],
      cwd?: string,
      timeoutMs?: number,
    ) => Effect.Effect<CommandOutcome, ProcError>
  }
>()("agents-sync/platform/Proc") {}

export const ProcLive = Layer.sync(Proc, () => {
  const resolveExecutable = Effect.fn("Proc.resolveExecutable")(function* (
    command: string,
    cwd?: string,
    env?: Readonly<Record<string, string | null>>,
  ) {
    return yield* Effect.sync(() => resolve(command, cwd, buildEnv(env)["PATH"]))
  })
  const commandExists = Effect.fn("Proc.commandExists")(function* (command: string, cwd?: string) {
    const executable = yield* resolveExecutable(command, cwd)
    return Option.isSome(executable)
  })
  const outcome = Effect.fn("Proc.outcome")(function* (
    command: readonly string[],
    cwd?: string,
    timeoutMs?: number,
  ): Effect.fn.Return<CommandOutcome, ProcError> {
    const result = yield* run(command, {
      cwd,
      timeoutMs: timeoutMs !== undefined && timeoutMs > 0 ? timeoutMs : undefined,
    })
    if (result.outputLimited) {
      return { _tag: "OutputLimit", detail: `output limit exceeded (${MAX_OUTPUT_BYTES} bytes retained)` }
    }
    if (result.timedOut) {
      return { _tag: "TimedOut" }
    }
    if (result.exitCode === 127 && result.stdout === "" && result.stderr === "") {
      return { _tag: "MissingCommand" }
    }
    if (result.exitCode === 0) {
      return { _tag: "Success" }
    }
    return { _tag: "Failure", detail: detailFromOutput(result.stdout, result.stderr) }
  })
  return Proc.of({ run, runAttached, resolveExecutable, commandExists, outcome })
})
