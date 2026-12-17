// Contract between the backend-neutral core and each headless agent backend.
import { type Effect, Schema, type Scope } from "effect"

import type { Backend, Effort } from "../domain/constants.ts"
import type {
  ActiveTurnInfo,
  ConfigOptionInfo,
  EventRecord,
  Usage,
  WorkerMeta,
  WorkerStatus,
} from "../domain/records.ts"
import type { Spawner } from "../host.ts"
import type { CommandFailure } from "../output.ts"

export class RunnerFailure extends Schema.TaggedError<RunnerFailure, { readonly brand: unique symbol }>()(
  "RunnerFailure",
  { message: Schema.String },
) {}
export const runnerFailure = (message: string) => new RunnerFailure({ message })

/** Mutable worker status owned by the runner fiber. */
export type Status = { -readonly [K in keyof WorkerStatus]: WorkerStatus[K] }

export const HEADLESS_PREFIX =
  "Headless worker: no human will answer questions. Make reasonable assumptions, " +
  "finish the task, and end with a short report of what you changed and how you " +
  "verified it."

/** The preamble that opens every turn, so the agent knows it runs unattended under a policy. */
export const headlessPreamble = (status: Status, extra = ""): string =>
  `${HEADLESS_PREFIX}\nAccess: ${status.access}. Talk policy: ${status.talk}.${extra ? ` ${extra}` : ""}\n\n`

/** Remove the preamble from a prompt observed in an event log. */
export const stripPreamble = (text: string): string => {
  if (!text.startsWith(HEADLESS_PREFIX)) return text
  const rest = text.slice(HEADLESS_PREFIX.length)
  if (rest.startsWith("\nAccess:")) {
    const separator = rest.indexOf("\n\n")
    if (separator !== -1) return rest.slice(separator + 2)
  }
  return rest.replace(/^\n+/, "")
}

/** What the backend reports when the running turn finishes. */
export interface TurnOutcome {
  readonly text: string
  readonly transcript: string
  readonly usage: Usage | null
  readonly stopReason: string | null
  readonly error: string | null
}

export interface Pumped {
  /** Some agent output arrived, so status may have changed. */
  readonly activity: boolean
  readonly outcome?: TurnOutcome
}

/** One live agent session driven by the runner. Only the runner fiber calls these. */
export interface Session {
  readonly pid: number
  /** Send the first prompt of a new turn. */
  readonly start: (text: string) => Effect.Effect<void, RunnerFailure>
  /** Add a prompt to the running turn. */
  readonly steer: (text: string) => Effect.Effect<void, RunnerFailure>
  readonly cancel: Effect.Effect<void, RunnerFailure>
  /** Change the effort between turns. */
  readonly setEffort: (effort: Effort) => Effect.Effect<void, RunnerFailure>
  /** Wait up to `timeoutMs` for agent output, process it, and return when output stops or a turn ends. */
  readonly pump: (timeoutMs: number) => Effect.Effect<Pumped, RunnerFailure>
  /** Why the agent is gone, once its process exited or closed stdout. */
  readonly exited: () => string | undefined
  readonly kill: Effect.Effect<void>
}

export interface OpenContext {
  readonly dir: string
  readonly meta: WorkerMeta
  readonly status: Status
  readonly command: ReadonlyArray<string>
  /** File descriptor of runner.log, which receives the agent's stderr. */
  readonly stderr: number
  /** The worker's CLANKCTL_* values; each backend adds them to its own sanitized environment. */
  readonly env: Record<string, string>
  /** Persist status now. */
  readonly persist: Effect.Effect<void>
}

export type Classified =
  | { readonly _tag: "rate"; readonly resetSeconds: number }
  | { readonly _tag: "transient" }

export interface DoctorReport {
  readonly version: string
  readonly path: string | null
  readonly auth_ok: boolean
  readonly config_options: Record<string, ConfigOptionInfo>
  readonly gate: { readonly ok: boolean; readonly error: string | null }
}

export interface BackendModule {
  readonly name: Backend
  /** Human name for error messages, such as "Devin". */
  readonly label: string
  /** The configured launch command when its executable resolves on PATH. */
  readonly command: () => Array<string> | undefined
  /** The model recorded at launch, or an error message; null lets the agent use its own default. */
  readonly resolveModel: (requested: string | undefined, effort: Effort) => string | null | { error: string }
  readonly open: (context: OpenContext) => Effect.Effect<Session, RunnerFailure, Scope.Scope | Spawner>
  readonly classify: (error: string) => Classified | undefined
  readonly doctor: (
    command: ReadonlyArray<string>,
    full: boolean,
  ) => Effect.Effect<DoctorReport, CommandFailure, Spawner | import("effect").FileSystem.FileSystem>
  /** Event-log readers for tail, inspect, watch, and the reaper. */
  readonly projection: (line: string) => EventRecord | undefined
  readonly inspectActiveTurn: (lines: ReadonlyArray<string>) => ActiveTurnInfo | null
  readonly toolEvents: (lines: ReadonlyArray<string>) => Array<string>
  readonly unfinishedPrompts: (lines: ReadonlyArray<string>) => Array<string>
}

export const TRANSIENT_PATTERN =
  /unavailable|connection|timed out|timeout|reset by peer|broken pipe|502|503|504/i

/** Executable resolution shared by backends: `override` holds a shell-quoted command line. */
export const resolveCommand = (
  override: string | undefined,
  fallback: string,
  split: (text: string) => string[],
) => {
  const command = override ? split(override) : [fallback]
  const executable = command[0]
  if (executable === undefined || Bun.which(executable) === null) return undefined
  return command
}
