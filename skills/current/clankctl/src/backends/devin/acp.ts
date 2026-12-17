// Devin ACP boundary: JSON-RPC message shapes decoded once from the wire or events.jsonl, plus the
// event projections and replays that `tail`, `inspect`, `watch`, and the reaper read from the log.
import { Option, Predicate, Schema } from "effect"

import {
  type ActiveTurnInfo,
  type EventRecord,
  JsonScalar,
  type ToolInfo,
  Usage,
} from "../../domain/records.ts"

export const HEADLESS_PREFIX =
  "Headless worker: no human will answer questions. Make reasonable assumptions, " +
  "finish the task, and end with a short report of what you changed and how you " +
  "verified it."
export const NO_SUBAGENT_LINE = "Do not call run_subagent; do the work yourself."
export const initializeParams = {
  protocolVersion: 1,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
}

const NullableString = Schema.NullOr(Schema.String)
const optionalNullable = <S extends Schema.Constraint>(schema: S) => Schema.optionalKey(Schema.NullOr(schema))

export const RpcError = Schema.Struct({
  code: optionalNullable(Schema.Int),
  message: optionalNullable(Schema.String),
})
export type RpcError = typeof RpcError.Type

export const AcpMessage = Schema.Struct({
  jsonrpc: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.Union([Schema.Int, Schema.String, Schema.Null])),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Schema.Unknown),
  result: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.NullOr(RpcError)),
})
export type AcpMessage = typeof AcpMessage.Type

export const EventLogEntry = Schema.Struct({
  ts: Schema.Finite,
  dir: Schema.String,
  msg: AcpMessage,
})
export type EventLogEntry = typeof EventLogEntry.Type

const TextContent = Schema.Struct({
  type: optionalNullable(Schema.String),
  text: optionalNullable(Schema.String),
})

const UpdateMeta = Schema.Struct({
  "cognition.ai/streamingMessageId": optionalNullable(Schema.String),
  "cognition.ai/inferenceToolName": optionalNullable(Schema.String),
  "cognition.ai/subagent_context": optionalNullable(
    Schema.Struct({ parentAgentId: optionalNullable(Schema.String) }),
  ),
  "cognition.ai/subagent_started": optionalNullable(
    Schema.Struct({
      agentId: optionalNullable(Schema.String),
      title: optionalNullable(Schema.String),
      model: optionalNullable(Schema.String),
      task: optionalNullable(Schema.String),
    }),
  ),
  "cognition.ai/subagent_completed": optionalNullable(
    Schema.Struct({
      agentId: optionalNullable(Schema.String),
      success: optionalNullable(Schema.Boolean),
      summary: optionalNullable(Schema.String),
    }),
  ),
})
export type UpdateMeta = typeof UpdateMeta.Type

const ConfigOptionChoice = Schema.Struct({
  value: optionalNullable(Schema.String),
  name: optionalNullable(Schema.String),
})

export const SessionConfigOption = Schema.Struct({
  id: optionalNullable(Schema.String),
  currentValue: optionalNullable(Schema.String),
  options: Schema.optionalKey(Schema.Array(ConfigOptionChoice)),
})
export type SessionConfigOption = typeof SessionConfigOption.Type

export const SessionUpdate = Schema.Struct({
  sessionUpdate: optionalNullable(Schema.String),
  toolCallId: optionalNullable(Schema.String),
  title: optionalNullable(Schema.String),
  kind: optionalNullable(Schema.String),
  status: optionalNullable(Schema.String),
  content: optionalNullable(TextContent),
  configOptions: optionalNullable(Schema.Array(SessionConfigOption)),
  usage: optionalNullable(Usage),
  _meta: optionalNullable(UpdateMeta),
})
export type SessionUpdate = typeof SessionUpdate.Type

const SessionUpdateParams = Schema.Struct({
  sessionId: optionalNullable(Schema.String),
  update: optionalNullable(SessionUpdate),
})

