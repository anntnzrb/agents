// Impersonate `pi --mode rpc` for integration tests: JSONL commands on stdin, responses and events on stdout.
//
// Prompt directives: `SLEEP <seconds>` delays the reply, `TOOL` emits one bash tool call, `FAIL` ends the
// turn with a provider error, `RATE` ends it with a rate-limit error, `DIALOG` asks a blocking confirm.
// The reply is `ECHO: <prompt>` plus any steering text. Each launch argv is appended to FAKE_PI_STATE/argv.jsonl.
import { appendFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"

const stateDir = process.env["FAKE_PI_STATE"]
if (stateDir) {
  mkdirSync(stateDir, { recursive: true })
  appendFileSync(join(stateDir, "argv.jsonl"), `${JSON.stringify(process.argv.slice(2))}\n`)
}

const arg = (name: string) => {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}
if (process.argv.includes("--version")) {
  console.log("0.0.0-fake")
  process.exit(0)
}
const modelArg = arg("--model") ?? "fake/fake-model"
const [provider, id] = modelArg.includes("/") ? modelArg.split("/", 2) : ["fake", modelArg]
let thinking = arg("--thinking") ?? "medium"
const sessionId = arg("--session-id") ?? "fake-session"

const write = (record: object) => process.stdout.write(`${JSON.stringify(record)}\n`)
const usage = { input: 10, output: 5, cacheRead: 2, cacheWrite: 0, totalTokens: 17, cost: { total: 0.001 } }

let running: { aborted: boolean; steering: string[]; dialog?: (value: boolean) => void } | undefined

const assistant = (text: string, stopReason = "stop", errorMessage?: string) => ({
  role: "assistant",
  content: text ? [{ type: "text", text }] : [],
  provider,
  model: id,
  usage,
  stopReason,
  ...(errorMessage ? { errorMessage } : {}),
})

const runTurn = async (message: string) => {
  const turn: NonNullable<typeof running> = { aborted: false, steering: [] }
  running = turn
  write({ type: "agent_start" })
  write({ type: "turn_start" })
  write({ type: "message_end", message: { role: "user", content: [{ type: "text", text: message }] } })
  if (message.includes("TOOL")) {
    write({
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "bash",
      args: { command: "echo fake" },
    })
    write({ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", isError: false, result: {} })
  }
  if (message.includes("DIALOG")) {
    write({ type: "extension_ui_request", id: "ui-1", method: "confirm", title: "Allow?" })
    await new Promise<boolean>((resolve) => {
      turn.dialog = resolve
    })
  }
  const sleep = /SLEEP (\d+(?:\.\d+)?)/.exec(message)
  const deadline = Date.now() + Number(sleep?.[1] ?? 0) * 1000
  while (Date.now() < deadline && !turn.aborted) await Bun.sleep(20)
  const body = message.slice(message.lastIndexOf("\n\n") + 1).trim()
  let final
  if (turn.aborted) final = assistant("", "aborted")
  else if (message.includes("RATE"))
    final = assistant("", "error", "429 rate limit reached, reset_seconds: 1")
  else if (message.includes("FAIL")) final = assistant("", "error", "provider exploded")
  else final = assistant(`ECHO: ${[body, ...turn.steering].join(" | ")}`)
  write({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "ECHO" } })
  write({ type: "message_end", message: final })
  write({ type: "turn_end", message: final, toolResults: [] })
  write({ type: "agent_end", messages: [], willRetry: false })
  running = undefined
  write({ type: "agent_settled", aborted: turn.aborted })
}

const handle = (command: Record<string, unknown>) => {
  const respond = (data?: unknown, error?: string) =>
    write({
      type: "response",
      ...(command["id"] === undefined ? {} : { id: command["id"] }),
      command: command["type"],
      success: error === undefined,
      ...(error === undefined ? { data } : { error }),
    })
  switch (command["type"]) {
    case "get_state":
      return respond({
        model: { provider, id },
        thinkingLevel: thinking,
        sessionId,
        isStreaming: running !== undefined,
      })
    case "set_thinking_level":
      thinking = String(command["level"])
      return respond()
    case "prompt":
      if (running) return respond(undefined, "agent is streaming")
      respond({ disposition: "started" })
      void runTurn(String(command["message"]))
      return
    case "steer":
      running?.steering.push(String(command["message"]))
      return respond({ disposition: "queued" })
    case "abort":
      if (running) running.aborted = true
      return respond()
    case "extension_ui_response":
      running?.dialog?.(command["cancelled"] !== true)
      return
    default:
      return respond(undefined, `unknown command ${String(command["type"])}`)
  }
}

let buffer = ""
for await (const chunk of Bun.stdin.stream()) {
  buffer += new TextDecoder().decode(chunk)
  let index
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 1)
    if (line.trim()) handle(JSON.parse(line) as Record<string, unknown>)
  }
}
while (running) await Bun.sleep(20)
