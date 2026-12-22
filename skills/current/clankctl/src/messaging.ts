import { join } from "node:path"

import { Effect, Result, Schedule } from "effect"

import type { Args } from "./args.ts"
import { RESPAWN_POLL, RESPAWN_SYNC_TIMEOUT } from "./domain/constants.ts"
import {
  decodeMessageEnvelope,
  encodeMessageEnvelope,
  type MessageEnvelope,
  type WorkerStatus,
} from "./domain/records.ts"
import { fail, writeError } from "./output.ts"
import { bindWorkerOwner, pidAlive, runnerStarting, spawnRunner } from "./procs.ts"
import {
  fileLines,
  home,
  inboxFile,
  loadStatusOnly,
  nowSeconds,
  timeNs,
  tryAppendLine,
  workerExists,
  workerRunDir,
} from "./store.ts"

const messagePath = () => join(home(), "messages.jsonl")

export const readMessages = (): MessageEnvelope[] =>
  fileLines(messagePath()).flatMap((line) => decodeMessageEnvelope(line) ?? [])

export const sameMeshGroup = (caller: WorkerStatus, peer: WorkerStatus | undefined) =>
  caller.group !== null && caller.group === peer?.group

export const talkTargetAllowed = (
  caller: WorkerStatus,
  target: string,
  lookup: (id: string) => WorkerStatus | undefined,
): boolean => {
  if (caller.talk === "none") return false
  if (target === "parent") return true
  return caller.talk !== "parent" && sameMeshGroup(caller, lookup(target))
}

export const messageVisible = (
  message: MessageEnvelope,
  caller: WorkerStatus | undefined,
  callerId: string | undefined,
) => {
  if (!callerId) return true
  if (!caller) return false
  if ([message.from, message.to].some((id) => id === callerId || id === "parent")) return true
  return caller.talk === "mesh" && sameMeshGroup(caller, loadStatusOnly(message.to))
}

// A late status write should not turn a successfully queued prompt into a failure. Only the new
// runner changes `runner_pid`; a timestamp check could accept our own write from the same millisecond.
const waitForRunnerWrite = (id: string, previousPid: number | null | undefined) =>
  Effect.sync(() => {
    const current = loadStatusOnly(id)
    return current !== undefined && current.runner_pid !== previousPid
  }).pipe(
    Effect.repeat({ schedule: Schedule.spaced(RESPAWN_POLL * 1000), until: (written) => written }),
    Effect.timeoutOption(RESPAWN_SYNC_TIMEOUT * 1000),
  )

export const reviveRunner = Effect.fn("reviveRunner")(function* (id: string) {
  const previousPid = loadStatusOnly(id)?.runner_pid
  const started = yield* spawnRunner(id).pipe(
    Effect.mapError((error) => fail("runtime", `cannot start runner: ${error}`, 1, id)),
  )
  if (!started) return yield* fail("agent_missing", "agent executable not found", 127, id)
  yield* waitForRunnerWrite(id, previousPid)
})

export const queuePrompt = (id: string, prompt: string, label = "prompt") =>
  Effect.try({
    try: () => inboxFile(workerRunDir(id), "prompt", "md", prompt),
    catch: (error) => fail("runtime", `cannot write ${label}: ${error}`, 1, id),
  })

// A timestamp check would accept our own owner write as the pickup, letting `wait` see the old
// finished state; require the runner to leave that state or finish another turn instead.
const waitForPickup = (id: string, state: string, turns: number) =>
  Effect.sync(() => {
    const current = loadStatusOnly(id)
    return current === undefined || current.state !== state || current.turns > turns
  }).pipe(
    Effect.repeat({ schedule: Schedule.spaced(RESPAWN_POLL * 1000), until: (picked) => picked }),
    Effect.timeoutOption(RESPAWN_SYNC_TIMEOUT * 1000),
  )

export const deliverPrompt = Effect.fn("deliverPrompt")(function* (id: string, prompt: string) {
  const status = loadStatusOnly(id)
  if (!status) return yield* fail("runtime", "worker state is unreadable", 1, id)
  const { state } = status
  yield* bindWorkerOwner(id)
  yield* queuePrompt(id, prompt)
  const respawn =
    !runnerStarting(status) && (state === "closed" || state === "suspended" || !pidAlive(status.runner_pid))
  if (respawn) yield* reviveRunner(id)
  else if (state === "idle" || state === "failed") yield* waitForPickup(id, state, status.turns)
  return state === "running" ? "injected" : respawn ? "revived" : "woken"
})

export const sendTarget = Effect.fn("sendTarget")(function* (
  args: Args,
  caller: WorkerStatus | undefined,
  sender: string,
  target: string,
  prompt: string,
) {
  const id = `m-${timeNs().toString(16)}`
  const forbidden = caller !== undefined && !talkTargetAllowed(caller, target, loadStatusOnly)
  let outcome = "failed"
  let error: string | undefined
  if (forbidden) error = `talk policy forbids sending to ${target}`
  else if (target === "parent") outcome = "injected"
  else if (!workerExists(target)) error = `unknown worker id: ${target}`
  else {
    const note = args.all_workers ? " (broadcast: no reply needed)" : ""
    const framed = sender === "parent" ? prompt : `[message ${id} from ${sender}]${note}\n${prompt}`
    const delivery = yield* Effect.result(deliverPrompt(target, framed))
    if (Result.isFailure(delivery)) error = delivery.failure.message
    else outcome = delivery.success
  }
  tryAppendLine(
    messagePath(),
    encodeMessageEnvelope({
      id,
      from: sender,
      to: target,
      body: prompt,
      ts: nowSeconds(),
      reply_to: args.reply_to ?? null,
      broadcast: args.all_workers,
      outcome,
    }),
  )
  if (error !== undefined) yield* writeError(error)
  return { forbidden, outcome }
})
