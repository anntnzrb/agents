import { closeSync, openSync } from "node:fs"

import { Effect, Option, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

export type Spawner = ChildProcessSpawner.ChildProcessSpawner

export interface Captured {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export interface CaptureOptions {
  readonly timeoutMs: number
  readonly env?: Record<string, string> | undefined
}

/** Run a short command, collecting stdout and stderr; undefined when it cannot start or times out. */
export const capture = (
  command: string,
  args: ReadonlyArray<string>,
  options: CaptureOptions,
): Effect.Effect<Captured | undefined, never, Spawner> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(
      ChildProcess.make(command, args, {
        stdin: "ignore",
        detached: false,
        forceKillAfter: "1 second",
        ...(options.env === undefined ? {} : { env: options.env, extendEnv: false }),
      }),
    )
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        Stream.mkString(Stream.decodeText(handle.stdout)),
        Stream.mkString(Stream.decodeText(handle.stderr)),
        handle.exitCode,
      ],
      { concurrency: "unbounded" },
    )
    return { exitCode: Number(exitCode), stdout, stderr }
  }).pipe(
    Effect.scoped,
    Effect.timeoutOption(options.timeoutMs),
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined),
  )

/**
 * Start a detached process (its own session on POSIX) with stdin ignored and stdout+stderr appended
 * to `logPath`, then unref it so this process may exit while it keeps running.
 */
export const spawnDetached = (
  command: string,
  args: ReadonlyArray<string>,
  logPath: string,
): Effect.Effect<void, unknown, Spawner> =>
  Effect.acquireUseRelease(
    Effect.try(() => openSync(logPath, "a")),
    (fd) =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const handle = yield* spawner.spawn(
          ChildProcess.make(command, args, {
            stdin: "ignore",
            stdout: fd,
            stderr: fd,
            detached: true,
            extendEnv: true,
            env: { CLANKCTL_WORKER_ID: undefined },
          }),
        )
        yield* Effect.asVoid(handle.unref)
      }).pipe(Effect.scoped),
    (fd) => Effect.sync(() => closeSync(fd)),
  )