const PermissionOption = Schema.Struct({
  optionId: optionalNullable(Schema.String),
  kind: optionalNullable(Schema.String),
  name: optionalNullable(Schema.String),
})

const PermissionParams = Schema.Struct({
  sessionId: optionalNullable(Schema.String),
  options: Schema.optionalKey(Schema.Array(PermissionOption)),
})

const PromptParams = Schema.Struct({
  sessionId: optionalNullable(Schema.String),
  prompt: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ type: optionalNullable(Schema.String), text: optionalNullable(Schema.String) }),
    ),
  ),
})

const SessionResult = Schema.Struct({
  sessionId: optionalNullable(Schema.String),
  configOptions: optionalNullable(Schema.Array(SessionConfigOption)),
})

export const PromptResult = Schema.Struct({
  stopReason: optionalNullable(Schema.String),
  usage: optionalNullable(Usage),
})
export type PromptResult = typeof PromptResult.Type

const decodeAcpLine = Schema.decodeUnknownOption(Schema.fromJsonString(AcpMessage))
const decodeEventLine = Schema.decodeUnknownOption(Schema.fromJsonString(EventLogEntry))
export const encodeAcpMessage = Schema.encodeSync(Schema.fromJsonString(AcpMessage))
export const encodeEventLogEntry = Schema.encodeSync(Schema.fromJsonString(EventLogEntry))

export const decodeAcpMessage = (line: string): AcpMessage | undefined =>
  Option.getOrUndefined(decodeAcpLine(line))
export const decodeEventLogEntry = (line: string): EventLogEntry | undefined =>
  Option.getOrUndefined(decodeEventLine(line))

const converter =
  <S extends Schema.ConstraintDecoder<unknown>>(schema: S) =>
  (value: unknown): S["Type"] | undefined =>
    Option.getOrUndefined(Schema.decodeUnknownOption(schema)(value))

export const sessionUpdateParams = converter(SessionUpdateParams)
export const permissionParams = converter(PermissionParams)
export const promptParams = converter(PromptParams)
export const sessionResult = converter(SessionResult)
export const promptResult = converter(PromptResult)
const jsonScalarValue = converter(JsonScalar)

export const hasError = (message: AcpMessage): boolean =>
  message.error !== undefined && message.error !== null

export const integerRpcId = (message: AcpMessage): number | undefined =>
  typeof message.id === "number" ? message.id : undefined

export const subagentParent = (update: SessionUpdate): string | undefined =>
  update._meta?.["cognition.ai/subagent_context"]?.parentAgentId ?? undefined

export const isSubagentUpdate = (update: SessionUpdate): boolean => {
  const parent = subagentParent(update)
  return parent !== undefined && parent !== "root"
}

export const toolTitle = (update: SessionUpdate): string | undefined => {
  const title = update.title ?? undefined
  if (title !== undefined && title !== "Tool") return title
  const inferred = update._meta?.["cognition.ai/inferenceToolName"] ?? undefined
  return inferred || title
}

export const sessionUpdateOf = (message: AcpMessage): SessionUpdate | undefined =>
  message.params === undefined ? undefined : (sessionUpdateParams(message.params)?.update ?? undefined)

const updateProjection = (message: AcpMessage): readonly [string | null, string | null] => {
  const params = sessionUpdateParams(message.params === undefined ? null : message.params)
  const update = params?.update ?? undefined
  if (update === undefined) return [null, null]
  const kind = update.sessionUpdate ?? null
  if (kind === "agent_message_chunk") return [kind, update.content?.text ?? null]
  if (kind === "tool_call") return [kind, toolTitle(update) ?? null]
  return [kind, null]
}

const responseProjection = (message: AcpMessage): readonly [string | null, string | null] => {
  if (message.result !== undefined) {
    const result = promptResult(message.result)
    const stopReason = result?.stopReason ?? undefined
    if (stopReason !== undefined) return ["session/prompt", stopReason]
  }
  if (message.error !== undefined && message.error !== null) return ["error", message.error.message ?? null]
  return ["response", null]
}

