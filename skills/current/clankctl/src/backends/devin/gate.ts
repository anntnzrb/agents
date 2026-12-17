// Devin model gate, rate-limit classification, and executable resolution.
import type { ModelConfig } from "../../domain/records.ts"
import type { SessionConfigOption } from "./acp.ts"

export const ALLOWED_MODEL_PATTERN = /^swe-2-1(-(low|medium|high|xhigh|max))?$/
const SUBAGENT_MODEL_PATTERN = /^swe-2-1(-[a-z]+)?$/
export const RATE_LIMIT_PATTERN = /rate limit/i
export const RATE_RESET_PATTERN = /reset in (\d+) minute/i
export const TRANSIENT_PATTERN =
  /unavailable|connection|timed out|timeout|reset by peer|broken pipe|502|503|504/i
export const DEFAULT_RATE_RESET_MINUTES = 3
export const MAX_PARKS = 5
export const GATE_MODEL = "swe-2-1-medium"
export const gateSettings = (effort: string) =>
  [
    ["model", GATE_MODEL],
    ["speed", "standard"],
    ["thought_level", effort],
  ] as const
const STRIPPED_ENV = ["DEVIN_MODEL", "DEVIN_REFUSAL_FALLBACK", "DEVIN_PROCESS_MODEL"]

/** Split a command string with POSIX shell-word rules: quotes, backslash escapes, and blanks. */
export const shellSplit = (text: string): Array<string> => {
  const words: Array<string> = []
  let current = ""
  let inWord = false
  let quote: "'" | '"' | undefined
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? ""
    if (quote === "'") {
      if (char === "'") quote = undefined
      else current += char
      continue
    }
    if (quote === '"') {
      if (char === '"') quote = undefined
      else if (char === "\\" && index + 1 < text.length && '\\"$`\n'.includes(text[index + 1] ?? "")) {
        index += 1
        if (text[index] !== "\n") current += text[index] ?? ""
      } else current += char
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      inWord = true
    } else if (char === "\\") {
      index += 1
      if (index < text.length && text[index] !== "\n") current += text[index] ?? ""
      inWord = true
    } else if (/\s/.test(char)) {
      if (inWord) words.push(current)
      current = ""
      inWord = false
    } else {
      current += char
      inWord = true
    }
  }
  if (quote !== undefined) throw new Error("No closing quotation")
  if (inWord) words.push(current)
  return words
}

export const devinCommandParts = (): Array<string> => {
  const configured = process.env["CLANKCTL_DEVIN"]
  return configured ? shellSplit(configured) : ["devin"]
}

/** Return the configured Devin command when its executable resolves on PATH. */
export const devinCommand = (): Array<string> | undefined => {
  const command = devinCommandParts()
  const executable = command[0]
  if (executable === undefined || Bun.which(executable) === null) return undefined
  return command
}

export const devinExecutablePath = (command: ReadonlyArray<string>): string | null =>
  command[0] === undefined ? null : Bun.which(command[0])

export const acpArguments = (model: string): Array<string> => [
  "acp",
  "--model",
  model,
  "--process-model",
  "in-process",
]

/** The inherited environment without Devin model overrides. */
export const sanitizedEnvironment = (): Record<string, string> => {
  const environment: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !STRIPPED_ENV.includes(key)) environment[key] = value
  }
  return environment
}

const configValue = (options: ReadonlyArray<SessionConfigOption>, id: string): string | null => {
  for (const option of options) {
    if (option.id === id && option.currentValue !== undefined && option.currentValue !== null) {
      return option.currentValue
    }
  }
  return null
}

/** Verify the session model, speed, and thought level against the gate. */
export const validateConfigOptions = (
  options: ReadonlyArray<SessionConfigOption>,
  effort: string,
): readonly [ModelConfig, string | undefined] => {
  const values: ModelConfig = {
    model: configValue(options, "model"),
    thought_level: configValue(options, "thought_level"),
    speed: configValue(options, "speed"),
  }
  if (values.model === null || !ALLOWED_MODEL_PATTERN.test(values.model)) {
    return [values, `model gate: model=${values.model || "missing"}`]
  }
  if (values.speed !== "standard") return [values, `model gate: speed=${values.speed || "missing"}`]
  if (values.thought_level !== effort) {
    return [values, `model gate: thought_level=${values.thought_level || "missing"}`]
  }
  return [values, undefined]
}

export const subagentModelAllowed = (model: string): boolean => {
  const lowered = model.toLowerCase()
  return SUBAGENT_MODEL_PATTERN.test(model) && !lowered.includes("priority") && !lowered.includes("lightning")
}
