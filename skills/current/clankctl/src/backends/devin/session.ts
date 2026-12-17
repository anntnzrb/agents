// Devin ACP session: handshake, model gate, prompts, permission replies, and turn accounting.
import { Clock, Effect, Option, Queue } from "effect"

import { type AgentConnection, type Inbound, openAgent } from "../../agent-process.ts"
import { type Effort, HANDSHAKE_TIMEOUT } from "../../domain/constants.ts"
import type { Usage } from "../../domain/records.ts"
import { appendLine } from "../../store.ts"
import {
  headlessPreamble,
  type OpenContext,
  type Pumped,
  runnerFailure,
  type Session,
  type TurnOutcome,
} from "../types.ts"
import {
  type AcpMessage,
  configOptions,
  decodeAcpMessage,
  encodeAcpMessage,
  encodeEventLogEntry,
  initializeParams,
  isSubagentUpdate,
  NO_SUBAGENT_LINE,
  permissionParams,
  promptResult,
  sessionResult,
  sessionUpdateOf,
  type SessionUpdate,
  toolTitle,
} from "./acp.ts"
import {
  acpArguments,
  gateSettings,
  sanitizedEnvironment,
  subagentModelAllowed,
  validateConfigOptions,
} from "./gate.ts"
import { EFFORT_MODELS } from "./models.ts"

const seconds = Effect.map(Clock.currentTimeMillis, (ms) => ms / 1000)

const upsertSubagent = (
  agents: ReadonlyArray<{ id: string; title: string; model: string; state: string }>,
  id: string,
  state: string,
  title = "",
  model = "",
) => {
  const previous = agents.find((agent) => agent.id === id)
  if (!previous) return [...agents, { id, state, title, model }]
  return agents.map((agent) =>
    agent === previous ? { id, state, title: title || agent.title, model: model || agent.model } : agent,
  )
}

/** Devin answers permission requests itself in bypass mode; pick the broadest allow otherwise. */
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

/** A turn can have several simultaneous prompts, but only top-level chunks count toward its answer. */
class Turn {
  readonly inFlight = new Set<number>()
  readonly transcript: string[] = []
  readonly messages = new Map<string, string[]>()
  usage: Usage | null = null
  stopReason: string | null = null
  error: string | null = null

  chunk(update: SessionUpdate) {
    const text = update.content?.text
    if (isSubagentUpdate(update) || text == null) return
    this.transcript.push(text)
    const id = update._meta?.["cognition.ai/streamingMessageId"]
    if (!id) return
    const parts = this.messages.get(id) ?? []
    parts.push(text)
    this.messages.set(id, parts)
  }

  outcome(): TurnOutcome {
    const transcript = this.transcript.join("")
    return {
      text: [...this.messages.values()].at(-1)?.join("") ?? transcript,
      transcript,
      usage: this.usage,
      stopReason: this.stopReason,
      error: this.error,
    }
  }
}

