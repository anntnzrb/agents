// Impersonate a Devin ACP agent for integration tests.
import { mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, closeSync } from "node:fs"
import { join } from "node:path"

type Json = null | boolean | number | string | Json[] | JsonObject
type JsonObject = { [key: string]: Json }
type RequestId = string | number

const HEADLESS_PREAMBLE =
  "Headless worker: no human will answer questions. Make reasonable assumptions, " +
  "finish the task, and end with a short report of what you changed and how you " +
  "verified it.\n\n"
const RATE_LIMIT_MESSAGE = "Reached free model rate limit. Your limit will reset in 0 minutes"
const THOUGHT_LEVELS: ReadonlyArray<string> = ["low", "medium", "high", "xhigh", "max"]
const VALID_VALUES: Readonly<Record<string, ReadonlyArray<string>>> = {
  model: ["swe-2-1-medium", "swe-2-1-priority"],
  speed: ["standard", "ultrafast"],
  thought_level: THOUGHT_LEVELS,
}
const TICK_MS = 50

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const asObject = (value: Json | undefined): JsonObject | undefined =>
  isJsonObject(value) ? value : undefined

const asList = (value: Json | undefined): Json[] | undefined => (Array.isArray(value) ? value : undefined)

const asString = (value: Json | undefined): string | undefined =>
  typeof value === "string" ? value : undefined

const asRequestId = (value: Json | undefined): RequestId | undefined =>
  typeof value === "string" || (typeof value === "number" && Number.isInteger(value)) ? value : undefined

const decodeObject = (line: string): JsonObject | undefined => {
  try {
    const value: unknown = JSON.parse(line)
    return isJsonObject(value) ? value : undefined
  } catch {
    return undefined
  }
}

const send = (message: JsonObject): void => {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

const result = (requestId: RequestId, value: Json): void => {
  send({ jsonrpc: "2.0", id: requestId, result: value })
}

const error = (requestId: RequestId, code: number, message: string): void => {
  send({ jsonrpc: "2.0", id: requestId, error: { code, message } })
}

const usage = (): JsonObject => ({ totalTokens: 19, inputTokens: 11, outputTokens: 8, cachedReadTokens: 0 })

const truncate = (text: string, length: number): string => Array.from(text).slice(0, length).join("")

const cleanPrompt = (text: string): string => {
  const marker = HEADLESS_PREAMBLE.replace(/\n+$/, "")
  if (!text.startsWith(marker)) return text
  const rest = text.slice(marker.length)
  if (rest.startsWith("\nAccess:")) {
    const index = rest.indexOf("\n\n")
    if (index !== -1) return rest.slice(index + 2)
  }
  return rest.replace(/^\n+/, "")
}

const initialThoughtLevel = (model: string): string => {
  if (model.startsWith("swe-2-1-")) {
    const suffix = model.slice("swe-2-1-".length)
    if (THOUGHT_LEVELS.includes(suffix)) return suffix
  }
  return "medium"
}

const now = (): number => performance.now() / 1000

const titleCase = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1).toLowerCase()

interface SessionState {
  session_id: string
  model: string
  thought_level: string
  speed: string
  rate_limited: boolean
  flaky_pending: number
  mode: string
  history: string[]
}

interface PromptInTurn {
  readonly requestId: RequestId
  readonly text: string
  readonly steered: boolean
}

interface ActiveTurn {
  readonly session: SessionState
  readonly prompts: PromptInTurn[]
  finishAt: number | undefined
  awaitingPermission: boolean
  permissionRequestId: string | undefined
  permissionOption: string | undefined
  readonly hang: boolean
  readonly subagent: boolean
  readonly toolCallId: string
}

const stateJson = (state: SessionState): JsonObject => ({
  session_id: state.session_id,
  model: state.model,
  thought_level: state.thought_level,
  speed: state.speed,
  rate_limited: state.rate_limited,
  flaky_pending: state.flaky_pending,
  mode: state.mode,
  history: [...state.history],
})

