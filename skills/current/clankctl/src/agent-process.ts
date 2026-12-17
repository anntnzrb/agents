import { constants } from "node:os"

import { type Cause, Console, Effect, Fiber, Option, Queue, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

import { CLOSE_TIMEOUT } from "./domain/constants.ts"

export type Inbound<M> = { readonly _tag: "message"; readonly message: M } | { readonly _tag: "eof" }

/** A backend agent child speaking newline-delimited JSON on stdin and stdout. */
export interface AgentConnection<M> {
  readonly pid: number
  /** Inbound messages in arrival order, followed by one `eof` when stdout closes. */
  readonly inbound: Queue.Dequeue<Inbound<M>>
  /** Queue one outbound message; returns false once stdin is closed or broken. */
  readonly send: (message: M) => Effect.Effect<boolean>
  readonly closeStdin: Effect.Effect<void>
  /** The exit code once the child exited (negative signal number when signaled). */
  readonly exitCode: () => number | undefined
  readonly awaitExit: Effect.Effect<void>
  readonly kill: Effect.Effect<void>
}

export interface AgentLaunch<M> {
  readonly command: ReadonlyArray<string>
  readonly decode: (line: string) => M | undefined
  readonly encode: (message: M) => string
  readonly cwd: string
  readonly env: Record<string, string>
  /** File descriptor that receives the child's stderr, or "ignore". */
  readonly stderr: number | "ignore"
  /** Log undecodable stdout lines to our stderr. */
  readonly logSkipped: boolean
}

const signalCode = (signal: string): number => -(Reflect.get(constants.signals, signal) ?? 1)

/** Start the agent, with a reader fiber feeding `inbound` and a writer fiber draining outbound lines. */
export const openAgent = Effect.fnUntraced(function* <M>(launch: AgentLaunch<M>) {
  const [executable = "", ...args] = launch.command
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const handle = yield* spawner.spawn(
    ChildProcess.make(executable, args, {
      cwd: launch.cwd,
      env: launch.env,
      extendEnv: false,
      detached: false,
      stdin: "pipe",
      stdout: "pipe",
      stderr: launch.stderr,
      forceKillAfter: "3 seconds",
    }),
  )
  const inbound = yield* Queue.unbounded<Inbound<M>>()
  const outbound = yield* Queue.unbounded<string, Cause.Done>()
  let writable = true
  let exitCode: number | undefined

  yield* handle.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) => {
      const message = launch.decode(line)
      if (message !== undefined) return Queue.offer(inbound, { _tag: "message", message })
      return launch.logSkipped
        ? Console.error(`clankctl runner: skipped non-JSON line: ${line.trimEnd()}`)
        : Effect.void
    }),
    Effect.ignore,
    Effect.andThen(Queue.offer(inbound, { _tag: "eof" })),
    Effect.forkScoped,
  )
  yield* Stream.fromQueue(outbound).pipe(
    Stream.map((line) => `${line}\n`),
    Stream.encodeText,
    Stream.run(handle.stdin),
    Effect.ignore,
    Effect.ensuring(
      Effect.sync(() => {
        writable = false
      }),
    ),
    Effect.forkScoped,
  )
  const exited = yield* handle.exitStatus.pipe(
    Effect.map((status) => (status._tag === "Exited" ? Number(status.code) : signalCode(status.signal))),
    Effect.orElseSucceed(() => -1),
    Effect.tap((code) =>
      Effect.sync(() => {
        exitCode = code
      }),
    ),
    Effect.forkScoped,
  )

  const connection: AgentConnection<M> = {
    pid: Number(handle.pid),
    inbound,
    send: (message) =>
      Effect.suspend(() =>
        writable && exitCode === undefined
          ? Queue.offer(outbound, launch.encode(message))
          : Effect.succeed(false),
      ),
    closeStdin: Effect.asVoid(Queue.end(outbound)),
    exitCode: () => exitCode,
    awaitExit: Effect.asVoid(Fiber.join(exited)),
    kill: Effect.ignore(handle.kill({ killSignal: "SIGKILL" })),
  }
  yield* Effect.addFinalizer(() => shutdown(connection))
  return connection
})

const shutdown = Effect.fnUntraced(function* <M>(connection: AgentConnection<M>) {
  yield* connection.closeStdin
  const result = yield* Effect.timeoutOption(connection.awaitExit, CLOSE_TIMEOUT * 1000)
  if (Option.isNone(result)) yield* connection.kill
})
