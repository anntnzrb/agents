import { describe, expect, test } from "bun:test";
import { getCostTotal, parseChildEvent } from "./events.js";
const asLine = (value: unknown): string => JSON.stringify(value);

describe("shard child event parsing", () => {
  test("rejects invalid json and non-object envelopes", () => {
    expect(parseChildEvent("not json")).toBeNull();
    expect(parseChildEvent("null")).toBeNull();
    expect(parseChildEvent("[]")).toBeNull();
    expect(parseChildEvent(asLine({ type: 42 }))).toBeNull();
    expect(parseChildEvent(asLine({ type: "unknown" }))).toBeNull();
  });

  test("parses lifecycle events", () => {
    expect(parseChildEvent(asLine({ type: "agent_start" }))).toEqual({
      type: "agent_start",
    });
    expect(parseChildEvent(asLine({ type: "agent_end" }))).toEqual({
      type: "agent_end",
    });
    expect(
      parseChildEvent(asLine({ type: "tool_execution_end" })),
    ).toEqual({ type: "tool_execution_end" });
  });

  test("keeps tool execution fallback behavior for malformed optional fields", () => {
    expect(
      parseChildEvent(
        asLine({ type: "tool_execution_start", toolName: 42, args: [] }),
      ),
    ).toEqual({ type: "tool_execution_start", toolName: "tool", args: {} });
    expect(
      parseChildEvent(asLine({ type: "tool_execution_start" })),
    ).toEqual({ type: "tool_execution_start", toolName: "tool", args: {} });

    const args = { path: "/tmp/x", nested: { enabled: true } };
    expect(
      parseChildEvent(
        asLine({ type: "tool_execution_start", toolName: "read", args }),
      ),
    ).toEqual({ type: "tool_execution_start", toolName: "read", args });
  });

  test("accepts valid assistant messages without stripping extra fields", () => {
    const message = {
      role: "assistant",
      content: [{ type: "text", text: "done" }],
      usage: {
        input: 10,
        output: 5,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 15,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 },
      },
      model: "model-1",
      stopReason: "stop",
      timestamp: 123,
      api: "anthropic-messages",
      provider: "anthropic",
      custom: { preserved: true },
    };

    const event = parseChildEvent(
      asLine({ type: "message_end", message }),
    );
    expect(event).toEqual({ type: "message_end", message });
  });

  test("accepts bare-number and string cost shapes in messages", () => {
    for (const cost of [0.25, "provider opaque"]) {
      const event = parseChildEvent(
        asLine({
          type: "message_end",
          message: {
            role: "assistant",
            content: [],
            usage: { cost },
          },
        }),
      );
      expect(event?.type).toBe("message_end");
    }
  });

  test("normalizes malformed usage fields without dropping the message", () => {
    const event = parseChildEvent(
      asLine({
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          usage: { input: "10", output: 2, providerField: "preserved" },
        },
      }),
    );

    expect(event).toEqual({
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        usage: { output: 2, providerField: "preserved" },
      },
    });
  });

  test("rejects malformed message payloads", () => {
    for (const message of [
      null,
      [],
      { role: "assistant" },
      { role: "assistant", content: {} },
      { role: "assistant", content: [{}] },
    ]) {
      expect(
        parseChildEvent(asLine({ type: "message_end", message })),
      ).toBeNull();
    }
  });

  test("extracts cost totals with legacy leniency", () => {
    expect(getCostTotal(0.25)).toBe(0.25);
    expect(getCostTotal({ total: 0.5 })).toBe(0.5);
    expect(getCostTotal({ total: "0.5" })).toBe(0);
    expect(getCostTotal([])).toBe(0);
    expect(getCostTotal(Number.NaN)).toBe(0);
  });
});
