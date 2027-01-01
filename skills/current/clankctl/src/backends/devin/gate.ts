// Devin model gate, rate-limit classification, and executable resolution.
import type { ModelConfig } from "../../domain/records.ts"
import { shellSplit } from "../../shell.ts"
import { type Classified, resolveCommand, TRANSIENT_PATTERN } from "../types.ts"
import type { SessionConfigOption } from "./acp.ts"

export const ALLOWED_MODEL_PATTERN = /^swe-2-1(-(low|medium|high|xhigh|max))?$/
const SUBAGENT_MODEL_PATTERN = /^swe-2-1(-[a-z]+)?$/
export const RATE_LIMIT_PATTERN = /rate limit/i
export const RATE_RESET_PATTERN = /reset in (\d+) (minute|second)s?\b/i
export const DEFAULT_RATE_RESET_MINUTES = 3
export const GATE_MODEL = "swe-2-1-medium"
export const gateSettings = (effort: string) =>
  [
    ["model", GATE_MODEL],
    ["speed", "standard"],
    ["thought_level", effort],
  ] as const
const STRIPPED_ENV = ["DEVIN_MODEL", "DEVIN_REFUSAL_FALLBACK", "DEVIN_PROCESS_MODEL"]

/** The configured Devin command (`CLANKCTL_DEVIN`, shell-quoted) when its executable resolves on PATH. */
export const devinCommand = (): Array<string> | undefined =>
  resolveCommand(process.env["CLANKCTL_DEVIN"], "devin", shellSplit)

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

export const classify = (error: string): Classified | undefined => {
  if (RATE_LIMIT_PATTERN.test(error)) {
    const reset = RATE_RESET_PATTERN.exec(error)
    return {
      _tag: "rate",
      resetSeconds:
        Number(reset?.[1] ?? DEFAULT_RATE_RESET_MINUTES) * (reset?.[2]?.toLowerCase() === "second" ? 1 : 60),
    }
  }
  return TRANSIENT_PATTERN.test(error) ? { _tag: "transient" } : undefined
}