const isErrnoCode = (cause: unknown, code: string): boolean =>
  cause instanceof Error && "code" in cause && cause.code === code

class SessionStore {
  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true })
  }

  create(launchModel: string, forcedModel: string | undefined): SessionState {
    for (let number = 1; ; number += 1) {
      const state: SessionState = {
        session_id: `fake-${number}`,
        model: forcedModel || "swe-2-1-medium",
        thought_level: initialThoughtLevel(launchModel),
        speed: "standard",
        rate_limited: false,
        flaky_pending: 0,
        mode: "bypass",
        history: [],
      }
      try {
        this.writeNew(state)
      } catch (cause) {
        if (isErrnoCode(cause, "EEXIST")) continue
        throw cause
      }
      return state
    }
  }

  load(sessionId: string): SessionState | undefined {
    if (!/^fake-[0-9]+$/.test(sessionId)) return undefined
    let raw: string
    try {
      raw = readFileSync(join(this.root, `${sessionId}.json`), "utf8")
    } catch (cause) {
      if (isErrnoCode(cause, "ENOENT")) return undefined
      throw cause
    }
    const value: unknown = JSON.parse(raw)
    return isJsonObject(value) ? decodeState(value) : undefined
  }

  save(state: SessionState): void {
    const payload = JSON.stringify(stateJson(state))
    const suffix = Math.random().toString(36).slice(2, 10)
    const temp = join(this.root, `.${state.session_id}-${suffix}.tmp`)
    try {
      writeFileSync(temp, payload, { encoding: "utf8", flag: "wx" })
      renameSync(temp, join(this.root, `${state.session_id}.json`))
    } catch (cause) {
      rmSync(temp, { force: true })
      throw cause
    }
  }

  private writeNew(state: SessionState): void {
    const fd = openSync(join(this.root, `${state.session_id}.json`), "wx")
    try {
      writeFileSync(fd, JSON.stringify(stateJson(state)), "utf8")
    } finally {
      closeSync(fd)
    }
  }
}

const decodeState = (value: JsonObject): SessionState | undefined => {
  const sessionId = asString(value["session_id"])
  const model = asString(value["model"])
  const thoughtLevel = asString(value["thought_level"])
  const speed = asString(value["speed"])
  const rateLimited = value["rate_limited"]
  const flakyPending = value["flaky_pending"]
  const mode = asString(value["mode"])
  const history = asList(value["history"])
  if (
    sessionId === undefined ||
    model === undefined ||
    thoughtLevel === undefined ||
    speed === undefined ||
    typeof rateLimited !== "boolean" ||
    typeof flakyPending !== "number" ||
    !Number.isInteger(flakyPending) ||
    mode === undefined ||
    history === undefined
  ) {
    return undefined
  }
  return {
    session_id: sessionId,
    model,
    thought_level: thoughtLevel,
    speed,
    rate_limited: rateLimited,
    flaky_pending: flakyPending,
    mode,
    history: history.filter((item): item is string => typeof item === "string"),
  }
}

const configOptions = (state: SessionState): Json[] => [
  {
    id: "model",
    currentValue: state.model,
    options: [
      { value: "swe-2-1-medium", name: "SWE 2.1" },
      { value: "swe-2-1-priority", name: "SWE 2.1 Priority" },
      { value: "claude-opus-5-5-medium", name: "Claude Opus 5.5" },
    ],
  },
  {
    id: "thought_level",
    currentValue: state.thought_level,
    options: THOUGHT_LEVELS.map((level) => ({ value: level, name: titleCase(level) })),
  },
  {
    id: "speed",
    currentValue: state.speed,
    options: [
      { value: "standard", name: "Standard" },
      { value: "ultrafast", name: "Ultrafast" },
    ],
  },
]

const sendUpdate = (sessionId: string, update: JsonObject): void => {
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } })
}

