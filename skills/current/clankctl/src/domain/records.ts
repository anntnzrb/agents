import { Effect, Option, Schema } from "effect"

import { BACKENDS, EFFORTS, MODEL_PATTERN } from "./constants.ts"

const NullableString = Schema.NullOr(Schema.String)
const NullableNumber = Schema.NullOr(Schema.Finite)
const NullableInt = Schema.NullOr(Schema.Int)

export const JsonScalar = Schema.Union([
  Schema.String,
  Schema.Int,
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
])
export type JsonScalar = typeof JsonScalar.Type
export const Usage = Schema.Record(Schema.String, JsonScalar)
export type Usage = typeof Usage.Type

export const ModelConfig = Schema.Struct({
  model: NullableString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  thought_level: NullableString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  speed: NullableString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
}).annotate({ description: "Model configuration the backend reported for the session." })
export type ModelConfig = typeof ModelConfig.Type

export const OwnerInfo = Schema.Struct({
  pid: Schema.Int,
  start: Schema.String,
  name: Schema.String,
}).annotate({ description: "Process identity of the harness that owns a worker." })
export type OwnerInfo = typeof OwnerInfo.Type

export const AgentProcess = Schema.Struct({
  pid: Schema.Int,
  start: Schema.String,
}).annotate({ description: "Process identity of the backend agent child." })
export type AgentProcess = typeof AgentProcess.Type

export const SubagentInfo = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  model: Schema.String,
  state: Schema.String,
}).annotate({ description: "Observed backend subagent lifecycle state." })
export type SubagentInfo = typeof SubagentInfo.Type

export const TokenCounts = Schema.Struct({
  input: Schema.Int.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  output: Schema.Int.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
}).annotate({ description: "Input and output token totals for a worker." })
export type TokenCounts = typeof TokenCounts.Type

const WorkerStatusSchema = Schema.Struct({
  id: Schema.String,
  state: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("pending"))),
  session_id: NullableString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  runner_pid: NullableInt.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  runner_start: NullableString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  turns: Schema.Int.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  last_event_at: NullableNumber.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  last_tool: NullableString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  tokens: TokenCounts.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  stop_reason: NullableString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  error: NullableString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  park_until: NullableNumber.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  model_config: ModelConfig.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  updated_at: Schema.Finite.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  owner: Schema.NullOr(OwnerInfo).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  agent: Schema.NullOr(AgentProcess).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  resume_prompts: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  subagents: Schema.Array(SubagentInfo).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  effort: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("xhigh"))),
  access: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("write"))),
  talk: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("parent"))),
  group: NullableString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  allow_spawn: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  depth: Schema.Int.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
})
export type WorkerStatus = typeof WorkerStatusSchema.Type

const WorkerStatusJson = Schema.fromJsonString(WorkerStatusSchema)
const decodeWorkerStatusOption = Schema.decodeOption(WorkerStatusJson)
const decodeWorkerStatusValue = Schema.decodeUnknownSync(WorkerStatusSchema)

export const makeWorkerStatus = (id: string, overrides: Partial<WorkerStatus> = {}): WorkerStatus => ({
  ...decodeWorkerStatusValue({ id }),
  ...overrides,
})

export const encodeWorkerStatus = (status: WorkerStatus): string =>
  Schema.encodeSync(WorkerStatusJson)(status)

export const decodeWorkerStatus = (text: string, id: string): WorkerStatus =>
  Option.getOrElse(decodeWorkerStatusOption(text), () => makeWorkerStatus(id))

