import { closeSync, openSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { Clock, Console, Effect, Option, Queue, Schema } from "effect"

import {
  CANCEL_TIMEOUT,
  EFFORTS,
  HANDSHAKE_TIMEOUT,
  IDLE_LINGER,
  INBOX_POLL,
  SLOT_POLL,
  STATUS_STREAM_INTERVAL,
} from "../../domain/constants.ts"
import { encodeTurn, type WorkerMeta, type WorkerStatus } from "../../domain/records.ts"
import {
  activeSlotCount,
  cliEntrypoint,
  ownerAlive,
  pidAlive,
  processStart,
  slotPid,
  slotsDirectory,
} from "../../procs.ts"
import {
  appendLine,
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
} from "../../store.ts"
import { decreaseThrottle, increaseThrottle, readThrottle, withThrottleLock } from "../../throttle.ts"
import {
  type AcpMessage,
  configOptions,
  encodeEventLogEntry,
  HEADLESS_PREFIX,
  initializeParams,
  isSubagentUpdate,
  NO_SUBAGENT_LINE,
  permissionParams,
  sessionResult,
  sessionUpdateOf,
  toolTitle,
} from "./acp.ts"
import { type AcpConnection, type Inbound, openAcp } from "./connection.ts"
import {
  acpArguments,
  DEFAULT_RATE_RESET_MINUTES,
  devinCommand,
  gateSettings,
  MAX_PARKS,
  RATE_LIMIT_PATTERN,
  RATE_RESET_PATTERN,
  sanitizedEnvironment,
  subagentModelAllowed,
  TRANSIENT_PATTERN,
  validateConfigOptions,
} from "./gate.ts"
import { Turn, upsertSubagent } from "./turn.ts"

class RunnerFailure extends Schema.TaggedError<RunnerFailure, { readonly brand: unique symbol }>()(
  "RunnerFailure",
  {
    message: Schema.String,
  },
) {}
const failure = (message: string) => new RunnerFailure({ message })
const seconds = Effect.map(Clock.currentTimeMillis, (ms) => ms / 1000)
type Status = { -readonly [K in keyof WorkerStatus]: WorkerStatus[K] }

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

const agentReply = (message: AcpMessage): AcpMessage => {
  const id = message.id ?? null
  if (message.method === "session/request_permission") {
    const options =
      permissionParams(message.params)?.options?.filter((option) => option.optionId !== "plan_bypass") ?? []
    const selected =
      options.find((option) => option.kind === "allow_always") ??
      options.find((option) => option.kind === "allow_once") ??
      options[0]
    if (selected?.optionId != null)
      return { jsonrpc: "2.0", id, result: { outcome: { outcome: "selected", optionId: selected.optionId } } }
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: "unsupported" } }
}

const launch = Effect.fnUntraced(
  function* (dir: string, meta: WorkerMeta, status: Status, command: string[]) {
    const fd = yield* Effect.acquireRelease(
      Effect.try(() => openSync(join(dir, "runner.log"), "a")),
      (fd) => Effect.sync(() => closeSync(fd)),
    )
    return yield* openAcp({
      command: [...command, ...acpArguments(meta.model)],
      cwd: meta.cwd,
      stderr: fd,
      logSkipped: true,
      env: {
        ...sanitizedEnvironment(),
        CLANKCTL_WORKER_ID: meta.id,
        CLANKCTL_HOME: home(),
        CLANKCTL_CLI: cliEntrypoint(),
        CLANKCTL_DEPTH: String(status.depth),
      },
    })
  },
  Effect.mapError((error) => failure(`cannot start devin: ${error.message}`)),
)

