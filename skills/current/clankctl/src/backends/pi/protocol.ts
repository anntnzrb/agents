// Pi RPC boundary: records decoded once from the wire or events.jsonl, plus the event projections
// and replays that `tail`, `inspect`, `watch`, and the reaper read from the log.
import { Option, Schema } from "effect"

import type { ActiveTurnInfo, EventRecord, ToolInfo } from "../../domain/records.ts"
import { stripPreamble } from "../types.ts"

const optional = <S extends Schema.Constraint>(schema: S) => Schema.optionalKey(schema)

/** Any record Pi writes or reads in RPC mode; fields beyond `type` vary by record. */
export const PiRecord = Schema.Record(Schema.String, Schema.Unknown)
export type PiRecord = typeof PiRecord.Type

export const decodePiRecord = (line: string): PiRecord | undefined =>
  Option.getOrUndefined(Schema.decodeOption(Schema.fromJsonString(PiRecord))(line))
export const encodePiRecord = (record: PiRecord): string => JSON.stringify(record)

export const EventLogEntry = Schema.Struct({ ts: Schema.Finite, dir: Schema.String, msg: PiRecord })
export type EventLogEntry = typeof EventLogEntry.Type
const EventLogJson = Schema.fromJsonString(EventLogEntry)
export const encodeEventLogEntry = Schema.encodeSync(EventLogJson)
const decodeEventLogEntry = (line: string): EventLogEntry | undefined =>
  Option.getOrUndefined(Schema.decodeOption(EventLogJson)(line))

const decodeWith =
  <S extends Schema.Decoder<unknown>>(schema: S) =>
  (value: unknown): S["Type"] | undefined =>
    Option.getOrUndefined(Schema.decodeUnknownOption(schema)(value))

export const Response = decodeWith(
  Schema.Struct({
    type: Schema.Literal("response"),
    id: optional(Schema.String),
    command: Schema.String,
    success: Schema.Boolean,
    error: optional(Schema.String),
    data: optional(Schema.Unknown),
  }),
)

const ContentBlock = Schema.Struct({ type: Schema.String, text: optional(Schema.String) })
const Cost = Schema.Struct({ total: optional(Schema.Finite) })
export const PiUsage = Schema.Struct({
  input: optional(Schema.Finite),
  output: optional(Schema.Finite),
  cacheRead: optional(Schema.Finite),
  cacheWrite: optional(Schema.Finite),
  totalTokens: optional(Schema.Finite),
  cost: optional(Cost),
})
export type PiUsage = typeof PiUsage.Type

export const AssistantMessage = decodeWith(
  Schema.Struct({
    role: Schema.Literal("assistant"),
    content: Schema.Array(ContentBlock),
    provider: optional(Schema.String),
    model: optional(Schema.String),
    usage: optional(PiUsage),
    stopReason: optional(Schema.String),
    errorMessage: optional(Schema.String),
  }),
)

export const MessageEnd = decodeWith(
  Schema.Struct({ type: Schema.Literal("message_end"), message: Schema.Unknown }),
)
export const ToolStart = decodeWith(
  Schema.Struct({
    type: Schema.Literal("tool_execution_start"),
    toolCallId: Schema.String,
    toolName: Schema.String,
    args: optional(Schema.Unknown),
  }),
)
export const ToolEnd = decodeWith(
  Schema.Struct({
    type: Schema.Literal("tool_execution_end"),
    toolCallId: Schema.String,
    toolName: Schema.String,
    isError: optional(Schema.Boolean),
  }),
)
export const Settled = decodeWith(
  Schema.Struct({ type: Schema.Literal("agent_settled"), aborted: Schema.Boolean }),
)
export const TextDelta = decodeWith(
  Schema.Struct({
    type: Schema.Literal("message_update"),
    assistantMessageEvent: Schema.Struct({ type: Schema.Literal("text_delta"), delta: Schema.String }),
  }),
)
export const UiRequest = decodeWith(
  Schema.Struct({ type: Schema.Literal("extension_ui_request"), id: Schema.String, method: Schema.String }),
)
export const Command = decodeWith(
  Schema.Struct({ type: Schema.String, id: optional(Schema.String), message: optional(Schema.String) }),
)
export const RetryEnd = decodeWith(
  Schema.Struct({
    type: Schema.Literal("auto_retry_end"),
    success: Schema.Boolean,
    finalError: optional(Schema.String),
  }),
)

