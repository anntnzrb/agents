// Pi RPC session: `pi --mode rpc` with one persisted session per worker, so a respawned runner reloads it.
import { randomBytes } from "node:crypto"
import { join } from "node:path"

import { Clock, Effect, Option, Queue } from "effect"

import { type AgentConnection, type Inbound, openAgent } from "../../agent-process.ts"
import { type Effort, HANDSHAKE_TIMEOUT } from "../../domain/constants.ts"
import type { Usage } from "../../domain/records.ts"
import { appendLine } from "../../store.ts"
import { headlessPreamble, type OpenContext, type Pumped, runnerFailure, type Session } from "../types.ts"
import {
  AssistantMessage,
  assistantText,
  decodePiRecord,
  DIALOG_METHODS,
  encodeEventLogEntry,
  encodePiRecord,
  MessageEnd,
  type PiRecord,
  type PiUsage,
  Response,
  RetryEnd,
  Settled,
  ToolStart,
  toolSummary,
  UiRequest,
} from "./protocol.ts"

const seconds = Effect.map(Clock.currentTimeMillis, (ms) => ms / 1000)

/** Harness context Pi exports to its child shells; a worker must not inherit the parent's values. */
const STRIPPED_ENV = ["PI_SESSION_ID", "PI_SESSION_FILE", "PI_PROVIDER", "PI_MODEL", "PI_REASONING_LEVEL"]

/** Tools a read-only worker loses; the rest of Pi's default selection stays. */
const READ_ONLY_TOOLS = "-edit,-write"

export const piArguments = (
  sessionDir: string,
  sessionId: string,
  model: string | null,
  effort: Effort,
  access: string,
) => [
  "--mode",
  "rpc",
  "--session-dir",
  sessionDir,
  "--session-id",
  sessionId,
  ...(model === null ? [] : ["--model", model]),
  "--thinking",
  effort,
  ...(access === "read" ? ["--tools", READ_ONLY_TOOLS] : []),
]

class Turn {
  text = ""
  transcript: string[] = []
  stopReason: string | null = null
  error: string | null = null
  readonly usage = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cacheWriteTokens: 0, cost: 0 }

  addUsage(usage: PiUsage | undefined) {
    if (!usage) return
    this.usage.inputTokens += usage.input ?? 0
    this.usage.outputTokens += usage.output ?? 0
    this.usage.cachedReadTokens += usage.cacheRead ?? 0
    this.usage.cacheWriteTokens += usage.cacheWrite ?? 0
    this.usage.cost += usage.cost?.total ?? 0
  }
}

