import { Effect, FileSystem, Option } from "effect"

import { joinPath } from "#domain/PathText"
import { toolLauncher, toolLauncherDefaultArgs } from "#domain/ToolLaunchers"
import { harnessHasCache, launchHarness, launchNpmPackage } from "#packages/Launch"
import { currentCachedPackage } from "#packages/NpmCache"
import { Exec } from "#platform/Exec"
import { Lock } from "#platform/Lock"
import { rerunInCurrentRuntime, runtimeRelease, shouldHandOff } from "#programs/Handoff"
import { runSyncWithDeadline } from "#programs/RunSync"
import { Output } from "#services/Output"
import { discoverEnvironment, statSource } from "#services/SyncEnv"
import type { Environment } from "#services/SyncEnv"

const detail = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const syncBeforeLaunch = Effect.fn("Launch.syncBeforeLaunch")(function* (base: Environment) {
  const lock = yield* Lock
  const output = yield* Output
  const handOff = yield* Effect.scoped(
    Effect.gen(function* () {
      const acquired = yield* lock.tryAcquireSyncLock(
        base.paths.managedStateHome,
        joinPath(base.paths.managedStateHome, "sync.lock"),
      )
      if (Option.isNone(acquired)) {
        yield* output.warn("another sync is already running; continuing launch")
        return undefined
      }
      const env = yield* discoverEnvironment(base)
      const before = yield* runtimeRelease(env)
      const code = yield* runSyncWithDeadline(env)
      if (code === 124) {
        yield* output.warn("sync before launch timed out; continuing launch")
      } else if (code !== 0) {
        yield* output.warn("continuing launch without completed sync")
      }
      return code === 0 && (yield* shouldHandOff(env, before)) ? env : undefined
    }),
  ).pipe(
    Effect.catchIf(
      (error) => error._tag !== "DeadlineCleanupOverrun" && error._tag !== "OutputError",
      (error) => output.warn(`sync before launch unavailable: ${detail(error)}`).pipe(Effect.as(undefined)),
    ),
  )
  if (handOff !== undefined && (yield* rerunInCurrentRuntime(handOff, "launch")) !== 0) {
    yield* output.warn("continuing launch without completed sync")
  }
})

// Cached launches need host defaults, not discovery of the entire checkout.
const resolveTarget = Effect.fn("Launch.resolveTarget")(function* (env: Environment, name: string) {
  const fs = yield* FileSystem.FileSystem
  const harness = env.harness(name)
  if (harness !== undefined) {
    if (yield* harnessHasCache(env.paths.home, harness)) {
      return { harness, cached: true }
    }
    if (
      !(yield* fs.exists(env.paths.ssotHome)) ||
      (yield* statSource(joinPath(env.paths.harnessesHome, name)))?.type === "Directory"
    ) {
      return { harness, cached: false }
    }
  }
  const tool = toolLauncher(name)
  if (tool === undefined) {
    return undefined
  }
  const spec = { tool: tool.id, package: tool.package, bin: tool.bin }
  const cached = yield* currentCachedPackage(spec, { home: env.paths.home })
  return { tool, spec, cached: Option.isSome(cached) }
})

export const launch = Effect.fn("Launch.launch")(function* (
  env: Environment,
  name: string,
  args: readonly string[],
) {
  const fs = yield* FileSystem.FileSystem
  const output = yield* Output
  const exec = yield* Exec
  const target = yield* resolveTarget(env, name)
  if (target === undefined) {
    yield* output.err(`unsupported launch target: ${name}`)
    return 2
  }
  const launchEnv = { home: env.paths.home, rootEnv: env.rootEnv, installTimeoutMs: env.installTimeoutMs }
  const result = yield* Effect.gen(function* () {
    if (!target.cached) {
      const available = yield* fs.exists(env.paths.ssotHome)
      yield* available
        ? syncBeforeLaunch(env)
        : output.warn("agent configuration source is unavailable; continuing with installed runtime")
    }
    if (target.tool !== undefined) {
      const plan = yield* launchNpmPackage(launchEnv, target.spec, [
        ...toolLauncherDefaultArgs(launchEnv, target.tool),
        ...args,
      ])
      return yield* exec.exec(plan)
    }
    const { harness } = target
    const plan = yield* launchHarness(launchEnv, harness, [...harness.launcher.defaultArgs, ...args])
    return yield* exec.exec(plan)
  }).pipe(Effect.result)
  if (result._tag === "Failure") {
    if (result.failure._tag === "DeadlineCleanupOverrun") {
      return yield* result.failure
    }
    yield* output.err(`launch failed: ${detail(result.failure)}`)
    return 1
  }
  return result.success
})