const WorkerMetaSchema = Schema.Struct({
  id: Schema.String,
  backend: Schema.Literals(BACKENDS),
  effort: Schema.Literals(EFFORTS),
  model: Schema.NullOr(Schema.String.check(Schema.isPattern(MODEL_PATTERN))),
  cwd: Schema.String,
  created_at: Schema.Finite,
  timeout: Schema.Finite,
  idle_timeout: Schema.Finite,
}).annotate({ description: "Immutable launch facts for one worker." })
export type WorkerMeta = typeof WorkerMetaSchema.Type
export const WorkerMeta = WorkerMetaSchema
const WorkerMetaJson = Schema.fromJsonString(WorkerMetaSchema)
export const encodeWorkerMeta = Schema.encodeSync(WorkerMetaJson)
export const decodeWorkerMeta = (text: string): WorkerMeta | undefined =>
  Option.getOrUndefined(Schema.decodeOption(WorkerMetaJson)(text))

export const ThrottleState = Schema.Struct({
  limit: Schema.Int,
  ceiling: Schema.Int,
  last_decrease_at: Schema.Finite,
  last_increase_at: Schema.Finite,
})
export type ThrottleState = typeof ThrottleState.Type
const ThrottleStateJson = Schema.fromJsonString(ThrottleState)
export const encodeThrottleState = Schema.encodeSync(ThrottleStateJson)
export const decodeThrottleState = (text: string): ThrottleState | undefined =>
  Option.getOrUndefined(Schema.decodeOption(ThrottleStateJson)(text))

const throttleFields = {
  limit: Schema.Int,
  ceiling: Schema.Int,
  active: Schema.Int,
}
export const ThrottleInfo = Schema.Struct(throttleFields).annotate({
  description: "Adaptive concurrency state.",
})
export type ThrottleInfo = typeof ThrottleInfo.Type

export const InboxItem = Schema.Struct({
  kind: Schema.String,
  name: Schema.String,
  preview: Schema.String,
}).annotate({ description: "Pending inbox item shown by inspect." })
export type InboxItem = typeof InboxItem.Type

export const ToolInfo = Schema.Struct({
  title: Schema.String,
  status: Schema.String,
}).annotate({ description: "Observed tool in the active turn." })
export type ToolInfo = typeof ToolInfo.Type

export const ActiveTurnInfo = Schema.Struct({
  started_at: NullableNumber,
  prompts: Schema.Array(Schema.String),
  text_so_far: Schema.String,
  tools: Schema.Array(ToolInfo),
}).annotate({ description: "Inspection view of the currently running turn." })
export type ActiveTurnInfo = typeof ActiveTurnInfo.Type

export const EffortStats = Schema.Struct({
  workers: Schema.Int,
  turns: Schema.Int,
  input_tokens: Schema.Int,
  output_tokens: Schema.Int,
}).annotate({ description: "Usage aggregate for one effort level." })
export type EffortStats = typeof EffortStats.Type

export const ConfigOptionInfo = Schema.Struct({
  current: NullableString,
  values: Schema.Array(Schema.String),
}).annotate({ description: "Current and allowed values of one backend config option." })
export type ConfigOptionInfo = typeof ConfigOptionInfo.Type

export const GateInfo = Schema.Struct({
  ok: Schema.Boolean,
  error: NullableString,
}).annotate({ description: "Model gate outcome reported by doctor." })
export type GateInfo = typeof GateInfo.Type

const turnFields = {
  turn: Schema.Int,
  prompt: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  text: Schema.String,
  transcript: Schema.optionalKey(Schema.String),
  stop_reason: NullableString,
  error: NullableString,
  usage: Schema.NullOr(Usage),
  started_at: Schema.Finite,
  finished_at: Schema.Finite,
}
export const TurnData = Schema.Struct(turnFields).annotate({
  description: "Finished turn record stored in turns.jsonl.",
})
export type TurnData = typeof TurnData.Type
const TurnDataJson = Schema.fromJsonString(TurnData)
export const encodeTurn = Schema.encodeSync(TurnDataJson)
export const decodeTurn = (text: string): TurnData | undefined =>
  Option.getOrUndefined(Schema.decodeOption(TurnDataJson)(text))

