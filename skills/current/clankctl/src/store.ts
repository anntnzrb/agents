// Synchronous state-file adapters. Reads tolerate missing files; writes use atomic replacement.
import { randomBytes } from "node:crypto"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"

import {
  DEFAULT_DECREASE_WINDOW,
  DEFAULT_INCREASE_WINDOW,
  DEFAULT_MAX_ACTIVE,
  DEFAULT_OWNER_POLL,
  NAME_PATTERN,
} from "./domain/constants.ts"
import {
  decodeTurn,
  decodeWorkerMeta,
  decodeWorkerStatus,
  encodeWorkerMeta,
  encodeWorkerStatus,
  makeWorkerStatus,
  type InboxItem,
  type StatusRecord,
  type TurnData,
  type WorkerMeta,
  type WorkerStatus,
} from "./domain/records.ts"

const RATE_LIMIT_EXTRA_SECONDS = 15.0

export const nowSeconds = (): number => Date.now() / 1000

const expandUser = (path: string): string =>
  path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path

export const home = (): string => {
  const override = process.env["CLANKCTL_HOME"]
  if (override) return expandUser(override)
  const xdgState = process.env["XDG_STATE_HOME"]
  if (xdgState) return join(expandUser(xdgState), "clankctl")
  const localAppData = process.env["LOCALAPPDATA"]
  if (process.platform === "win32" && localAppData) return join(expandUser(localAppData), "clankctl")
  return join(homedir(), ".local", "state", "clankctl")
}

const parseIntStrict = (text: string): number | undefined => {
  const trimmed = text.trim()
  return /^[+-]?\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : undefined
}

const parseFloatStrict = (text: string): number | undefined => {
  const trimmed = text.trim()
  if (trimmed === "" || !/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$|^[+-]?(inf|infinity|nan)$/i.test(trimmed)) {
    return undefined
  }
  const lowered = trimmed.toLowerCase().replace(/^\+/, "")
  if (lowered === "inf" || lowered === "infinity") return Number.POSITIVE_INFINITY
  if (lowered === "-inf" || lowered === "-infinity") return Number.NEGATIVE_INFINITY
  if (lowered.endsWith("nan")) return Number.NaN
  return Number.parseFloat(trimmed)
}

export const envInt = (name: string): number | undefined => {
  const configured = process.env[name]
  return configured === undefined ? undefined : parseIntStrict(configured)
}

export const maxActive = (): number => {
  const configured = process.env["CLANKCTL_MAX_ACTIVE"]
  if (configured === undefined) return DEFAULT_MAX_ACTIVE
  const value = parseIntStrict(configured)
  return value !== undefined && value > 0 ? value : DEFAULT_MAX_ACTIVE
}

export const ownerPollInterval = (): number => {
  const configured = process.env["CLANKCTL_OWNER_POLL"]
  if (configured === undefined) return DEFAULT_OWNER_POLL
  const value = parseFloatStrict(configured)
  return value !== undefined && value > 0 ? value : DEFAULT_OWNER_POLL
}

const floatListEnv = (name: string, fallback: ReadonlyArray<number>): Array<number> => {
  const configured = process.env[name]
  if (configured === undefined) return [...fallback]
  const values = configured
    .split(",")
    .map((part) => parseFloatStrict(part))
    .filter((value): value is number => value !== undefined && value >= 0)
  return values.length > 0 ? values : [...fallback]
}

export const transientDelays = (): Array<number> =>
  floatListEnv("CLANKCTL_TRANSIENT_DELAYS", [10.0, 30.0, 60.0])

export const rateLimitExtra = (): number =>
  floatListEnv("CLANKCTL_RATE_LIMIT_EXTRA", [RATE_LIMIT_EXTRA_SECONDS])[0] ?? RATE_LIMIT_EXTRA_SECONDS

export const throttleWindows = (): readonly [number, number] => {
  const values = floatListEnv("CLANKCTL_THROTTLE_WINDOWS", [DEFAULT_DECREASE_WINDOW, DEFAULT_INCREASE_WINDOW])
  return [values[0] ?? DEFAULT_DECREASE_WINDOW, values[1] ?? DEFAULT_INCREASE_WINDOW]
}

