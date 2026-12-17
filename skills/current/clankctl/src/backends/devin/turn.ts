import type { SubagentInfo, TokenCounts, TurnData, Usage } from "../../domain/records.ts"
import { type AcpMessage, isSubagentUpdate, promptResult, type SessionUpdate } from "./acp.ts"

export const upsertSubagent = (
  agents: ReadonlyArray<SubagentInfo>,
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

/** A turn can have several simultaneous prompts, but only top-level chunks count toward its answer. */
export class Turn {
  readonly prompts: string[] = []
  readonly inFlight = new Set<number>()
  readonly transcript: string[] = []
  readonly messages = new Map<string, string[]>()
  usage: Usage | null = null
  stopReason: string | null = null
  error: string | null = null
  cancelAt: number | undefined
  forcedError: string | null = null

  constructor(
    readonly number: number,
    readonly startedAt: number,
  ) {}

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

  respond(message: AcpMessage, tokens: TokenCounts): TokenCounts {
    if (message.error) {
      this.error = message.error.message || "prompt failed"
      return tokens
    }
    const result = promptResult(message.result)
    if (result?.stopReason) this.stopReason = result.stopReason
    if (!result?.usage) return tokens
    this.usage = result.usage
    const { inputTokens, outputTokens } = this.usage
    return {
      input: typeof inputTokens === "number" && Number.isInteger(inputTokens) ? inputTokens : tokens.input,
      output:
        typeof outputTokens === "number" && Number.isInteger(outputTokens) ? outputTokens : tokens.output,
    }
  }

  record(error: string | null, stopReason: string | null, finishedAt: number): TurnData {
    const transcript = this.transcript.join("")
    return {
      turn: this.number,
      prompt: this.prompts.length === 1 ? (this.prompts[0] ?? "") : this.prompts,
      text: [...this.messages.values()].at(-1)?.join("") ?? transcript,
      transcript,
      stop_reason: stopReason,
      error,
      usage: this.usage,
      started_at: this.startedAt,
      finished_at: finishedAt,
    }
  }
}
