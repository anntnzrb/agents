// Backend-neutral runner: one detached process per worker that drives one agent session through
// its backend, applies the inbox, concurrency slots, rate-limit parking, limits, and owner checks.
import { closeSync, openSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { Clock, Console, Effect } from "effect"

import { backendFor } from "./backends/index.ts"
import { type Pumped, type Session, type Status, type TurnOutcome, runnerFailure } from "./backends/types.ts"
import {
  CANCEL_TIMEOUT,
  EFFORTS,
  IDLE_LINGER,
  INBOX_POLL,
  SLOT_POLL,
  STATUS_STREAM_INTERVAL,
} from "./domain/constants.ts"
import { encodeTurn, type WorkerMeta } from "./domain/records.ts"
import {
  activeSlotCount,
  cliEntrypoint,
  ownerAlive,
  pidAlive,
  processStart,
  slotPid,
  slotsDirectory,
} from "./procs.ts"
import {
  ensureDirectory,
  home,
  inboxPrompts,
  initialStatus,
  isFile,
  listDirectory,
  ownerPollInterval,
  rateLimitExtra,
  readMeta,
  readStatus,
  readText,
  removeFile,
  transientDelays,
  tryAppendLine,
  tryWriteStatus,
  validWorkerId,
  workerRunDir,
  writeStatus,
} from "./store.ts"
import { decreaseThrottle, increaseThrottle, readThrottle, withThrottleLock } from "./throttle.ts"

const MAX_PARKS = 5
const seconds = Effect.map(Clock.currentTimeMillis, (ms) => ms / 1000)

const claimSlot = (owner: string) => {
  const throttle = readThrottle()
  if (activeSlotCount() >= throttle.limit) return undefined
  ensureDirectory(slotsDirectory())
  for (let number = 0; number < throttle.ceiling; number++) {
    const path = join(slotsDirectory(), `${number}.lock`)
    while (true) {
      try {
        writeFileSync(path, owner, { flag: "wx" })
        return path
      } catch (cause) {
        if (!(cause instanceof Error && "code" in cause && cause.code === "EEXIST")) break
        if (pidAlive(slotPid(path)) || !removeFile(path)) break
      }
    }
  }
  return undefined
}

interface Turn {
  readonly number: number
  readonly startedAt: number
  readonly prompts: string[]
  cancelAt?: number
  forcedError?: string
}

// Only this fiber mutates the worker, including while it waits for a cancellation.
const drive = Effect.fn("runner.drive")(function* (
  dir: string,
  meta: WorkerMeta,
  status: Status,
  session: Session,
  persistNow: Effect.Effect<void>,
) {
  const backend = backendFor(meta.backend)
  const inbox = join(dir, "inbox")
  const owner = `${process.pid} ${meta.id}`
  const ownerPoll = ownerPollInterval()
  let nextOwnerCheck = 0
  let lastWrite = 0
  let lastInput = yield* seconds
  let active: Turn | undefined
  let pending: { text: string; path?: string } | undefined
  let slot: string | undefined
  let nextSlotTry = 0
  let parks = 0
  let transients = 0

  const persist = Effect.fnUntraced(function* (force = true) {
    const now = yield* seconds
    if (!force && now - lastWrite < STATUS_STREAM_INTERVAL) return
    lastWrite = now
    yield* persistNow
  })
  const releaseSlot = () => {
    if (slot && readText(slot) === owner) removeFile(slot)
    slot = undefined
  }
  yield* Effect.addFinalizer(() => Effect.sync(releaseSlot))

  const finish = (turn: Turn, outcome: TurnOutcome | undefined, error: string | null, now: number) => {
    tryAppendLine(
      join(dir, "turns.jsonl"),
      encodeTurn({
        turn: turn.number,
        prompt: turn.prompts.length === 1 ? (turn.prompts[0] ?? "") : turn.prompts,
        text: outcome?.text ?? "",
        transcript: outcome?.transcript ?? "",
        stop_reason: outcome?.stopReason ?? null,
        error,
        usage: outcome?.usage ?? null,
        started_at: turn.startedAt,
        finished_at: now,
      }),
    )
    status.turns++
    status.stop_reason = outcome?.stopReason ?? null
    status.error = error
    active = undefined
    lastInput = now
    releaseSlot()
  }

  const complete = Effect.fnUntraced(function* (turn: Turn, outcome: TurnOutcome) {
    const error = turn.forcedError ?? outcome.error
    const kind = error === null ? undefined : backend.classify(error)
    if (kind?._tag === "rate") yield* decreaseThrottle
    const now = yield* seconds
    finish(turn, outcome, error, now)
    parks = kind?._tag === "rate" ? parks + 1 : 0
    transients = kind?._tag === "transient" ? transients + 1 : 0
    let delay: number | undefined
    if (kind?._tag === "rate") {
      if (parks >= MAX_PARKS) status.error = "rate limited"
      else delay = kind.resetSeconds + rateLimitExtra()
    } else if (kind?._tag === "transient") delay = transientDelays()[transients - 1]
    else if (error === null) yield* increaseThrottle
    status.state = delay !== undefined ? "parked" : error !== null ? "failed" : "idle"
    status.park_until = delay === undefined ? null : now + delay
    yield* persist()
  })

  const stop = Effect.fnUntraced(function* (suspend: boolean) {
    const prompts = active?.prompts.slice() ?? []
    if (active) {
      yield* Effect.ignore(session.cancel)
      const deadline = (yield* seconds) + CANCEL_TIMEOUT
      while (active && session.exited() === undefined) {
        const remaining = deadline - (yield* seconds)
        if (remaining <= 0) break
        const pumped: Pumped = yield* Effect.orElseSucceed(session.pump(remaining * 1000), () => ({
          activity: false,
        }))
        if (pumped.outcome) finish(active, pumped.outcome, pumped.outcome.error, yield* seconds)
        else if (!pumped.activity) break
      }
    }
    if (suspend) status.resume_prompts = [...prompts, ...inboxPrompts(dir, true)]
    status.state = suspend ? "suspended" : "closed"
    status.error = suspend ? "owner exited" : null
  })

  const processInbox = Effect.fnUntraced(function* () {
    const files = (listDirectory(inbox) ?? []).filter((name) => isFile(join(inbox, name)))
    if (files.length) lastInput = yield* seconds
    for (const name of files) {
      const path = join(inbox, name)
      if (name.endsWith("-close.ctl")) {
        removeFile(path)
        yield* stop(false)
        return true
      }
      if (name.endsWith("-cancel.ctl")) {
        removeFile(path)
        if (active && active.cancelAt === undefined) {
          yield* session.cancel
          active.cancelAt = yield* seconds
        }
      } else if (name.endsWith("-effort.ctl") && !active) {
        const effort = EFFORTS.find((value) => value === readText(path)?.trim())
        removeFile(path)
        if (effort) {
          yield* session.setEffort(effort)
          status.effort = effort
          yield* persist()
        }
      } else if (name.endsWith("-prompt.md") && !pending && status.state !== "parked") {
        const text = readText(path)
        if (text === undefined) {
          removeFile(path)
          continue
        }
        if (active) {
          removeFile(path)
          yield* session.steer(text)
          active.prompts.push(text)
        } else {
          pending = { text, path }
          if (status.state !== "pending") {
            status.state = "pending"
            yield* persist()
          }
        }
      }
    }
    return false
  })

  const startPending = Effect.fnUntraced(function* (now: number) {
    if (status.state === "parked" && status.park_until !== null && now >= status.park_until) {
      pending = { text: "Continue the task from where you stopped." }
      status.state = "pending"
      status.park_until = null
      yield* persist()
    }
    if (!pending || active || now < nextSlotTry) return
    nextSlotTry = now + SLOT_POLL
    yield* withThrottleLock(
      Effect.sync(() => {
        slot = claimSlot(owner)
      }),
    )
    if (!slot) return
    active = { number: status.turns + 1, startedAt: yield* seconds, prompts: [pending.text] }
    yield* session.start(pending.text)
    status.state = "running"
    status.error = status.stop_reason = status.park_until = null
    yield* persist()
    if (pending.path) removeFile(pending.path)
    pending = undefined
  })

  const checkLimits = Effect.fnUntraced(function* (turn: Turn, now: number) {
    if (turn.cancelAt !== undefined) {
      if (now - turn.cancelAt < CANCEL_TIMEOUT) return
      const error = turn.forcedError ?? "cancel timeout"
      finish(turn, undefined, error, now)
      yield* session.kill
      return yield* runnerFailure(error)
    }
    if (now - turn.startedAt > meta.timeout) turn.forcedError = "timeout"
    else if (now - Math.max(turn.startedAt, status.last_event_at ?? 0) > meta.idle_timeout)
      turn.forcedError = "stalled"
    else return
    yield* session.cancel
    turn.cancelAt = now
  })

  let first = true
  while (true) {
    // A session failure (such as a model gate breach) ends the running turn with that error.
    const pumped = yield* session.pump(first ? 0 : INBOX_POLL * 1000).pipe(
      Effect.tapError((error) =>
        Effect.gen(function* () {
          if (active) finish(active, undefined, error.message, yield* seconds)
        }),
      ),
    )
    first = false
    if (pumped.activity) status.last_event_at = yield* seconds
    if (pumped.outcome && active) yield* complete(active, pumped.outcome)
    else if (pumped.activity) yield* persist(false)
    if (yield* processInbox()) return
    yield* startPending(yield* seconds)
    const now = yield* seconds
    if (active) yield* checkLimits(active, now)
    const gone = session.exited()
    if (gone !== undefined) {
      if (active) finish(active, undefined, gone, now)
      return yield* runnerFailure(gone)
    }
    if (now >= nextOwnerCheck) {
      nextOwnerCheck = now + ownerPoll
      status.owner = readStatus(dir, meta.id)?.owner ?? status.owner
      if (!(yield* ownerAlive(status.owner))) return yield* stop(true)
    }
    if (
      !active &&
      !pending &&
      status.state !== "parked" &&
      now - lastInput >= IDLE_LINGER &&
      !listDirectory(inbox)?.length
    )
      return
  }
})

export const runRunner = Effect.fn("runRunner")(function* (id: string) {
  const dir = workerRunDir(id)
  const meta = validWorkerId(id) ? readMeta(dir) : undefined
  if (!meta) {
    yield* Console.error(`clankctl runner: unknown worker id: ${id}`)
    return 2
  }
  const backend = backendFor(meta.backend)
  const command = backend.command()
  if (!command) {
    yield* Console.error(`clankctl runner: ${backend.label} executable not found`)
    return 127
  }
  const status: Status = {
    ...(readStatus(dir, id) ?? initialStatus(id)),
    runner_pid: process.pid,
    runner_start: yield* processStart(process.pid),
    state: "pending",
  }
  writeStatus(dir, status)
  // The owner can change through `adopt`; never let a runner write overwrite it.
  const persistNow = Effect.sync(() => {
    status.owner = readStatus(dir, id)?.owner ?? status.owner
    writeStatus(dir, status)
  })
  const env = {
    CLANKCTL_WORKER_ID: meta.id,
    CLANKCTL_HOME: home(),
    CLANKCTL_CLI: cliEntrypoint(),
    CLANKCTL_DEPTH: String(status.depth),
  }
  const code = yield* Effect.gen(function* () {
    const stderr = yield* Effect.acquireRelease(
      Effect.try({
        try: () => openSync(join(dir, "runner.log"), "a"),
        catch: (error) => runnerFailure(`cannot open runner.log: ${error}`),
      }),
      (fd) => Effect.sync(() => closeSync(fd)),
    )
    const session = yield* backend.open({ dir, meta, status, command, stderr, env, persist: persistNow })
    status.agent = { pid: session.pid, start: yield* processStart(session.pid) }
    yield* persistNow
    yield* drive(dir, meta, status, session, persistNow)
    return 0
  }).pipe(
    Effect.catchTag("RunnerFailure", (error) =>
      Effect.sync(() => {
        tryWriteStatus(dir, { ...status, state: "failed", error: error.message })
        return 1
      }),
    ),
    Effect.scoped,
  )
  if (status.state === "closed" || status.state === "suspended") writeStatus(dir, status)
  return code
})