/** Project one raw event-log line into a compact stdout event. */
export const projection = (line: string): EventRecord | undefined => {
  const entry = decodeEventLogEntry(line)
  if (entry === undefined) return undefined
  const message = entry.msg
  const [kind, text] =
    message.method === "session/update"
      ? updateProjection(message)
      : message.method === undefined
        ? responseProjection(message)
        : [message.method, null]
  if (kind === "agent_thought_chunk" || kind === "usage_update") return undefined
  return { type: "event", ts: entry.ts, kind, text }
}

export const usageInt = (usage: unknown, key: string): number => {
  if (!Predicate.isObject(usage) || Array.isArray(usage)) return 0
  const value: unknown = Reflect.get(usage, key)
  return Number.isInteger(value) && typeof value === "number" ? value : 0
}

export const usageScalars = (usage: Usage): Record<string, JsonScalar> => {
  const output: Record<string, JsonScalar> = {}
  for (const [key, value] of Object.entries(usage)) {
    const scalar = jsonScalarValue(value)
    if (scalar !== undefined) output[key] = scalar
  }
  return output
}

export const configOptions = (value: unknown): ReadonlyArray<SessionConfigOption> | undefined =>
  sessionResult(value)?.configOptions ?? undefined

export const cleanObservedPrompt = (text: string): string => {
  if (!text.startsWith(HEADLESS_PREFIX)) return text
  const rest = text.slice(HEADLESS_PREFIX.length)
  if (rest.startsWith("\nAccess:")) {
    const separator = rest.indexOf("\n\n")
    if (separator !== -1) return rest.slice(separator + 2)
  }
  return rest.replace(/^\n+/, "")
}

// Recovery only needs the envelope and prompt parts, even if other event fields are corrupt.
const recoveryEvent = converter(
  Schema.fromJsonString(
    Schema.Struct({
      dir: Schema.String,
      msg: Schema.Struct({
        id: Schema.Int,
        method: Schema.optionalKey(Schema.Unknown),
        params: Schema.optionalKey(Schema.Unknown),
      }),
    }),
  ),
)
const recoveryPrompt = converter(Schema.Struct({ prompt: Schema.Array(Schema.Unknown) }))
const recoveryPart = converter(Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }))

/** Extract concatenated text parts from raw ACP prompt params, skipping malformed parts. */
const promptTextFromParams = (params: unknown): string | undefined => {
  const parts = recoveryPrompt(params)?.prompt ?? []
  const texts: Array<string> = []
  for (const value of parts) {
    const part = recoveryPart(value)
    if (part) texts.push(part.text)
  }
  return texts.length === 0 ? undefined : texts.join("")
}

/** Reconstruct prompts whose responses never arrived, from raw events.jsonl lines. */
export const unfinishedPromptsFromEvents = (lines: ReadonlyArray<string>): Array<string> => {
  const activeIds = new Map<number, string>()
  let activePrompts: Array<string> = []
  for (const line of lines) {
    const event = recoveryEvent(line)
    if (!event) continue
    const { id, method, params } = event.msg
    if (event.dir === "out" && method === "session/prompt") {
      const text = promptTextFromParams(params)
      if (text !== undefined) {
        const clean = cleanObservedPrompt(text)
        activeIds.set(id, clean)
        activePrompts.push(clean)
      }
      continue
    }
    if (event.dir !== "in" || typeof method === "string") continue
    const text = activeIds.get(id)
    if (text === undefined) continue
    activeIds.delete(id)
    const index = activePrompts.indexOf(text)
    if (index !== -1) activePrompts.splice(index, 1)
    if (activeIds.size === 0) activePrompts = []
  }
  return activePrompts
}