export const openDevin = Effect.fnUntraced(function* (context: OpenContext) {
  const { dir, meta, status } = context
  const connection: AgentConnection<AcpMessage> = yield* openAgent({
    command: [...context.command, ...acpArguments(meta.model ?? EFFORT_MODELS[status.effort as Effort])],
    decode: decodeAcpMessage,
    encode: encodeAcpMessage,
    cwd: meta.cwd,
    stderr: context.stderr,
    logSkipped: true,
    env: { ...sanitizedEnvironment(), ...context.env },
  }).pipe(Effect.mapError((error) => runnerFailure(`cannot start devin: ${error.message}`)))

  let nextId = 1
  let gateArmed = false
  let eof = false
  let turn: Turn | undefined
  let gateError: string | undefined

  const log = (direction: string, msg: AcpMessage, ts: number) =>
    appendLine(`${dir}/events.jsonl`, encodeEventLogEntry({ dir: direction, msg, ts }))
  const send = Effect.fnUntraced(function* (msg: AcpMessage) {
    if (!(yield* connection.send(msg))) return yield* runnerFailure("devin write failed")
    log("out", msg, yield* seconds)
  })
  const request = Effect.fnUntraced(function* (method: string, params: object) {
    const id = nextId++
    yield* send({ jsonrpc: "2.0", id, method, params })
    return id
  })

  const verify = (options: ReturnType<typeof configOptions>, effort: string) => {
    if (!options) return "model gate: configOptions=missing"
    const [model, error] = validateConfigOptions(options, effort)
    status.model_config = model
    return error
  }
  const notification = (msg: AcpMessage) => {
    if (msg.method !== "session/update") return undefined
    const update = sessionUpdateOf(msg)
    if (!update) return undefined
    const kind = update.sessionUpdate
    if (kind === "agent_message_chunk") turn?.chunk(update)
    if (kind === "config_option_update" && gateArmed && update.configOptions)
      return verify(update.configOptions, status.effort)
    if (kind !== "tool_call" && kind !== "tool_call_update") return undefined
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

  // Returns the finished outcome when this message completed the turn.
  const receive = Effect.fnUntraced(function* (item: Inbound<AcpMessage>) {
    if (item._tag === "eof") {
      eof = true
      return undefined
    }
    const msg = item.message
    log("in", msg, yield* seconds)
    if (msg.method !== undefined) {
      if (msg.id !== undefined) yield* send(agentReply(msg))
      else gateError ??= notification(msg)
      return undefined
    }
    if (typeof msg.id !== "number" || !turn?.inFlight.delete(msg.id)) return undefined
    if (msg.error) turn.error = msg.error.message || "prompt failed"
    else {
      const result = promptResult(msg.result)
      if (result?.stopReason) turn.stopReason = result.stopReason
      if (result?.usage) {
        turn.usage = result.usage
        const { inputTokens, outputTokens } = result.usage
        status.tokens = {
          input:
            typeof inputTokens === "number" && Number.isInteger(inputTokens)
              ? inputTokens
              : status.tokens.input,
          output:
            typeof outputTokens === "number" && Number.isInteger(outputTokens)
              ? outputTokens
              : status.tokens.output,
        }
      }
    }
    if (turn.inFlight.size) return undefined
    const outcome = turn.outcome()
    turn = undefined
    return outcome
  })

  const rpc = Effect.fnUntraced(function* (method: string, params: object, prefix = "") {
    const id = yield* request(method, params)
    const deadline = (yield* seconds) + HANDSHAKE_TIMEOUT
    while (true) {
      const remaining = deadline - (yield* seconds)
      if (remaining <= 0) return yield* runnerFailure(`${prefix}${method} timeout`)
      const next = yield* Effect.timeoutOption(Queue.take(connection.inbound), remaining * 1000)
      if (Option.isNone(next)) return yield* runnerFailure(`${prefix}${method} timeout`)
      const item = next.value
      yield* receive(item)
      if (item._tag === "eof") return yield* runnerFailure(`${prefix}devin exited`)
      const msg = item.message
      if (msg.method !== undefined || msg.id !== id) continue
      if (msg.error) return yield* runnerFailure(prefix + (msg.error.message || "JSON-RPC error"))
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
  if (sessionId === null) return yield* runnerFailure("session handshake missing sessionId")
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
    if (error) return yield* runnerFailure(error)
    gateArmed = true
  })
  yield* configure(status.effort, true)
  yield* rpc("session/set_mode", { sessionId, modeId: status.access === "read" ? "plan" : "bypass" })
  yield* context.persist

  const prompt = Effect.fnUntraced(function* (text: string, first: boolean) {
    const prefix = first ? headlessPreamble(status, NO_SUBAGENT_LINE) : ""
    const id = yield* request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: prefix + text }],
    })
    turn?.inFlight.add(id)
  })

  const failGate = Effect.fnUntraced(function* () {
    const error = gateError
    if (error === undefined) return
    if (turn) yield* Effect.ignore(send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }))
    return yield* runnerFailure(error)
  })

  const session: Session = {
    pid: connection.pid,
    start: (text) =>
      Effect.suspend(() => {
        turn = new Turn()
        return prompt(text, true)
      }),
    steer: (text) => prompt(text, false),
    cancel: Effect.asVoid(send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } })),
    setEffort: (effort: Effort) => configure(effort, false),
    pump: Effect.fnUntraced(function* (timeoutMs: number) {
      let activity = false
      let next =
        timeoutMs > 0
          ? yield* Effect.timeoutOption(Queue.take(connection.inbound), timeoutMs)
          : yield* Queue.poll(connection.inbound)
      // Stop at a finished turn so later messages count toward the next one.
      while (Option.isSome(next)) {
        activity ||= next.value._tag === "message"
        const outcome = yield* receive(next.value)
        yield* failGate()
        if (outcome) return { activity: true, outcome } satisfies Pumped
        next = yield* Queue.poll(connection.inbound)
      }
      return { activity } satisfies Pumped
    }),
    exited: () => {
      const code = connection.exitCode()
      return code !== undefined || eof ? `devin exited (${code ?? -1})` : undefined
    },
    kill: connection.kill,
  }
  return session
})