/** Split text into lines like Python's str.splitlines for \n, \r\n, and \r. */
export const splitLines = (text: string): Array<string> => {
  if (text === "") return []
  const lines = text.split(/\r\n|\r|\n/)
  if (lines[lines.length - 1] === "") lines.pop()
  return lines
}

export const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return undefined
  }
}

export const removeFile = (path: string): boolean => {
  try {
    unlinkSync(path)
    return true
  } catch {
    return false
  }
}

export const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

export const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export const listDirectory = (path: string): Array<string> | undefined => {
  try {
    return readdirSync(path).sort()
  } catch {
    return undefined
  }
}

export const ensureDirectory = (path: string): void => {
  mkdirSync(path, { recursive: true })
}

export const atomicWriteText = (path: string, text: string): void => {
  const directory = join(path, "..")
  ensureDirectory(directory)
  const temporary = join(directory, `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`)
  try {
    writeFileSync(temporary, text, "utf8")
    renameSync(temporary, path)
  } catch (error) {
    removeFile(temporary)
    throw error
  }
}

export const appendLine = (path: string, text: string): void => {
  ensureDirectory(join(path, ".."))
  appendFileSync(path, `${text}\n`, "utf8")
}

export const tryAppendLine = (path: string, text: string): boolean => {
  try {
    appendLine(path, text)
    return true
  } catch {
    return false
  }
}

export const fileLines = (path: string): Array<string> => {
  const text = readText(path)
  return text === undefined ? [] : splitLines(text)
}

export const initialStatus = (id: string, effort = "xhigh"): WorkerStatus =>
  makeWorkerStatus(id, { effort, updated_at: nowSeconds() })

/** Persist worker status atomically and return the status with its new `updated_at`. */
export const writeStatus = (runDir: string, status: WorkerStatus): WorkerStatus => {
  const updated = { ...status, updated_at: nowSeconds() }
  atomicWriteText(join(runDir, "status.json"), encodeWorkerStatus(updated))
  return updated
}

export const tryWriteStatus = (runDir: string, status: WorkerStatus): WorkerStatus | undefined => {
  try {
    return writeStatus(runDir, status)
  } catch {
    return undefined
  }
}

export const readStatus = (runDir: string, id: string): WorkerStatus | undefined => {
  const text = readText(join(runDir, "status.json"))
  return text === undefined ? undefined : decodeWorkerStatus(text, id)
}

export const writeMeta = (runDir: string, meta: WorkerMeta): void => {
  atomicWriteText(join(runDir, "meta.json"), encodeWorkerMeta(meta))
}

export const readMeta = (runDir: string): WorkerMeta | undefined => {
  const text = readText(join(runDir, "meta.json"))
  return text === undefined ? undefined : decodeWorkerMeta(text)
}

export const workerRunDir = (id: string): string => join(home(), "runs", id)

export const validWorkerId = (value: string): boolean => NAME_PATTERN.test(value)

export const workerExists = (id: string): boolean =>
  validWorkerId(id) && isFile(join(workerRunDir(id), "meta.json"))

export const workerDirTaken = (id: string): boolean => validWorkerId(id) && existsSync(workerRunDir(id))

let lastInboxNs = 0n

const wallClockNs = (): bigint => {
  const candidate = BigInt(Date.now()) * 1_000_000n + (process.hrtime.bigint() % 1_000_000n)
  lastInboxNs = candidate > lastInboxNs ? candidate : lastInboxNs + 1n
  return lastInboxNs
}

export const timeNs = wallClockNs

export const inboxFile = (runDir: string, kind: string, extension: string, text = ""): string => {
  const inbox = join(runDir, "inbox")
  ensureDirectory(inbox)
  const path = join(inbox, `${wallClockNs()}-${kind}.${extension}`)
  atomicWriteText(path, text)
  return path
}

