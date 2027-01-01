import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Effect, Exit, Layer, Runtime } from "effect"
import { FetchHttpClient } from "effect/http"

import { runCli } from "#cli/Cli"
import { invocationArgs } from "#cli/Parse"
import { PosixLayer as ExecLayer } from "#platform/Exec"
import { FilesPosix } from "#platform/Files"
import { PosixLayer as HostLayer } from "#platform/Host"
import { LinksPosix } from "#platform/Links"
import { LockPosix } from "#platform/Lock"
import { ProcLive } from "#platform/Proc"
import { RunningExecutablesLive } from "#platform/RunningExecutables"
import { Live as HttpLayer } from "#services/Http"
import { PosixLayer as OutputLayer } from "#services/Output"

const platform = Layer.mergeAll(
  BunServices.layer,
  ExecLayer,
  FilesPosix,
  HostLayer,
  LinksPosix,
  LockPosix,
  ProcLive,
  OutputLayer,
  HttpLayer,
  FetchHttpClient.layer,
)
const app = RunningExecutablesLive.pipe(Layer.provideMerge(platform))

// Only the CLI maps expected failures to statuses. Defects and interrupts belong to the runtime.
const teardown: Runtime.Teardown = (exit, onExit) => {
  if (Exit.isSuccess(exit) && typeof exit.value === "number") {
    onExit(exit.value)
  } else {
    Runtime.defaultTeardown(exit, onExit)
  }
}

const args = invocationArgs(process.execPath, process.argv.slice(2))
BunRuntime.runMain(runCli(args).pipe(Effect.provide(app)), { teardown })