export const openPi = Effect.fnUntraced(function* (context: OpenContext) {
  const { dir, meta, status } = context
  status.session_id ??= `clankctl-${randomBytes(6).toString("hex")}`
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env))
    if (value !== undefined && !STRIPPED_ENV.includes(key)) env[key] = value
  Object.assign(env, context.env)
  const connection: AgentConnection<PiRecord> = yield* openAgent({
    command: [
      ...context.command,
      ...piArguments(
        join(dir, "session"),
        status.session_id,
        meta.model,
        status.effort as Effort,
        status.access,
      ),
    ],
    decode: decodePiRecord,
    encode: encodePiRecord,
    cwd: meta.cwd,
    stderr: context.stderr,
    logSkipped: true,
    env,
  }).pipe(Effect.mapError((error) => runnerFailure(`cannot start pi: ${error.message}`)))

  let nextId = 1
  let eof = false
  let turn: Turn | undefined
  let promptId: string | undefined

  const log = (direction: string, msg: PiRecord, ts: number) =>
    appendLine(join(dir, "events.jsonl"), encodeEventLogEntry({ dir: direction, msg, ts }))
  const send = Effect.fnUntraced(function* (msg: PiRecord) {
    if (!(yield* connection.send(msg))) return yield* runnerFailure("pi write failed")
    log("out", msg, yield* seconds)
  })
  const command = Effect.fnUntraced(function* (msg: PiRecord) {
    const id = `c${nextId++}`
    yield* send({ ...msg, id })
    return id
  })

  const finishTurn = () => {
    const current = turn
    turn = undefined
    promptId = undefined
    if (!current) return undefined
    status.tokens = {
      input: status.tokens.input + current.usage.inputTokens,
      output: status.tokens.output + current.usage.outputTokens,
    }
    return {
      text: current.text,
      transcript: current.transcript.join("\n\n"),
      usage: { ...current.usage } satisfies Usage,
      stopReason: current.stopReason,
      error: current.error,
    }
  }

  // Returns the finished outcome when this record completed the turn.
  const receive = Effect.fnUntraced(function* (item: Inbound<PiRecord>) {
    if (item._tag === "eof") {
      eof = true
      return undefined
    }
    const record = item.message
    if (record["type"] !== "message_update" && record["type"] !== "tool_execution_update")
      log("in", record, yield* seconds)
    const ui = UiRequest(record)
    // A headless worker has nobody to answer dialogs; dismiss them so Pi never blocks.
    if (ui && DIALOG_METHODS.has(ui.method))
      yield* send({ type: "extension_ui_response", id: ui.id, cancelled: true })
    const tool = ToolStart(record)
    if (tool) status.last_tool = toolSummary(tool.toolName, tool.args)
    const ended = MessageEnd(record)
    const assistant = ended && AssistantMessage(ended.message)
    if (assistant && turn) {
      turn.addUsage(assistant.usage)
      const text = assistantText(assistant)
      if (text) {
        turn.text = text
        turn.transcript.push(text)
      }
      turn.stopReason = assistant.stopReason ?? turn.stopReason
      if (assistant.stopReason === "error") turn.error = assistant.errorMessage ?? "pi turn failed"
      else if (assistant.stopReason !== "aborted") turn.error = null
    }
    const retry = RetryEnd(record)
    if (retry && !retry.success && turn) turn.error = retry.finalError ?? "pi retries exhausted"
    const response = Response(record)
    if (response && response.id === promptId && turn) {
      if (!response.success) {
        turn.error = response.error ?? "pi rejected the prompt"
        return finishTurn()
      }
      if (Reflect.get(Object(response.data), "disposition") === "handled") return finishTurn()
    }
    const settled = Settled(record)
    if (settled && turn) {
      if (settled.aborted) turn.stopReason = "cancelled"
      return finishTurn()
    }
    return undefined
  })

  const rpc = Effect.fnUntraced(function* (msg: PiRecord) {
    const id = yield* command(msg)
    const deadline = (yield* seconds) + HANDSHAKE_TIMEOUT
    while (true) {
      const remaining = deadline - (yield* seconds)
      const next = yield* Effect.timeoutOption(Queue.take(connection.inbound), Math.max(0, remaining) * 1000)
      if (Option.isNone(next)) return yield* runnerFailure(`pi ${String(msg["type"])} timeout`)
      yield* receive(next.value)
      if (next.value._tag === "eof") return yield* runnerFailure("pi exited during handshake")
      const response = Response(next.value.message)
      if (response?.id !== id) continue
      if (!response.success)
        return yield* runnerFailure(`pi ${response.command}: ${response.error ?? "failed"}`)
      return response.data
    }
  })

  const state = Object(yield* rpc({ type: "get_state" }))
  const model = Object(Reflect.get(state, "model"))
  const provider = Reflect.get(model, "provider")
  const id = Reflect.get(model, "id")
  if (typeof id !== "string")
    return yield* runnerFailure("pi has no model configured; pass --model provider/id")
  status.model_config = {
    model: typeof provider === "string" ? `${provider}/${id}` : id,
    thought_level: typeof state.thinkingLevel === "string" ? state.thinkingLevel : null,
    speed: null,
  }
  yield* context.persist

  const session: Session = {
    pid: connection.pid,
    start: (text) =>
      Effect.gen(function* () {
        turn = new Turn()
        promptId = yield* command({ type: "prompt", message: headlessPreamble(status) + text })
      }),
    steer: (text) => Effect.asVoid(command({ type: "steer", message: text })),
    cancel: Effect.asVoid(command({ type: "abort" })),
    setEffort: (effort) =>
      Effect.gen(function* () {
        yield* rpc({ type: "set_thinking_level", level: effort })
        const current = Object(yield* rpc({ type: "get_state" }))
        status.model_config = {
          ...status.model_config,
          thought_level: typeof current.thinkingLevel === "string" ? current.thinkingLevel : effort,
        }
      }),
    pump: Effect.fnUntraced(function* (timeoutMs: number) {
      let activity = false
      let next =
        timeoutMs > 0
          ? yield* Effect.timeoutOption(Queue.take(connection.inbound), timeoutMs)
          : yield* Queue.poll(connection.inbound)
      while (Option.isSome(next)) {
        activity ||= next.value._tag === "message"
        const outcome = yield* receive(next.value)
        if (outcome) return { activity: true, outcome } satisfies Pumped
        next = yield* Queue.poll(connection.inbound)
      }
      return { activity } satisfies Pumped
    }),
    exited: () => {
      const code = connection.exitCode()
      return code !== undefined || eof ? `pi exited (${code ?? -1})` : undefined
    },
    kill: connection.kill,
  }
  return session
})
