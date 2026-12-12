import { Effect } from "effect"

import { cleanNpmCache } from "#packages/NpmCacheClean"
import { refreshPackages } from "#packages/RefreshPackages"
import { withSyncEnv } from "#services/SyncEnv"

export const job = Effect.fn("Jobs.job")(function* (name: "refresh-packages" | "npm-cache-clean") {
  return yield* name === "refresh-packages" ? refreshPackages().pipe(withSyncEnv) : cleanNpmCache()
})
