import { Effect } from "effect"

import { Host } from "#platform/Host"
import { job } from "#programs/Jobs"
import { launch } from "#programs/Launch"
import { syncMain } from "#programs/RunSync"
import { update } from "#programs/Update"
import { Output } from "#services/Output"
import { loadEnvironment, withSyncEnv } from "#services/SyncEnv"

import { agentBriefing } from "./Agent"
import { parseCli } from "./Parse"
import type { CliCommand } from "./Parse"

const dispatch = Effect.fn("Cli.dispatch")(function* (
  command: Exclude<CliCommand, { readonly _tag: "Help" | "Usage" | "Agent" }>,
) {
  switch (command._tag) {
    case "Sync": {
      return yield* syncMain().pipe(withSyncEnv)
    }
    case "Update": {
      return yield* update()
    }
    case "Launch": {
      const host = yield* Host
      const env = yield* loadEnvironment(host.home)
      return yield* launch(env, command.name, command.args)
    }
    case "Job": {
      return yield* job(command.name)
    }
  }
})

export const runCli = Effect.fn("Cli.runCli")(function* (args: readonly string[]) {
  const command = parseCli(args)
  const output = yield* Output
  if (command._tag === "Help") {
    yield* output.write(command.text)
    return 0
  }
  if (command._tag === "Usage") {
    yield* output.writeError(command.text)
    return 2
  }
  if (command._tag === "Agent") {
    const host = yield* Host
    const platform = host.platform
    if (platform !== "darwin" && platform !== "linux" && platform !== "win32") {
      yield* output.err(`unsupported platform: ${platform}`)
      return 1
    }
    yield* output.write(agentBriefing(host.home, platform))
    return 0
  }
  return yield* dispatch(command).pipe(
    Effect.catchTag("DeadlineCleanupOverrun", () => Effect.succeed(124)),
    Effect.catch((error) => output.err(error.message).pipe(Effect.as(1))),
  )
})
