// Adaptive worker concurrency state and AIMD throttle operations.
import { closeSync, openSync, statSync, writeSync } from "node:fs"
import { join } from "node:path"

import { Clock, Effect } from "effect"

import { THROTTLE_LOCK_STALE } from "./domain/constants.ts"
import {
  decodeThrottleState,
  encodeThrottleState,
  type ThrottleInfo,
  type ThrottleState,
} from "./domain/records.ts"
import { activeSlotCount } from "./procs.ts"
import {
  atomicWriteText,
  ensureDirectory,
  home,
  maxActive,
  nowSeconds,
  readText,
  removeFile,
  throttleWindows,
} from "./store.ts"

const defaultThrottle = (): ThrottleState => {
  const ceiling = maxActive()
  return { limit: ceiling, ceiling, last_decrease_at: 0, last_increase_at: 0 }
}

const normalizeThrottle = (state: ThrottleState): ThrottleState => {
  const ceiling = maxActive()
  const limit = state.limit > 0 ? state.limit : ceiling
  return {
    limit: Math.min(limit, ceiling),
    ceiling,
    last_decrease_at: state.last_decrease_at,
    last_increase_at: state.last_increase_at,
  }
}

export const readThrottle = (): ThrottleState => {
  const text = readText(join(home(), "throttle.json"))
  const decoded = text === undefined ? undefined : decodeThrottleState(text)
  return decoded === undefined ? defaultThrottle() : normalizeThrottle(decoded)
}

const writeThrottle = (state: ThrottleState): void => {
  atomicWriteText(join(home(), "throttle.json"), encodeThrottleState(state))
}

type LockAttempt = "acquired" | "busy" | "failed"

const tryCreateLock = (path: string): LockAttempt => {
  try {
    const fd = openSync(path, "wx")
    try {
      writeSync(fd, String(process.pid))
    } finally {
      closeSync(fd)
    }
    return "acquired"
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EEXIST" ? "busy" : "failed"
  }
}

const lockAge = (path: string): number => {
  try {
    return nowSeconds() - statSync(path).mtimeMs / 1000
  } catch {
    return 0
  }
}

/** Acquire the cross-process throttle lock, polling for up to two seconds. */
export const acquireThrottleLock: Effect.Effect<string | undefined> = Effect.gen(function* () {
  const path = join(home(), "throttle.lock")
  ensureDirectory(home())
  const deadline = (yield* Clock.currentTimeMillis) + 2000
  while ((yield* Clock.currentTimeMillis) < deadline) {
    const attempt = tryCreateLock(path)
    if (attempt === "acquired") return path
    if (attempt === "failed") return undefined
    if (lockAge(path) > THROTTLE_LOCK_STALE) {
      removeFile(path)
      continue
    }
    yield* Effect.sleep(20)
  }
  return undefined
})

export const releaseThrottleLock = (path: string | undefined): void => {
  if (path !== undefined) removeFile(path)
}

/** Run `body` while holding the throttle lock; skip it when the lock cannot be acquired. */
export const withThrottleLock = <A, E, R>(body: Effect.Effect<A, E, R>): Effect.Effect<A | undefined, E, R> =>
  Effect.acquireUseRelease(
    acquireThrottleLock,
    (lock) => (lock === undefined ? Effect.undefined : body),
    (lock) => Effect.sync(() => releaseThrottleLock(lock)),
  )

export const throttleInfo = (): ThrottleInfo => {
  const state = readThrottle()
  return { limit: state.limit, ceiling: state.ceiling, active: activeSlotCount() }
}

/** The multiplicative decrease for one rate-limit signal. */
export const decreasedLimit = (limit: number, active: number): number =>
  Math.max(1, Math.floor(Math.min(limit, Math.max(1, active)) / 2))

/** The additive increase after one successful turn. */
export const increasedLimit = (limit: number, ceiling: number): number => Math.min(ceiling, limit + 1)

export const decreaseThrottle: Effect.Effect<void> = Effect.asVoid(
  withThrottleLock(
    Effect.sync(() => {
      const state = readThrottle()
      const now = nowSeconds()
      const [decreaseWindow] = throttleWindows()
      if (now - state.last_decrease_at < decreaseWindow) return
      writeThrottle({
        limit: decreasedLimit(state.limit, activeSlotCount()),
        ceiling: state.ceiling,
        last_decrease_at: now,
        last_increase_at: state.last_increase_at,
      })
    }),
  ),
)

export const increaseThrottle: Effect.Effect<void> = Effect.asVoid(
  withThrottleLock(
    Effect.sync(() => {
      const state = readThrottle()
      const now = nowSeconds()
      const [, increaseWindow] = throttleWindows()
      if (now - state.last_decrease_at < increaseWindow) return
      if (state.last_increase_at && now - state.last_increase_at < increaseWindow) return
      writeThrottle({
        limit: increasedLimit(state.limit, state.ceiling),
        ceiling: state.ceiling,
        last_decrease_at: state.last_decrease_at,
        last_increase_at: now,
      })
    }),
  ),
)
