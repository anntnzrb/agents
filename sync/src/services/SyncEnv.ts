import { Array as Arr, Context, Effect, FileSystem, Option, Schema } from "effect"

import { decodeRootEnv } from "#domain/Dotenv"
import {
  discoverHarnesses as resolveHarnesses,
  INSTALL_TIMEOUT_MS,
  supportedHarness,
  syncEnvPaths,
} from "#domain/Harness"
import type { Harness, SyncEnvPaths } from "#domain/Harness"
import type { HostPlatform } from "#domain/HarnessAdapters"
import { HARNESS_ADAPTERS } from "#domain/HarnessAdapters"
import { joinPath } from "#domain/PathText"
import { Host } from "#platform/Host"

export class RootEnvReadError extends Schema.TaggedError<
  RootEnvReadError,
  { readonly brand: unique symbol }
>()("RootEnvReadError", { path: Schema.String, message: Schema.String, cause: Schema.Defect() }) {}

export class UnsupportedPlatformError extends Schema.TaggedError<
  UnsupportedPlatformError,
  { readonly brand: unique symbol }
>()("UnsupportedPlatformError", { message: Schema.String }) {}

export interface SyncEnvValue {
  readonly paths: SyncEnvPaths
  readonly harnesses: readonly Harness[]
  readonly platform: HostPlatform
  readonly rootEnv: Readonly<Record<string, string>>
  readonly installTimeoutMs: number
  readonly harness: (id: string) => Harness | undefined
}

export const loadRootEnv = Effect.fn("SyncEnv.loadRootEnv")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  const content = yield* fs.readFileString(path).pipe(
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed(null)
        : Effect.fail(
            RootEnvReadError.make({
              path,
              message: `failed to read root environment file ${path}`,
              cause: error,
            }),
          ),
    ),
  )
  return decodeRootEnv(content)
})

// Only an absent source can safely plan removal of previously managed entries.
export const statSource = Effect.fn("SyncEnv.statSource")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  const info = yield* fs
    .lstat(path)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)))
  return info?.type === "SymbolicLink" ? yield* fs.stat(path) : info
})

export const discoverHarnesses = Effect.fn("SyncEnv.discoverHarnesses")(function* (
  home: string,
  harnessesHome: string,
  platform: HostPlatform,
) {
  if ((yield* statSource(harnessesHome)) === null) {
    return []
  }
  const directories: string[] = []
  for (const adapter of HARNESS_ADAPTERS) {
    if (!adapter.platforms.includes(platform)) {
      continue
    }
    const info = yield* statSource(joinPath(harnessesHome, adapter.id))
    if (info?.type === "Directory") {
      directories.push(adapter.id)
    }
  }
  return resolveHarnesses(home, directories, platform)
})

export const loadEnvironment = Effect.fn("SyncEnv.loadEnvironment")(function* (
  home: string,
  platform?: HostPlatform,
) {
  const host = yield* Host
  if (platform === undefined && host.platform !== "darwin" && host.platform !== "linux") {
    return yield* UnsupportedPlatformError.make({ message: `unsupported platform: ${host.platform}` })
  }
  const paths = syncEnvPaths(home)
  const resolvedPlatform = platform ?? (host.platform === "darwin" ? "darwin" : "linux")
  const rootEnv = yield* loadRootEnv(joinPath(paths.ssotHome, ".env"))
  return {
    paths,
    platform: resolvedPlatform,
    rootEnv,
    installTimeoutMs: INSTALL_TIMEOUT_MS,
    harness: (name: string) => supportedHarness(home, name, resolvedPlatform),
  } satisfies Environment
})

// Launch can look up an installed adapter even when the checkout is unavailable.
export type Environment = Omit<SyncEnvValue, "harnesses">

export const discoverEnvironment = Effect.fn("SyncEnv.discoverEnvironment")(function* (env: Environment) {
  const harnesses = yield* discoverHarnesses(env.paths.home, env.paths.harnessesHome, env.platform)
  return {
    ...env,
    harnesses,
    harness: (id: string) => Option.getOrUndefined(Arr.findFirst(harnesses, (item) => item.id === id)),
  } satisfies SyncEnvValue
})

export const fromHome = Effect.fn("SyncEnv.fromHome")(function* (home: string, platform?: HostPlatform) {
  const env = yield* loadEnvironment(home, platform)
  return yield* discoverEnvironment(env)
})

export class SyncEnv extends Context.Service<SyncEnv, SyncEnvValue>()("agents-sync/services/SyncEnv") {
  static readonly fromHome = fromHome
}

export const withSyncEnv = Effect.provideServiceEffect(
  SyncEnv,
  Host.use((host) => fromHome(host.home)),
)
