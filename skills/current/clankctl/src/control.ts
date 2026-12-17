import { randomBytes } from "node:crypto"
import { realpathSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

import { Effect, Result, Schedule } from "effect"

import type { Args } from "./args.ts"
import { backendFor } from "./backends/index.ts"
import { DEFAULT_EFFORT, EFFORTS, INBOX_POLL, RM_CLOSE_TIMEOUT, type Effort } from "./domain/constants.ts"
import {
  DeliveryRecord,
  MessageRecord,
  RemovedRecord,
  WorkerRecord,
  type WorkerStatus,
} from "./domain/records.ts"
import type { Spawner } from "./host.ts"
import {
  deliverPrompt,
  messageVisible,
  queuePrompt,
  readMessages,
  reviveRunner,
  sameMeshGroup,
  sendTarget,
} from "./messaging.ts"
import { type CommandFailure, emit, fail, writeError } from "./output.ts"
import {
  automaticId,
  bindWorkerOwner,
  callerWorkerId,
  createWorker,
  currentOwner,
  pidAlive,
  plannedIds,
  runForbiddenFromWorker,
  runnerStarting,
  workerDepth,
} from "./procs.ts"
import {
  inboxFile,
  isDirectory,
  loadStatusOnly,
  loadWorkerStatus,
  nowSeconds,
  readLastTurn,
  readPromptArgument,
  tryWriteStatus,
  workerExists,
  workerIds,
  workerRunDir,
} from "./store.ts"

const unknownWorker = (id: string) => fail("unknown_worker", `unknown worker id: ${id}`, 2, id)
const unreadable = (id: string) => fail("runtime", `worker state is unreadable: ${id}`, 1, id)
const missingAgent = (label: string, id?: string) =>
  fail("agent_missing", `${label} executable not found`, 127, id)

const meshPreamble = (id: string, ids: string[]) => {
  const peers = ids.filter((peer) => peer !== id).join(", ") || "none"
  return `Mesh workers in this launch group: ${peers}.\nMessage a peer or the parent with: bun run "$CLANKCTL_CLI" send <id|parent> --prompt "<text>". Reply only to direct messages, never to broadcasts.`
}

const planRun = Effect.fn("planRun")(function* (args: Args) {
  const efforts = args.efforts?.length ? args.efforts : [DEFAULT_EFFORT]
  const planned = plannedIds(args.name, efforts)
  if (!planned) return yield* fail("usage", `invalid or duplicate worker name: ${args.name}`, 2)
  const workers: { id: string; effort: Effort }[] = []
  for (const [index, value] of efforts.entries()) {
    const effort = EFFORTS.find((item) => item === value)
    if (!effort) return yield* fail("usage", `invalid effort: ${value}`, 2)
    const id = planned[index] ?? automaticId(effort)
    if (!id) return yield* fail("usage", "could not allocate a worker id", 2)
    workers.push({ id, effort })
  }
  return workers
})

export const commandRun = Effect.fn("commandRun")(function* (args: Args) {
  const forbidden = runForbiddenFromWorker()
  const callerId = callerWorkerId()
  if (forbidden) return yield* fail("forbidden", forbidden, 2, callerId)
  const prompt = readPromptArgument(args.prompt, args.prompt_file)
  if (prompt === undefined) return yield* fail("usage", "missing prompt", 2)
  const path = resolve(
    args.cwd === "~" || args.cwd.startsWith("~/") ? join(homedir(), args.cwd.slice(2)) : args.cwd,
  )
  if (!isDirectory(path)) return yield* fail("usage", `cwd does not exist or is not a directory: ${path}`, 2)
  const cwd = yield* Effect.try({
    try: () => realpathSync(path),
    catch: (error) => fail("runtime", `cannot resolve cwd: ${error}`, 1),
  })
  const backend = backendFor(args.backend)
  if (!backend.command()) return yield* missingAgent(backend.label)
  const workers = yield* planRun(args)
  const ids = workers.map(({ id }) => id)
  const caller = callerId ? loadStatusOnly(callerId) : undefined
  const policy = {
    access: args.access,
    talk: args.mesh ? "mesh" : args.talk,
    group: args.mesh ? `mesh-${randomBytes(4).toString("hex")}` : null,
    allow_spawn: args.allow_spawn,
    depth: caller ? caller.depth + 1 : workerDepth(),
  }
  for (const { effort } of workers) {
    const model = backend.resolveModel(args.model, effort)
    if (model !== null && typeof model === "object") return yield* fail("usage", model.error, 2)
  }
  for (const { id, effort } of workers) {
    const body = args.mesh ? `${meshPreamble(id, ids)}\n\n${prompt}` : prompt
    const model = backend.resolveModel(args.model, effort)
    const worker = yield* createWorker(
      {
        id,
        effort,
        model: typeof model === "string" ? model : null,
        backend: backend.name,
        cwd,
        created_at: nowSeconds(),
        timeout: args.timeout,
        idle_timeout: args.idle_timeout,
      },
      body,
      policy,
    ).pipe(
      Effect.mapError((error) => {
        if (error.reason === "exists") return fail("usage", `worker already exists: ${id}`, 2, id)
        if (error.reason === "agent_missing") return missingAgent(backend.label, id)
        return fail("runtime", `cannot create worker: ${error.message}`, 1, id)
      }),
    )
    yield* emit(WorkerRecord, worker)
  }
  return 0
})

const targetsFor = (args: Args, include: (status: WorkerStatus) => boolean) =>
  args.all_workers
    ? workerIds().filter((id) => {
        const status = loadStatusOnly(id)
        return status !== undefined && include(status)
      })
    : args.ids

export const commandSend = Effect.fn("commandSend")(function* (args: Args) {
  const prompt = readPromptArgument(args.prompt, args.prompt_file)
  if (prompt === undefined) return yield* fail("usage", "missing prompt", 2)
  const callerId = callerWorkerId()
  const caller = callerId ? loadStatusOnly(callerId) : undefined
  if (callerId && !caller) return yield* fail("forbidden", "worker policy unavailable", 2, callerId)
  if (caller?.talk === "none") return yield* fail("forbidden", "worker talk policy is none", 2, callerId)
  const targets = targetsFor(
    args,
    (status) =>
      status.state !== "closed" && (!caller || (caller.talk === "mesh" && sameMeshGroup(caller, status))),
  )
  if (!targets.length) return yield* fail("usage", "no send targets", 2)
  let forbidden = false
  let failed = 0
  for (const id of targets) {
    const delivery = yield* sendTarget(args, caller, callerId ?? "parent", id, prompt)
    forbidden ||= delivery.forbidden
    if (delivery.outcome === "failed") failed++
    yield* emit(DeliveryRecord, { type: "delivery", id, outcome: delivery.outcome })
  }
  if (failed === targets.length) {
    if (forbidden) return yield* fail("forbidden", "talk policy forbids every target", 2, callerId)
    return yield* fail("unknown_worker", "every delivery failed", 2)
  }
  return 0
})

const writeControl = (id: string, kind: "close" | "cancel" | "effort", text = "") =>
  Effect.try({
    try: () => inboxFile(workerRunDir(id), kind, "ctl", text),
    catch: (error) => fail("runtime", `cannot write ${kind}: ${error}`, 1, id),
  })

const applyTargets = Effect.fn("applyTargets")(function* (
  ids: string[],
  apply: (id: string) => Effect.Effect<void, CommandFailure, Spawner>,
) {
  let failed = 0
  for (const id of ids) {
    const result = yield* Effect.result(apply(id))
    if (Result.isFailure(result)) {
      failed++
      yield* writeError(result.failure.message)
    }
  }
  return failed
})

type Control = "cancel" | "close" | "set" | "adopt"

const controlOne = Effect.fn("controlOne")(function* (id: string, command: Control, effort: string) {
  if (!workerExists(id)) return yield* unknownWorker(id)
  switch (command) {
    case "adopt":
      if (!(yield* bindWorkerOwner(id))) return yield* unreadable(id)
      break
    case "close": {
      const status = loadStatusOnly(id)
      if (status && !pidAlive(status.runner_pid) && !runnerStarting(status)) {
        if (!tryWriteStatus(workerRunDir(id), { ...status, state: "closed" })) return yield* unreadable(id)
      } else yield* writeControl(id, "close")
      break
    }
    case "cancel":
      yield* writeControl(id, "cancel")
      break
    case "set":
      yield* bindWorkerOwner(id)
      yield* writeControl(id, "effort", effort)
      return yield* emit(DeliveryRecord, { type: "delivery", id, requested: "effort", effort })
  }
  yield* emit(DeliveryRecord, { type: "delivery", id, requested: command })
})

const control = Effect.fn("control")(function* (args: Args, command: Control) {
  if (command === "set" && !EFFORTS.some((value) => value === args.effort)) {
    return yield* fail("usage", `invalid effort: ${args.effort}`, 2)
  }
  const ids = command === "set" ? args.ids : targetsFor(args, (status) => status.state !== "closed")
  if (!ids.length) return yield* fail("usage", `no ${command} targets`, 2)
  const failed = yield* applyTargets(ids, (id) => controlOne(id, command, args.effort))
  if (failed === ids.length) return yield* fail("unknown_worker", `every ${command} target failed`, 2)
  return 0
})

export const commandCancel = (args: Args) => control(args, "cancel")
export const commandClose = (args: Args) => control(args, "close")
export const commandSet = (args: Args) => control(args, "set")
export const commandAdopt = (args: Args) => control(args, "adopt")

export const commandRetry = Effect.fn("commandRetry")(function* (args: Args) {
  const id = args.worker_id
  if (!workerExists(id)) return yield* unknownWorker(id)
  const status = loadStatusOnly(id)
  if (status?.state === "running" && pidAlive(status.runner_pid)) {
    return yield* fail("runtime", `worker is running: ${id}`, 1, id)
  }
  const turn = readLastTurn(id)
  if (!turn) return yield* fail("runtime", `no finished turn for worker: ${id}`, 1, id)
  const prompt = typeof turn.prompt === "string" ? turn.prompt : turn.prompt.join("\n\n")
  const result = yield* Effect.result(deliverPrompt(id, prompt))
  if (Result.isFailure(result)) {
    yield* emit(DeliveryRecord, { type: "delivery", id, outcome: "failed" })
    return yield* fail("runtime", result.failure.message, 1, id)
  }
  yield* emit(DeliveryRecord, { type: "delivery", id, outcome: result.success })
  return 0
})

const resumeOne = Effect.fn("resumeOne")(function* (id: string) {
  if (!workerExists(id)) return yield* unknownWorker(id)
  const status = loadStatusOnly(id)
  if (!status) return yield* unknownWorker(id)
  if (status.state !== "suspended") return yield* fail("runtime", `worker is not suspended: ${id}`, 1, id)
  let prompt = `The previous session of this task was interrupted (${status.error || "unknown"}). Continue the task from where you stopped.`
  if (status.resume_prompts.length) prompt += ` Pending instructions:\n${status.resume_prompts.join("\n\n")}`
  yield* queuePrompt(id, prompt, "resume prompt")
  const owner = yield* currentOwner
  if (!tryWriteStatus(workerRunDir(id), { ...status, resume_prompts: [], owner }))
    return yield* unreadable(id)
  yield* reviveRunner(id)
  yield* emit(DeliveryRecord, { type: "delivery", id, outcome: "revived" })
})

export const commandResume = Effect.fn("commandResume")(function* (args: Args) {
  const ids = targetsFor(args, (status) => status.state === "suspended")
  if (!ids.length) return yield* fail("usage", "no resume targets", 2)
  for (const id of ids) {
    const meta = loadWorkerStatus(id)?.[0]
    const backend = meta && backendFor(meta.backend)
    if (backend && !backend.command()) return yield* missingAgent(backend.label, id)
  }
  const failed = yield* applyTargets(ids, resumeOne)
  if (failed === ids.length) return yield* fail("runtime", "every resume target failed", 1)
  return 0
})

export const commandMessages = Effect.fn("commandMessages")(function* (args: Args) {
  const callerId = callerWorkerId()
  const caller = callerId ? loadStatusOnly(callerId) : undefined
  let offset = 0
  while (true) {
    for (const message of readMessages().slice(offset)) {
      offset++
      if (args.to !== undefined && message.to !== args.to) continue
      if (args.from_worker !== undefined && message.from !== args.from_worker) continue
      if (args.since !== undefined && message.ts < args.since) continue
      if (!messageVisible(message, caller, callerId)) continue
      yield* emit(MessageRecord, { type: "message", ...message })
    }
    if (!args.follow) return 0
    yield* Effect.sleep(INBOX_POLL * 1000)
  }
})

const removeOne = Effect.fn("removeOne")(function* (id: string, force: boolean) {
  const pid = loadStatusOnly(id)?.runner_pid
  if (pidAlive(pid)) {
    if (!force) return yield* fail("runtime", `runner is still alive for worker: ${id}`, 1, id)
    yield* writeControl(id, "close")
    yield* Effect.sync(() => pidAlive(pid)).pipe(
      Effect.repeat({ schedule: Schedule.spaced(100), while: (alive) => alive }),
      Effect.timeoutOption(RM_CLOSE_TIMEOUT * 1000),
    )
    if (pidAlive(pid))
      return yield* fail("runtime", `runner did not exit after close for worker: ${id}`, 1, id)
  }
  yield* Effect.try({
    try: () => rmSync(workerRunDir(id), { recursive: true, force: true }),
    catch: (error) => fail("runtime", `cannot remove worker: ${error}`, 1, id),
  })
  yield* emit(RemovedRecord, { type: "removed", id })
})

export const commandRm = Effect.fn("commandRm")(function* (args: Args) {
  for (const id of args.ids) {
    if (!workerExists(id)) return yield* unknownWorker(id)
  }
  const failed = yield* applyTargets(args.ids, (id) => removeOne(id, args.force))
  if (failed === args.ids.length) return yield* fail("runtime", "every remove target failed", 1)
  if (failed) return yield* fail("runtime", `${failed} remove target(s) failed`, 1)
  return 0
})