export const readPromptArgument = (
  prompt: string | undefined,
  promptFile: string | undefined,
): string | undefined => {
  if (prompt !== undefined) return prompt
  if (promptFile === undefined) return undefined
  try {
    return readFileSync(promptFile === "-" ? 0 : promptFile, "utf8")
  } catch {
    return undefined
  }
}

export const workerIds = (): Array<string> => {
  const runs = join(home(), "runs")
  return (listDirectory(runs) ?? []).filter(
    (name) => isDirectory(join(runs, name)) && isFile(join(runs, name, "meta.json")),
  )
}

export const loadWorkerStatus = (id: string): readonly [WorkerMeta, WorkerStatus] | undefined => {
  if (!validWorkerId(id)) return undefined
  const runDir = workerRunDir(id)
  const meta = readMeta(runDir)
  const status = readStatus(runDir, id)
  return meta === undefined || status === undefined ? undefined : [meta, status]
}

export const loadStatusOnly = (id: string): WorkerStatus | undefined => loadWorkerStatus(id)?.[1]

export const publicStatus = (meta: WorkerMeta, status: WorkerStatus): StatusRecord => {
  const now = nowSeconds()
  return {
    type: "status",
    id: status.id,
    state: status.state,
    backend: meta.backend,
    session_id: status.session_id,
    runner_pid: status.runner_pid,
    runner_start: status.runner_start,
    turns: status.turns,
    last_event_at: status.last_event_at,
    last_tool: status.last_tool,
    tokens: status.tokens,
    stop_reason: status.stop_reason,
    error: status.error,
    park_until: status.park_until,
    model_config: status.model_config,
    effort: status.effort,
    cwd: meta.cwd,
    age: now - meta.created_at,
    idle_for: status.last_event_at === null ? null : now - status.last_event_at,
    updated_at: status.updated_at,
    owner: status.owner,
    agent: status.agent,
    pending_prompts: status.resume_prompts.length,
    subagents: status.subagents,
    access: status.access,
    talk: status.talk,
    group: status.group,
    allow_spawn: status.allow_spawn,
    depth: status.depth,
  }
}

export const statusForId = (id: string): StatusRecord | undefined => {
  const loaded = loadWorkerStatus(id)
  return loaded === undefined ? undefined : publicStatus(loaded[0], loaded[1])
}

export const inboxPromptFiles = (runDir: string): Array<string> => {
  const inbox = join(runDir, "inbox")
  return (listDirectory(inbox) ?? [])
    .filter((name) => name.endsWith("-prompt.md"))
    .map((name) => join(inbox, name))
}

export const inboxPrompts = (runDir: string, remove: boolean): Array<string> => {
  const prompts: Array<string> = []
  for (const path of inboxPromptFiles(runDir)) {
    const text = readText(path) ?? ""
    if (text !== "") prompts.push(text)
    if (remove) removeFile(path)
  }
  return prompts
}

export const readTurns = (id: string): Array<TurnData> =>
  fileLines(join(workerRunDir(id), "turns.jsonl")).flatMap((line) => {
    const turn = decodeTurn(line)
    return turn === undefined ? [] : [turn]
  })

export const readLastTurn = (id: string): TurnData | undefined => {
  const lines = fileLines(join(workerRunDir(id), "turns.jsonl"))
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const turn = decodeTurn(lines[index] ?? "")
    if (turn !== undefined) return turn
  }
  return undefined
}

export const queuedItems = (runDir: string): Array<InboxItem> => {
  const inbox = join(runDir, "inbox")
  const names = listDirectory(inbox)
  if (names === undefined) return []
  return names
    .filter((name) => isFile(join(inbox, name)))
    .map((name) => {
      const dot = name.lastIndexOf(".")
      const stem = dot === -1 ? name : name.slice(0, dot)
      const dash = stem.indexOf("-")
      const kind = dash === -1 ? stem : stem.slice(dash + 1)
      const suffix = dot <= 0 ? "" : name.slice(dot)
      const preview =
        suffix === ".md" || suffix === ".ctl"
          ? [...(readText(join(inbox, name)) ?? "")].slice(0, 120).join("")
          : ""
      return { kind, name, preview }
    })
}