const promptText = (value: Json | undefined): string | undefined => {
  const parts = asList(value)
  if (parts === undefined) return undefined
  const texts: string[] = []
  for (const partValue of parts) {
    const part = asObject(partValue)
    if (part === undefined || part["type"] !== "text") continue
    const text = asString(part["text"])
    if (text !== undefined) texts.push(text)
  }
  return texts.length === 0 ? undefined : texts.join("")
}

class FakeAcpAgent {
  private readonly forcedModel = process.env["FAKE_DEVIN_MODEL"]
  private readonly store: SessionStore
  private readonly sessions = new Map<string, SessionState>()
  private activeTurn: ActiveTurn | undefined
  private turnCounter = 0
  private permissionCounter = 0

  constructor(
    private readonly launchModel: string,
    private readonly processModel: string,
    stateRoot: string,
  ) {
    this.store = new SessionStore(stateRoot)
  }

  async run(): Promise<void> {
    const ticker = setInterval(() => this.finishDueTurn(), TICK_MS)
    const decoder = new TextDecoder()
    let buffer = ""
    for await (const chunk of Bun.stdin.stream()) {
      buffer += decoder.decode(chunk, { stream: true })
      let index = buffer.indexOf("\n")
      while (index !== -1) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        this.finishDueTurn()
        const message = decodeObject(line)
        if (message !== undefined) this.handleMessage(message)
        index = buffer.indexOf("\n")
      }
    }
    buffer += decoder.decode()
    const tail = decodeObject(buffer)
    if (tail !== undefined) this.handleMessage(tail)
    clearInterval(ticker)
  }

  private handleMessage(message: JsonObject): void {
    const method = asString(message["method"])
    const requestId = asRequestId(message["id"])
    if (method !== undefined && requestId !== undefined) {
      this.handleRequest(requestId, method, message["params"])
    } else if (method !== undefined) {
      this.handleNotification(method, message["params"])
    } else if (requestId !== undefined) {
      this.handleClientResponse(requestId, message)
    }
  }

  private handleRequest(requestId: RequestId, method: string, paramsValue: Json | undefined): void {
    const params = asObject(paramsValue) ?? {}
    switch (method) {
      case "initialize":
        result(requestId, { protocolVersion: 1, agentCapabilities: { loadSession: true } })
        return
      case "session/new": {
        const state = this.store.create(this.launchModel, this.forcedModel)
        this.sessions.set(state.session_id, state)
        result(requestId, { sessionId: state.session_id, configOptions: configOptions(state) })
        return
      }
      case "session/load":
        this.handleLoad(requestId, params)
        return
      case "session/set_mode":
        this.handleSetMode(requestId, params)
        return
      case "session/set_config_option":
        this.handleSetConfigOption(requestId, params)
        return
      case "session/prompt":
        this.handlePrompt(requestId, params)
        return
      default:
        error(requestId, -32601, "unsupported")
    }
  }

  private handleNotification(method: string, paramsValue: Json | undefined): void {
    if (method !== "session/cancel") return
    const params = asObject(paramsValue) ?? {}
    const sessionId = asString(params["sessionId"])
    const turn = this.activeTurn
    if (turn === undefined) return
    if (sessionId !== undefined && sessionId !== turn.session.session_id) return
    this.finishTurn(turn, "cancelled")
  }

  private handleClientResponse(requestId: RequestId, message: JsonObject): void {
    const turn = this.activeTurn
    if (turn === undefined || turn.permissionRequestId !== String(requestId)) return
    const outcome = asObject(asObject(message["result"])?.["outcome"])
    const option = asString(outcome?.["optionId"])
    turn.permissionOption = option || "missing"
    turn.awaitingPermission = false
    turn.finishAt = now() + 0.05
  }

  private handleLoad(requestId: RequestId, params: JsonObject): void {
    const sessionId = asString(params["sessionId"])
    const state = sessionId === undefined ? undefined : this.store.load(sessionId)
    if (sessionId === undefined || state === undefined) {
      error(requestId, -32004, "session not found")
      return
    }
    this.sessions.set(sessionId, state)
    sendUpdate(sessionId, { sessionUpdate: "session_info_update", title: "Replayed fake session" })
    // Real Devin's session/load response has no sessionId (ACP LoadSessionResponse).
    result(requestId, { configOptions: configOptions(state) })
  }

  private handleSetMode(requestId: RequestId, params: JsonObject): void {
    const sessionId = asString(params["sessionId"])
    const mode = asString(params["modeId"])
    const state = sessionId === undefined ? undefined : this.sessions.get(sessionId)
    if (state !== undefined && mode !== undefined && ["plan", "bypass", "ask"].includes(mode)) {
      state.mode = mode
      this.store.save(state)
    }
    result(requestId, null)
  }

  private handleSetConfigOption(requestId: RequestId, params: JsonObject): void {
    const sessionId = asString(params["sessionId"])
    const configId = asString(params["configId"])
    const value = asString(params["value"])
    const state = sessionId === undefined ? undefined : this.sessions.get(sessionId)
    if (state === undefined || configId === undefined || value === undefined) {
      error(requestId, -32602, "invalid config option")
      return
    }
    const validValues = Object.hasOwn(VALID_VALUES, configId) ? VALID_VALUES[configId] : undefined
    if (validValues === undefined || !validValues.includes(value)) {
      error(requestId, -32602, "invalid config value")
      return
    }
    this.applyConfig(state, configId, value)
    this.store.save(state)
    result(requestId, { configOptions: configOptions(state) })
  }

  private applyConfig(state: SessionState, configId: string, value: string): void {
    if (configId === "model") {
      if (this.forcedModel === undefined) state.model = value
      state.thought_level = "medium"
    } else if (configId === "speed") {
      state.speed = value
    } else if (configId === "thought_level") {
      state.thought_level = value
    }
  }

  private handlePrompt(requestId: RequestId, params: JsonObject): void {
    const sessionId = asString(params["sessionId"])
    const text = promptText(params["prompt"])
    const state = sessionId === undefined ? undefined : this.sessions.get(sessionId)
    if (state === undefined || text === undefined) {
      error(requestId, -32602, "invalid prompt")
      return
    }
    const clean = cleanPrompt(text)
    const upper = clean.toUpperCase()
    if (upper.includes("CRASH")) process.exit(3)
    if (upper.includes("WRITE") && state.mode === "plan") {
      error(requestId, -32000, "write forbidden in plan mode")
      return
    }
    if (upper.includes("RATELIMIT") && !state.rate_limited) {
      state.rate_limited = true
      state.flaky_pending = 0
      this.store.save(state)
      error(requestId, -32000, RATE_LIMIT_MESSAGE)
      return
    }
    if (upper.includes("FLAKY") && state.flaky_pending === 0) state.flaky_pending = 2
    if (state.flaky_pending > 0) {
      state.flaky_pending -= 1
      this.store.save(state)
      error(requestId, -32000, "Unavailable: connection reset")
      return
    }
    const turn = this.activeTurn
    if (turn !== undefined) {
      turn.prompts.push({ requestId, text: clean, steered: true })
      return
    }
    this.startTurn(requestId, state, clean, upper)
  }

  private startTurn(requestId: RequestId, state: SessionState, clean: string, upper: string): void {
    this.turnCounter += 1
    const turn: ActiveTurn = {
      session: state,
      prompts: [{ requestId, text: clean, steered: false }],
      finishAt: finishTime(clean, upper),
      awaitingPermission: upper.includes("PERMISSION"),
      permissionRequestId: undefined,
      permissionOption: undefined,
      hang: upper.includes("HANG"),
      subagent: upper.includes("SUBAGENT"),
      toolCallId: `tool-${this.turnCounter}`,
    }
    this.activeTurn = turn
    if (turn.hang) return
    sendUpdate(state.session_id, {
      sessionUpdate: "tool_call",
      toolCallId: turn.toolCallId,
      title: "fake tool",
      kind: "execute",
    })
    if (turn.subagent) {
      sendUpdate(state.session_id, {
        sessionUpdate: "tool_call",
        toolCallId: `subagent-${turn.toolCallId}`,
        title: "fake subagent",
        kind: "execute",
        _meta: {
          "cognition.ai/subagent_started": {
            agentId: "sub-1",
            task: clean,
            title: "fake subagent",
            model: process.env["FAKE_DEVIN_SUBAGENT_MODEL"] ?? "swe-2-1-medium",
          },
        },
      })
    }
    if (upper.includes("PAIDSWITCH")) {
      state.model = "claude-opus-5-5"
      this.store.save(state)
      sendUpdate(state.session_id, {
        sessionUpdate: "config_option_update",
        configOptions: configOptions(state),
      })
    }
    if (turn.awaitingPermission) this.sendPermissionRequest(turn)
  }

  private sendPermissionRequest(turn: ActiveTurn): void {
    this.permissionCounter += 1
    const permissionId = `permission-${this.permissionCounter}`
    turn.permissionRequestId = permissionId
    send({
      jsonrpc: "2.0",
      id: permissionId,
      method: "session/request_permission",
      params: {
        sessionId: turn.session.session_id,
        options: [
          { optionId: "plan_bypass", name: "Plan bypass", kind: "allow_always" },
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "allow_always", name: "Allow always", kind: "allow_always" },
          { optionId: "reject_once", name: "Reject once", kind: "reject_once" },
        ],
      },
    })
  }

  private finishDueTurn(): void {
    const turn = this.activeTurn
    if (turn === undefined || turn.finishAt === undefined || turn.awaitingPermission) return
    if (now() < turn.finishAt) return
    this.finishTurn(turn, "end_turn")
  }

  private finishTurn(turn: ActiveTurn, stopReason: string): void {
    if (this.activeTurn !== turn) return
    this.activeTurn = undefined
    if (stopReason === "end_turn") this.emitCompletion(turn)
    for (const prompt of turn.prompts) {
      result(prompt.requestId, { stopReason, usage: usage() })
    }
    turn.session.history.push(
      JSON.stringify({ prompts: turn.prompts.map((prompt) => prompt.text), stop_reason: stopReason }),
    )
    this.store.save(turn.session)
  }

  private emitCompletion(turn: ActiveTurn): void {
    const sessionId = turn.session.session_id
    sendUpdate(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: turn.toolCallId,
      status: "completed",
    })
    sendUpdate(sessionId, {
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "fake thought" },
    })
    if (turn.subagent) {
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "subagent private text" },
        _meta: {
          "cognition.ai/subagent_context": { parentAgentId: "sub-1" },
          "cognition.ai/streamingMessageId": "subagent-message",
        },
      })
      sendUpdate(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: `subagent-${turn.toolCallId}`,
        status: "completed",
        _meta: {
          "cognition.ai/subagent_completed": {
            agentId: "sub-1",
            success: true,
            summary: "fake subagent completed",
          },
        },
      })
    }
    for (const [chunk, messageId] of this.replyChunks(turn)) {
      const update: JsonObject = {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: chunk },
      }
      if (messageId !== undefined) {
        update["_meta"] = {
          "cognition.ai/streamingMessageId": messageId,
          "cognition.ai/subagent_context": { parentAgentId: "root" },
        }
      }
      sendUpdate(sessionId, update)
    }
    sendUpdate(sessionId, { sessionUpdate: "usage_update", usage: usage() })
  }

  private replyChunks(turn: ActiveTurn): Array<readonly [string, string | undefined]> {
    const [first] = turn.prompts
    const firstText = first?.text ?? ""
    const upper = turn.prompts
      .map((prompt) => prompt.text)
      .join("\n")
      .toUpperCase()
    const echoText = upper.includes("ECHOALL") ? firstText : truncate(firstText, 40)
    const chunks = [`ECHO: ${echoText}`, `\nmodel=${this.launchModel}`]
    for (const prompt of turn.prompts) {
      if (prompt.steered) chunks.push(`\nSTEER: ${truncate(prompt.text, 40)}`)
    }
    chunks.push(`\neffort=${turn.session.thought_level}`)
    chunks.push(`\nmode=${turn.session.mode}`)
    if (upper.includes("ENVCHECK")) {
      const refusal = process.env["DEVIN_REFUSAL_FALLBACK"] ? "set" : "unset"
      chunks.push(`\nprocess_model=${this.processModel}`)
      chunks.push(`\nrefusal_fallback=${refusal}`)
    }
    if (turn.permissionOption !== undefined) chunks.push(`\nPERMISSION: ${turn.permissionOption}`)
    if (turn.subagent) {
      return [
        ["m1 narration", "m1"],
        [chunks.join(""), "m2"],
      ]
    }
    return chunks.map((chunk) => [chunk, undefined] as const)
  }
}

