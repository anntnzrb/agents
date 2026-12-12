import { Effect, Option } from "effect"

import { syncEnvPaths } from "#domain/Harness"
import { joinPath } from "#domain/PathText"
import { fastForwardSsot, readSyncedCommit, recordSyncedCommit } from "#jobs/Update"
import { Host } from "#platform/Host"
import { Lock } from "#platform/Lock"
import { rerunInCurrentRuntime, runtimeRelease, shouldHandOff } from "#programs/Handoff"
import { runSyncWithDeadline } from "#programs/RunSync"
import { Output } from "#services/Output"
import { SyncEnv } from "#services/SyncEnv"

export const update = Effect.fn("Update.update")(function* () {
  const host = yield* Host
  const paths = syncEnvPaths(host.home)
  const lock = yield* Lock
  const output = yield* Output
  const outcome = yield* Effect.scoped(
    Effect.gen(function* () {
      const acquired = yield* lock.tryAcquireSyncLock(
        paths.managedStateHome,
        joinPath(paths.managedStateHome, "sync.lock"),
      )
      if (Option.isNone(acquired)) {
        return { code: 0, handOff: undefined }
      }
      const head = yield* fastForwardSsot(paths.ssotHome)
      if (head === null || head === (yield* readSyncedCommit(paths.managedStateHome))) {
        return { code: 0, handOff: undefined }
      }
      const env = yield* SyncEnv.fromHome(host.home)
      const before = yield* runtimeRelease(env)
      const code = yield* runSyncWithDeadline(env)
      if (code !== 0) {
        return { code, handOff: undefined }
      }
      const after = yield* runtimeRelease(env)
      if (after === before) {
        yield* recordSyncedCommit(paths.managedStateHome, head)
        return { code, handOff: undefined }
      }
      if (yield* shouldHandOff(env, before)) {
        return { code, handOff: env }
      }
      yield* output.warn("update: sync runtime changed; reconciling again on the next run")
      return { code, handOff: undefined }
    }),
  )
  return outcome.handOff === undefined
    ? outcome.code
    : yield* rerunInCurrentRuntime(outcome.handOff, "update")
})
