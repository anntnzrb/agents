import { constants } from "node:os"

import { type Cause, Console, Effect, Fiber, Option, Queue, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

import { CLOSE_TIMEOUT } from "../../domain/constants.ts"
import { type AcpMessage, decodeAcpMessage, encodeAcpMessage } from "./acp.ts"

export type Inbound = { readonly _tag: "message"; readonly message: AcpMessage } | { readonly _tag: "eof" }

export interface AcpConnection {
  readonly pid: number
  /** Inbound ACP messages in arrival order, followed by one `eof` when stdout closes. */
  readonly inbound: Queue.Dequeue<Inbound>
  /** Queue one outbound message; returns false once stdin is closed or broken. */
  readonly send: (message: AcpMessage) => Effect.Effect<boolean>
  readonly closeStdin: Effect.Effect<void>
  /** The exit code once the child exited (negative signal number when signaled). */
  readonly exitCode: () => number | undefined
  readonly awaitExit: Effect.Effect<void>
  readonly kill: Effect.Effect<void>
}

export interface AcpLaunch {
  readonly command: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Record<string, string>
  /** File descriptor that receives the child's stderr, or "ignore". */
  readonly stderr: number | "ignore"
  /** Log undecodable stdout lines to our stderr. */
  readonly logSkipped: boolean
}

const signalCode = (signal: string): number => -(Reflect.get(constants.signals, signal) ?? 1)

/** Start `devin acp`, with a reader fiber feeding `inbound` and a writer fiber draining outbound lines. */
export const openAcp = Effect.fnUntraced(function* (launch: AcpLaunch) {
  const [executable = "devin", ...args] = launch.command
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
  const inbound = yield* Queue.unbounded<Inbound>()
  const outbound = yield* Queue.unbounded<string, Cause.Done>()
  let writable = true
  let exitCode: number | undefined

  yield* handle.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) => {
      const message = decodeAcpMessage(line)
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

  const connection: AcpConnection = {
    pid: Number(handle.pid),
    inbound,
    send: (message) =>
      Effect.suspend(() =>
        writable && exitCode === undefined
          ? Queue.offer(outbound, encodeAcpMessage(message))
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

const shutdown = Effect.fnUntraced(function* (connection: AcpConnection) {
  yield* connection.closeStdin
  const result = yield* Effect.timeoutOption(connection.awaitExit, CLOSE_TIMEOUT * 1000)
  if (Option.isNone(result)) yield* connection.kill
})