const finishTime = (clean: string, upper: string): number | undefined => {
  if (upper.includes("HANG") || upper.includes("PERMISSION")) return undefined
  const sleepMatch = /\bSLEEP\s+([0-9]+(?:\.[0-9]+)?)\b/i.exec(clean)
  if (sleepMatch?.[1] !== undefined) return now() + Number.parseFloat(sleepMatch[1])
  if (upper.includes("PAIDSWITCH")) return now() + 0.8
  return now() + 0.05
}

interface AcpArgs {
  readonly model: string
  readonly processModel: string
}

const USAGE = "usage: fake-devin [-h] [--model MODEL] [--process-model PROCESS_MODEL] {acp}"

const usageError = (message: string): never => {
  process.stderr.write(`${USAGE}\nfake-devin: error: ${message}\n`)
  process.exit(2)
}

const parseArgs = (argv: ReadonlyArray<string>): AcpArgs => {
  let command: string | undefined
  let model: string | undefined
  let processModel = "daemon"
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ""
    const [flag, inline] = arg.startsWith("--") && arg.includes("=") ? arg.split(/=(.*)/s) : [arg, undefined]
    if (flag === "--model" || flag === "--process-model") {
      const value = inline ?? argv[(index += 1)]
      if (value === undefined) usageError(`argument ${flag}: expected one argument`)
      if (flag === "--model") model = value
      else processModel = value ?? processModel
    } else if (arg.startsWith("-")) {
      usageError(`unrecognized arguments: ${arg}`)
    } else if (command === undefined) {
      if (arg !== "acp") usageError(`argument command: invalid choice: '${arg}' (choose from 'acp')`)
      command = arg
    } else {
      usageError(`unrecognized arguments: ${arg}`)
    }
  }
  if (command === undefined) usageError("the following arguments are required: command")
  if (model === undefined) return usageError("the following arguments are required: --model")
  return { model, processModel }
}

const main = async (): Promise<number> => {
  const argv = process.argv.slice(2)
  if (argv.length === 1 && argv[0] === "--version") {
    process.stdout.write("devin 3000.17.16\n")
    return 0
  }
  if (argv.length === 2 && argv[0] === "auth" && argv[1] === "status") {
    process.stdout.write("authenticated\n")
    return 0
  }
  const args = parseArgs(argv)
  process.stderr.write("fake devin acp ready\n")
  const stateRoot = process.env["FAKE_DEVIN_STATE"] ?? ".fake-devin-state"
  await new FakeAcpAgent(args.model, args.processModel, stateRoot).run()
  return 0
}

process.exitCode = await main()