const envelopeFields = {
  id: Schema.String,
  from: Schema.String,
  to: Schema.String,
  body: Schema.String,
  ts: Schema.Finite,
  reply_to: NullableString,
  broadcast: Schema.Boolean,
  outcome: Schema.String,
}
export const MessageEnvelope = Schema.Struct(envelopeFields).annotate({
  description: "Persisted leg of one worker message.",
})
export type MessageEnvelope = typeof MessageEnvelope.Type
const MessageEnvelopeJson = Schema.fromJsonString(MessageEnvelope)
export const encodeMessageEnvelope = Schema.encodeSync(MessageEnvelopeJson)
export const decodeMessageEnvelope = (text: string): MessageEnvelope | undefined =>
  Option.getOrUndefined(Schema.decodeOption(MessageEnvelopeJson)(text))

// Stdout records. Every record carries a literal `type` tag; optional keys mirror fields that a
// command may leave out of its output.

export const EventRecord = Schema.Struct({
  type: Schema.tag("event"),
  ts: Schema.optionalKey(Schema.Finite),
  id: Schema.optionalKey(Schema.String),
  event: Schema.optionalKey(Schema.String),
  from: Schema.optionalKey(Schema.String),
  to: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  stop_reason: Schema.optionalKey(NullableString),
  error: Schema.optionalKey(NullableString),
  tokens: Schema.optionalKey(Schema.NullOr(Usage)),
  idle_for: Schema.optionalKey(NullableNumber),
  preview: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(NullableString),
  text: Schema.optionalKey(NullableString),
}).annotate({ description: "Stdout event record emitted by tail and watch." })
export type EventRecord = typeof EventRecord.Type

export const WorkerRecord = Schema.Struct({
  type: Schema.tag("worker"),
  id: Schema.String,
  backend: Schema.Literals(BACKENDS),
  effort: Schema.String,
  model: NullableString,
  dir: Schema.String,
}).annotate({ description: "Stdout record for one launched worker." })
export type WorkerRecord = typeof WorkerRecord.Type

export const ThrottleRecord = Schema.Struct({
  type: Schema.tag("throttle"),
  ...throttleFields,
}).annotate({ description: "Stdout record describing adaptive concurrency." })

const statusFields = {
  id: Schema.String,
  state: Schema.optionalKey(Schema.String),
  backend: Schema.optionalKey(Schema.Literals(BACKENDS)),
  session_id: Schema.optionalKey(NullableString),
  runner_pid: Schema.optionalKey(NullableInt),
  runner_start: Schema.optionalKey(NullableString),
  turns: Schema.optionalKey(Schema.Int),
  last_event_at: Schema.optionalKey(NullableNumber),
  last_tool: Schema.optionalKey(NullableString),
  tokens: Schema.optionalKey(TokenCounts),
  stop_reason: Schema.optionalKey(NullableString),
  error: Schema.optionalKey(NullableString),
  park_until: Schema.optionalKey(NullableNumber),
  model_config: Schema.optionalKey(ModelConfig),
  effort: Schema.optionalKey(Schema.String),
  cwd: Schema.optionalKey(Schema.String),
  age: Schema.optionalKey(Schema.Finite),
  idle_for: Schema.optionalKey(NullableNumber),
  updated_at: Schema.optionalKey(Schema.Finite),
  owner: Schema.optionalKey(Schema.NullOr(OwnerInfo)),
  agent: Schema.optionalKey(Schema.NullOr(AgentProcess)),
  pending_prompts: Schema.optionalKey(Schema.Int),
  subagents: Schema.optionalKey(Schema.Array(SubagentInfo)),
  access: Schema.optionalKey(Schema.String),
  talk: Schema.optionalKey(Schema.String),
  group: Schema.optionalKey(NullableString),
  allow_spawn: Schema.optionalKey(Schema.Boolean),
  depth: Schema.optionalKey(Schema.Int),
}