export const typedEventEntries = (lines: ReadonlyArray<string>): Array<EventLogEntry> =>
  lines.flatMap((line) => {
    const entry = decodeEventLogEntry(line)
    return entry === undefined ? [] : [entry]
  })

const promptTextTyped = (params: unknown): string | undefined => {
  const decoded = promptParams(params)
  if (decoded === undefined) return undefined
  const parts = (decoded.prompt ?? []).flatMap((part) =>
    part.type === "text" && part.text !== undefined && part.text !== null ? [part.text] : [],
  )
  return parts.length === 0 ? undefined : parts.join("")
}

interface Replay {
  readonly activeIds: Map<number, string>
  prompts: Array<string>
  textParts: Array<string>
  tools: Map<string, { title: string; status: string }>
  startedAt: number | null
  openTurn: boolean
}

const replayTool = (replay: Replay, update: SessionUpdate): void => {
  if (update.sessionUpdate === "tool_call") {
    const toolId = update.toolCallId ?? `tool-${replay.tools.size}`
    replay.tools.set(toolId, { title: toolTitle(update) ?? "Tool", status: "in_progress" })
    return
  }
  if (update.sessionUpdate !== "tool_call_update") return
  const toolId = update.toolCallId ?? undefined
  const tool = toolId === undefined ? undefined : replay.tools.get(toolId)
  if (tool !== undefined && update.status !== undefined && update.status !== null) tool.status = update.status
}

/** Replay events to reconstruct the currently active turn. */
export const inspectActiveTurn = (lines: ReadonlyArray<string>): ActiveTurnInfo | null => {
  const replay: Replay = {
    activeIds: new Map(),
    prompts: [],
    textParts: [],
    tools: new Map(),
    startedAt: null,
    openTurn: false,
  }
  for (const event of typedEventEntries(lines)) {
    const message = event.msg
    const method = message.method
    if (event.dir === "out" && method === "session/prompt") {
      const requestId = integerRpcId(message)
      const text = message.params === undefined ? undefined : promptTextTyped(message.params)
      if (requestId === undefined || text === undefined) continue
      if (replay.activeIds.size === 0) {
        replay.prompts = []
        replay.textParts = []
        replay.tools = new Map()
        replay.startedAt = event.ts
        replay.openTurn = true
      }
      const clean = cleanObservedPrompt(text)
      replay.activeIds.set(requestId, clean)
      replay.prompts.push(clean)
      continue
    }
    if (event.dir === "in" && method === undefined) {
      const responseId = integerRpcId(message)
      if (responseId === undefined || !replay.activeIds.has(responseId)) continue
      replay.activeIds.delete(responseId)
      if (replay.activeIds.size === 0) replay.openTurn = false
      continue
    }
    if (event.dir !== "in" || method !== "session/update") continue
    const update = sessionUpdateOf(message)
    if (update === undefined || !replay.openTurn || isSubagentUpdate(update)) continue
    if (update.sessionUpdate === "agent_message_chunk") {
      const text = update.content?.text
      if (text !== undefined && text !== null) replay.textParts.push(text)
      continue
    }
    replayTool(replay, update)
  }
  if (!replay.openTurn && replay.activeIds.size === 0) return null
  const tools: Array<ToolInfo> = [...replay.tools.values()].map((tool) => ({ ...tool }))
  return {
    started_at: replay.startedAt,
    prompts: replay.prompts,
    text_so_far: replay.textParts.join(""),
    tools,
  }
}

/** List top-level tool titles observed in a worker event log. */
export const toolEvents = (lines: ReadonlyArray<string>): Array<string> =>
  typedEventEntries(lines).flatMap((event) => {
    if (event.dir !== "in" || event.msg.method !== "session/update") return []
    const update = sessionUpdateOf(event.msg)
    if (update === undefined || update.sessionUpdate !== "tool_call" || isSubagentUpdate(update)) return []
    return [toolTitle(update) ?? "Tool"]
  })

export const nullableString = NullableString