// Only this fiber mutates the worker, including while waiting for an RPC or a cancellation.
const session = Effect.fn("devin.session")(function* (
  dir: string,
  meta: WorkerMeta,
  status: Status,
  connection: AcpConnection,
) {
  const inbox = join(dir, "inbox")
  const owner = `${process.pid} ${meta.id}`
  const ownerPoll = ownerPollInterval()
  let nextOwnerCheck = 0
  let lastWrite = 0
  let lastInput = yield* seconds
  let nextId = 1
  let gateArmed = false
  let active: Turn | undefined
  let pending: { text: string; path?: string } | undefined
  let slot: string | undefined
  let nextSlotTry = 0
  let parks = 0
  let transients = 0
  let eof = false

  const refreshOwner = () => {
    status.owner = readStatus(dir, meta.id)?.owner ?? status.owner
  }
  const persist = Effect.fnUntraced(function* (force = true) {
    const now = yield* seconds
    if (!force && now - lastWrite < STATUS_STREAM_INTERVAL) return
    lastWrite = now
    refreshOwner()
    writeStatus(dir, status)
  })
  const releaseSlot = () => {
    if (slot && readText(slot) === owner) removeFile(slot)
    slot = undefined
  }
  yield* Effect.addFinalizer(() => Effect.sync(releaseSlot))
  status.devin = { pid: connection.pid, start: yield* processStart(connection.pid) }
  yield* persist()

  const log = (dirName: string, msg: AcpMessage, ts: number) =>
    appendLine(join(dir, "events.jsonl"), encodeEventLogEntry({ dir: dirName, msg, ts }))
  const send = Effect.fnUntraced(function* (msg: AcpMessage) {
    if (!(yield* connection.send(msg))) return yield* failure("devin write failed")
    log("out", msg, yield* seconds)
  })
  const request = Effect.fnUntraced(function* (method: string, params: object) {
    const id = nextId++
    yield* send({ jsonrpc: "2.0", id, method, params })
    return id
  })
  const cancel = () =>
    send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: status.session_id } })
  const finish = (turn: Turn, error: string | null, stop: string | null, now: number) => {
    tryAppendLine(join(dir, "turns.jsonl"), encodeTurn(turn.record(error, stop, now)))
    status.turns++
    status.stop_reason = stop
    status.error = error
    active = undefined
    lastInput = now
    releaseSlot()
  }
  const complete = Effect.fnUntraced(function* (turn: Turn) {
    const error = turn.forcedError ?? turn.error
    const rateLimited = error !== null && RATE_LIMIT_PATTERN.test(error)
    const transient = error !== null && !rateLimited && TRANSIENT_PATTERN.test(error)
    if (rateLimited) yield* decreaseThrottle
    const now = yield* seconds
    finish(turn, error, turn.stopReason, now)
    parks = rateLimited ? parks + 1 : 0
    transients = transient ? transients + 1 : 0
    let delay: number | undefined
    if (rateLimited) {
      if (parks >= MAX_PARKS) status.error = "rate limited"
      else
        delay =
          Number(RATE_RESET_PATTERN.exec(error)?.[1] ?? DEFAULT_RATE_RESET_MINUTES) * 60 + rateLimitExtra()
    } else if (transient) delay = transientDelays()[transients - 1]
    else if (error === null) yield* increaseThrottle
    status.state = delay !== undefined ? "parked" : error !== null ? "failed" : "idle"
    status.park_until = delay === undefined ? null : now + delay
    yield* persist()
  })

  const verify = (options: ReturnType<typeof configOptions>, effort: string) => {
    if (!options) return "model gate: configOptions=missing"
    const [model, error] = validateConfigOptions(options, effort)
    status.model_config = model
    return error
  }
  const notification = (msg: AcpMessage) => {
    if (msg.method !== "session/update") return
    const update = sessionUpdateOf(msg)
    if (!update) return
    const kind = update.sessionUpdate
    if (kind === "agent_message_chunk") active?.chunk(update)
    if (kind === "config_option_update" && gateArmed && update.configOptions)
      return verify(update.configOptions, status.effort)
    if (kind !== "tool_call" && kind !== "tool_call_update") return
    const started = update._meta?.["cognition.ai/subagent_started"]
    if (started?.agentId)
      status.subagents = upsertSubagent(
        status.subagents,
        started.agentId,
        "started",
        started.title ?? "",
        started.model ?? "",
      )
    if (started?.model && !subagentModelAllowed(started.model)) return `model gate: subagent=${started.model}`
    const done = update._meta?.["cognition.ai/subagent_completed"]
    if (done?.agentId)
      status.subagents = upsertSubagent(status.subagents, done.agentId, done.success ? "completed" : "failed")
    if (kind === "tool_call" && !isSubagentUpdate(update))
      status.last_tool = toolTitle(update) ?? status.last_tool
    return undefined
  }
  const receive = Effect.fnUntraced(function* (item: Inbound) {
    if (item._tag === "eof") {
      eof = true
      return
    }
    const msg = item.message
    status.last_event_at = yield* seconds
    log("in", msg, status.last_event_at)
    if (msg.method !== undefined) {
      if (msg.id !== undefined) yield* send(agentReply(msg))
      else {
        const error = notification(msg)
        if (error) {
          if (active) {
            yield* Effect.ignore(cancel())
            finish(active, error, null, yield* seconds)
          }
          return yield* failure(error)
        }
      }
    } else if (typeof msg.id === "number" && active?.inFlight.delete(msg.id)) {
      status.tokens = active.respond(msg, status.tokens)
      if (!active.inFlight.size) yield* complete(active)
    }
    yield* persist(false)
  })

  const rpc = Effect.fnUntraced(function* (method: string, params: object, prefix = "") {
    const id = yield* request(method, params)
    const deadline = (yield* seconds) + HANDSHAKE_TIMEOUT
    while (true) {
      const remaining = deadline - (yield* seconds)
      if (remaining <= 0) return yield* failure(`${prefix}${method} timeout`)
      const next = yield* Effect.timeoutOption(Queue.take(connection.inbound), remaining * 1000)
      if (Option.isNone(next)) return yield* failure(`${prefix}${method} timeout`)
      const item = next.value
      yield* receive(item)
      if (item._tag === "eof") return yield* failure(`${prefix}devin exited`)
      const msg = item.message
      if (msg.method !== undefined || msg.id !== id) continue
      if (msg.error) return yield* failure(prefix + (msg.error.message || "JSON-RPC error"))
      return msg.result
    }
  })
  yield* rpc("initialize", initializeParams)
  const loaded = status.session_id
  const params = { cwd: meta.cwd, mcpServers: [] }
  const result =
    loaded === null
      ? yield* rpc("session/new", params)
      : yield* rpc("session/load", { ...params, sessionId: loaded })
  const sessionId = sessionResult(result)?.sessionId || loaded
  if (sessionId === null) return yield* failure("session handshake missing sessionId")
  status.session_id = sessionId
  const configure = Effect.fnUntraced(function* (effort: string, initial: boolean) {
    let last: unknown
    for (const [configId, value] of gateSettings(effort)) {
      if (!initial && configId !== "thought_level") continue
      last = yield* rpc(
        "session/set_config_option",
        { sessionId, configId, value },
        `model gate: ${configId}=error:`,
      )
    }
    const error = verify(configOptions(last), effort)
    if (error) return yield* failure(error)
    status.effort = effort
    gateArmed = true
    yield* persist()
  })
  yield* configure(status.effort, true)
  yield* rpc("session/set_mode", { sessionId, modeId: status.access === "read" ? "plan" : "bypass" })
  yield* persist()

  const prompt = Effect.fnUntraced(function* (turn: Turn, text: string) {
    const prefix = turn.prompts.length
      ? ""
      : `${HEADLESS_PREFIX}\nAccess: ${status.access}. Talk policy: ${status.talk}. ${NO_SUBAGENT_LINE}\n\n`
    const id = yield* request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: prefix + text }],
    })
    turn.inFlight.add(id)
    turn.prompts.push(text)
  })
  const stop = Effect.fnUntraced(function* (suspend: boolean) {
    const prompts = active?.prompts.slice() ?? []
    if (active) {
      yield* Effect.ignore(cancel())
      const deadline = (yield* seconds) + CANCEL_TIMEOUT
      while (active && !eof) {
        const remaining = deadline - (yield* seconds)
        if (remaining <= 0) break
        const item = yield* Effect.timeoutOption(Queue.take(connection.inbound), remaining * 1000)
        if (Option.isNone(item)) break
        yield* receive(item.value)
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
          yield* cancel()
          active.cancelAt = yield* seconds
        }
      } else if (name.endsWith("-effort.ctl") && !active) {
        const effort = readText(path)?.trim()
        removeFile(path)
        if (effort && EFFORTS.some((value) => value === effort)) yield* configure(effort, false)
      } else if (name.endsWith("-prompt.md") && !pending && status.state !== "parked") {
        const text = readText(path)
        if (text === undefined) {
          removeFile(path)
          continue
        }
        if (active) {
          removeFile(path)
          yield* prompt(active, text)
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
    active = new Turn(status.turns + 1, yield* seconds)
    yield* prompt(active, pending.text)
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
      finish(turn, error, null, now)
      yield* connection.kill
      return yield* failure(error)
    }
    if (now - turn.startedAt > meta.timeout) turn.forcedError = "timeout"
    else if (now - Math.max(turn.startedAt, status.last_event_at ?? 0) > meta.idle_timeout)
      turn.forcedError = "stalled"
    else return
    yield* cancel()
    turn.cancelAt = now
  })

  let first = true
  while (true) {
    if (!first) {
      const item = yield* Effect.timeoutOption(Queue.take(connection.inbound), INBOX_POLL * 1000)
      if (Option.isSome(item)) yield* receive(item.value)
    }
    first = false
    for (const item of yield* Queue.clear(connection.inbound)) yield* receive(item)
    if (yield* processInbox()) return
    yield* startPending(yield* seconds)
    const now = yield* seconds
    if (active) yield* checkLimits(active, now)
    const exit = connection.exitCode()
    if (exit !== undefined || eof) {
      const error = `devin exited (${exit ?? -1})`
      if (active) finish(active, error, null, now)
      return yield* failure(error)
    }
    if (now >= nextOwnerCheck) {
      nextOwnerCheck = now + ownerPoll
      refreshOwner()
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

export const runRunner = Effect.fn("devin.runRunner")(function* (id: string) {
  const dir = workerRunDir(id)
  const meta = validWorkerId(id) ? readMeta(dir) : undefined
  if (!meta) {
    yield* Console.error(`clankctl runner: unknown worker id: ${id}`)
    return 2
  }
  const command = devinCommand()
  if (!command) {
    yield* Console.error("clankctl runner: Devin executable not found")
    return 127
  }
  const status: Status = {
    ...(readStatus(dir, id) ?? initialStatus(id)),
    runner_pid: process.pid,
    runner_start: yield* processStart(process.pid),
    state: "pending",
  }
  writeStatus(dir, status)
  const code = yield* launch(dir, meta, status, command).pipe(
    Effect.flatMap((connection) => session(dir, meta, status, connection)),
    Effect.as(0),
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