export const StatusRecord = Schema.Struct({
  type: Schema.tag("status"),
  ...statusFields,
}).annotate({ description: "Stdout record describing one worker." })
export type StatusRecord = typeof StatusRecord.Type

export const InspectRecord = Schema.Struct({
  type: Schema.tag("inspect"),
  ...statusFields,
  meta: Schema.optionalKey(WorkerMeta),
  queued: Schema.optionalKey(Schema.Array(InboxItem)),
  turn: Schema.optionalKey(Schema.NullOr(ActiveTurnInfo)),
  last_turn: Schema.optionalKey(Schema.NullOr(TurnData)),
  recent: Schema.optionalKey(Schema.Array(EventRecord)),
}).annotate({ description: "Stdout record for deep worker inspection." })
export type InspectRecord = typeof InspectRecord.Type

export const DeliveryRecord = Schema.Struct({
  type: Schema.tag("delivery"),
  id: Schema.String,
  outcome: Schema.optionalKey(Schema.String),
  requested: Schema.optionalKey(Schema.String),
  effort: Schema.optionalKey(Schema.String),
}).annotate({ description: "Acknowledgement for a control or message command." })

export const RemovedRecord = Schema.Struct({
  type: Schema.tag("removed"),
  id: Schema.String,
}).annotate({ description: "Acknowledgement for one removed worker state directory." })

export const WaitRecord = Schema.Struct({
  type: Schema.tag("wait"),
  condition_met: Schema.Boolean,
  timed_out: Schema.Boolean,
  ids: Schema.Array(Schema.String),
}).annotate({ description: "Final stdout record for wait." })

export const TurnRecord = Schema.Struct({
  type: Schema.tag("turn"),
  ...turnFields,
}).annotate({ description: "Stdout record for result --json." })

export const MessageRecord = Schema.Struct({
  type: Schema.tag("message"),
  ...envelopeFields,
}).annotate({ description: "Stdout record for one message envelope leg." })

export const StatsRecord = Schema.Struct({
  type: Schema.tag("stats"),
  workers: Schema.Int,
  turns: Schema.Int,
  input_tokens: Schema.Int,
  output_tokens: Schema.Int,
  cached_tokens: Schema.Int,
  subagents: Schema.Int,
  by_effort: Schema.Record(Schema.String, EffortStats),
  by_state: Schema.Record(Schema.String, Schema.Int),
  throttle: ThrottleInfo,
}).annotate({ description: "Stdout record for aggregate usage." })

export const DoctorRecord = Schema.Struct({
  type: Schema.tag("doctor"),
  backend: Schema.Literals(BACKENDS),
  version: Schema.String,
  path: NullableString,
  auth_ok: Schema.Boolean,
  config_options: Schema.Record(Schema.String, ConfigOptionInfo),
  gate: GateInfo,
  efforts: Schema.Array(Schema.String),
  home: Schema.String,
  max_active: Schema.Int,
}).annotate({ description: "Stdout record describing one backend's live setup." })

export const ErrorRecord = Schema.Struct({
  type: Schema.tag("error"),
  code: Schema.String,
  message: Schema.String,
  id: Schema.optionalKey(Schema.String),
}).annotate({ description: "Machine-readable terminal error record." })

export const SchemaRecord = Schema.Struct({
  type: Schema.tag("schema"),
  version: Schema.Int,
  records: Schema.Record(Schema.String, Schema.Unknown),
}).annotate({ description: "Stdout record containing JSON Schemas for output records." })

export const OUTPUT_RECORDS = {
  worker: WorkerRecord,
  status: StatusRecord,
  inspect: InspectRecord,
  delivery: DeliveryRecord,
  removed: RemovedRecord,
  wait: WaitRecord,
  event: EventRecord,
  message: MessageRecord,
  stats: StatsRecord,
  doctor: DoctorRecord,
  error: ErrorRecord,
  turn: TurnRecord,
  throttle: ThrottleRecord,
  schema: SchemaRecord,
} as const