/** Dialog methods block Pi until answered; fire-and-forget methods need no reply. */
export const DIALOG_METHODS: ReadonlySet<string> = new Set(["select", "confirm", "input", "editor"])

/** One-line summary of a tool call for `last_tool` and watch. */
export const toolSummary = (name: string, args: unknown): string => {
  if (typeof args !== "object" || args === null) return name
  const record = args as Record<string, unknown>
  const detail = [record["command"], record["path"], record["pattern"], record["file_path"]].find(
    (value) => typeof value === "string",
  )
  if (typeof detail !== "string") return name
  const line = detail.split("\n")[0] ?? ""
  return `${name} ${line.length > 80 ? `${line.slice(0, 77)}...` : line}`
}

export const assistantText = (message: NonNullable<ReturnType<typeof AssistantMessage>>): string =>
  message.content.flatMap((block) => (block.type === "text" && block.text ? [block.text] : [])).join("")

const isPrompt = (record: PiRecord) =>
  (record["type"] === "prompt" || record["type"] === "steer") && typeof record["message"] === "string"

/** Project one raw event-log line into a compact stdout event. */
export const projection = (line: string): EventRecord | undefined => {
  const entry = decodeEventLogEntry(line)
  if (entry === undefined) return undefined
  const record = entry.msg
  const type = typeof record["type"] === "string" ? record["type"] : null
  if (entry.dir === "out") {
    const command = Command(record)
    return { type: "event", ts: entry.ts, kind: type, text: command?.message ?? null }
  }
  const delta = TextDelta(record)
  if (delta)
    return { type: "event", ts: entry.ts, kind: "text_delta", text: delta.assistantMessageEvent.delta }
  if (type === "message_update" || type === "tool_execution_update" || type === "message_start")
    return undefined
  const tool = ToolStart(record)
  if (tool) return { type: "event", ts: entry.ts, kind: type, text: toolSummary(tool.toolName, tool.args) }
  const response = Response(record)
  if (response)
    return { type: "event", ts: entry.ts, kind: `response:${response.command}`, text: response.error ?? null }
  return { type: "event", ts: entry.ts, kind: type, text: null }
}

const entries = (lines: ReadonlyArray<string>) =>
  lines.flatMap((line) => {
    const entry = decodeEventLogEntry(line)
    return entry === undefined ? [] : [entry]
  })

/** Replay events to reconstruct the currently active turn. */
export const inspectActiveTurn = (lines: ReadonlyArray<string>): ActiveTurnInfo | null => {
  let open = false
  let startedAt: number | null = null
  let prompts: string[] = []
  let text: string[] = []
  let tools = new Map<string, ToolInfo>()
  for (const entry of entries(lines)) {
    const record = entry.msg
    if (entry.dir === "out" && isPrompt(record)) {
      const message = stripPreamble(String(record["message"]))
      if (!open && record["type"] === "prompt") {
        open = true
        startedAt = entry.ts
        prompts = []
        text = []
        tools = new Map()
      }
      prompts.push(message)
      continue
    }
    if (entry.dir !== "in" || !open) continue
    if (Settled(record)) {
      open = false
      continue
    }
    const delta = TextDelta(record)
    if (delta) text.push(delta.assistantMessageEvent.delta)
    const start = ToolStart(record)
    if (start)
      tools.set(start.toolCallId, { title: toolSummary(start.toolName, start.args), status: "in_progress" })
    const end = ToolEnd(record)
    const tool = end && tools.get(end.toolCallId)
    if (end && tool) tools.set(end.toolCallId, { ...tool, status: end.isError ? "failed" : "completed" })
  }
  if (!open) return null
  return { started_at: startedAt, prompts, text_so_far: text.join(""), tools: [...tools.values()] }
}

/** List tool summaries observed in a worker event log. */
export const toolEvents = (lines: ReadonlyArray<string>): Array<string> =>
  entries(lines).flatMap((entry) => {
    const start = entry.dir === "in" ? ToolStart(entry.msg) : undefined
    return start ? [toolSummary(start.toolName, start.args)] : []
  })

/** Prompts of a turn that never settled, recovered from raw events.jsonl lines. */
export const unfinishedPrompts = (lines: ReadonlyArray<string>): Array<string> => {
  let prompts: string[] = []
  for (const entry of entries(lines)) {
    if (entry.dir === "out" && isPrompt(entry.msg)) prompts.push(stripPreamble(String(entry.msg["message"])))
    else if (entry.dir === "in" && Settled(entry.msg)) prompts = []
  }
  return prompts
}
