import { Option, Schema } from "effect";
import type { Message } from "@earendil-works/pi-ai";
import {
  dropInvalidDecoding,
  LenientFinite,
  LenientString,
  LenientUnknownRecord,
} from "../_shared/schema-utils.js";

export type ChildEvent =
  | { type: "agent_start" }
  | { type: "agent_end" }
  | {
      type: "tool_execution_start";
      toolName: string;
      args: Record<string, unknown>;
    }
  | { type: "tool_execution_end" }
  | { type: "message_end"; message: Message };

const ToolCallPartSchema = Schema.Struct({
  type: Schema.Literal("toolCall"),
});
const isToolCallPart = Schema.is(ToolCallPartSchema);

const CostWithTotalSchema = Schema.Struct({
  total: Schema.Finite,
});
const isCostWithTotal = Schema.is(CostWithTotalSchema);

const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown);

const MessageContentPartSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String,
    text: Schema.optionalKey(Schema.String),
  }),
  [UnknownRecordSchema],
);

const MessageCostObjectSchema = Schema.StructWithRest(
  Schema.Struct({
    total: Schema.optionalKey(Schema.Union([Schema.Finite, Schema.String])),
  }),
  [UnknownRecordSchema],
);
const MessageCostSchema = Schema.Union([
  Schema.Finite,
  MessageCostObjectSchema,
  Schema.String,
]);
const LenientMessageCost = MessageCostSchema.pipe(
  Schema.catchDecoding(() => dropInvalidDecoding),
);

const MessageUsageSchema = Schema.StructWithRest(
  Schema.Struct({
    input: Schema.optionalKey(LenientFinite),
    output: Schema.optionalKey(LenientFinite),
    inputTokens: Schema.optionalKey(LenientFinite),
    outputTokens: Schema.optionalKey(LenientFinite),
    cacheRead: Schema.optionalKey(LenientFinite),
    cacheWrite: Schema.optionalKey(LenientFinite),
    totalTokens: Schema.optionalKey(LenientFinite),
    cost: Schema.optionalKey(LenientMessageCost),
  }),
  [UnknownRecordSchema],
);
const LenientMessageUsage = MessageUsageSchema.pipe(
  Schema.catchDecoding(() => dropInvalidDecoding),
);

const ChildMessageSchema = Schema.StructWithRest(
  Schema.Struct({
    role: Schema.String,
    content: Schema.mutable(Schema.Array(MessageContentPartSchema)),
    usage: Schema.optionalKey(LenientMessageUsage),
    model: Schema.optionalKey(LenientString),
    stopReason: Schema.optionalKey(LenientString),
    errorMessage: Schema.optionalKey(LenientString),
    timestamp: Schema.optionalKey(LenientFinite),
  }),
  [UnknownRecordSchema],
);

const ChildEventEnvelopeSchema = Schema.Struct({
  type: Schema.String,
});
const isChildEventEnvelope = Schema.is(ChildEventEnvelopeSchema);

const ToolExecutionStartEventSchema = Schema.Struct({
  type: Schema.Literal("tool_execution_start"),
  toolName: Schema.optionalKey(LenientString),
  args: Schema.optionalKey(LenientUnknownRecord),
});
const decodeToolExecutionStartEvent = Schema.decodeUnknownOption(
  ToolExecutionStartEventSchema,
);

const MessageEndEventSchema = Schema.Struct({
  type: Schema.Literal("message_end"),
  message: ChildMessageSchema,
});
const decodeMessageEndEvent = Schema.decodeUnknownOption(MessageEndEventSchema);

export const messageHasToolCall = (message: Message): boolean =>
  Array.isArray(message.content) && message.content.some(isToolCallPart);

export const getCostTotal = (value: unknown): number => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return isCostWithTotal(value) ? value.total : 0;
};

export const parseChildEvent = (line: string): ChildEvent | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }

  if (!isChildEventEnvelope(parsed)) return null;

  switch (parsed.type) {
    case "agent_start":
      return { type: "agent_start" };
    case "agent_end":
      return { type: "agent_end" };
    case "tool_execution_start": {
      const event = Option.getOrUndefined(
        decodeToolExecutionStartEvent(parsed),
      );
      if (!event) return null;
      return {
        type: "tool_execution_start",
        toolName: event.toolName ?? "tool",
        args: event.args ?? {},
      };
    }
    case "tool_execution_end":
      return { type: "tool_execution_end" };
    case "message_end": {
      const event = Option.getOrUndefined(decodeMessageEndEvent(parsed));
      return event ? { type: "message_end", message: event.message } : null;
    }
    default:
      return null;
  }
};
