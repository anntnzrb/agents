import { Effect, FileSystem, Schedule } from "effect"

import { Host } from "#platform/Host"

/**
 * Rename a completed staging directory into place.
 *
 * Windows denies renaming a directory while any file inside it is open. The kernel and virus scanners can
 * hold a new executable briefly after it runs, so retry denied renames there for about six seconds.
 */
export const publishDirectory = Effect.fn("PublishDirectory.publishDirectory")(function* (
  stage: string,
  destination: string,
) {
  const fs = yield* FileSystem.FileSystem
  const host = yield* Host
  yield* fs.rename(stage, destination).pipe(
    Effect.retry({
      while: ({ reason }) =>
        host.platform === "win32" && (reason._tag === "PermissionDenied" || reason._tag === "Busy"),
      schedule: Schedule.exponential("50 millis"),
      times: 7,
    }),
  )
})
