// Process identity, ownership, reaping, and worker spawn operations.
import { randomBytes } from "node:crypto"
import { mkdirSync } from "node:fs"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"

import { Clock, Effect, Schema } from "effect"

import { backendFor } from "./backends/index.ts"
import {
  LINUX_STAT_START_INDEX,
  LIVE_STATES,
  MAX_WORKER_SPAWN_DEPTH,
  OWNER_FALLBACK_NAMES,
  REAPER_SIGKILL_DELAY_SECONDS,
  RUNNER_START_GRACE_SECONDS,
} from "./domain/constants.ts"
import type { OwnerInfo, WorkerMeta, WorkerRecord, WorkerStatus } from "./domain/records.ts"
import { capture, type Spawner, spawnDetached } from "./host.ts"
import {
  fileLines,
  home,
  inboxFile,
  inboxPrompts,
  initialStatus,
  listDirectory,
  loadStatusOnly,
  loadWorkerStatus,
  nowSeconds,
  readMeta,
  readStatus,
  readText,
  removeFile,
  tryWriteStatus,
  validWorkerId,
  workerDirTaken,
  workerRunDir,
  writeMeta,
  writeStatus,
} from "./store.ts"

export const pidAlive = (pid: number | null | undefined): boolean => {
  if (pid === null || pid === undefined || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

const linuxProcessStart = (pid: number): string | undefined => {
  const text = readText(`/proc/${pid}/stat`)
  if (text === undefined) return undefined
  const close = text.lastIndexOf(")")
  if (close === -1) return undefined
  const fields = text
    .slice(close + 1)
    .trim()
    .split(/\s+/)
  return fields.length <= LINUX_STAT_START_INDEX ? undefined : fields[LINUX_STAT_START_INDEX]
}

const psValue = (pid: number, expression: string): Effect.Effect<string | undefined, never, Spawner> =>
  Effect.gen(function* () {
    const executable = Bun.which("ps")
    if (executable === null) return undefined
    const completed = yield* capture(executable, ["-o", `${expression}=`, "-p", String(pid)], {
      timeoutMs: 2000,
    })
    if (completed === undefined || completed.exitCode !== 0) return undefined
    const value = completed.stdout.trim()
    return value === "" ? undefined : value
  })

/** A platform-specific process start identity token. */
export const processStart = (pid: number): Effect.Effect<string, never, Spawner> => {
  if (process.platform === "linux") return Effect.succeed(linuxProcessStart(pid) ?? "")
  if (process.platform === "win32") return Effect.succeed(String(pid))
  return Effect.map(psValue(pid, "lstart"), (value) => value ?? "")
}

export const processName = (pid: number): Effect.Effect<string, never, Spawner> => {
  if (process.platform === "linux") {
    const name = (readText(`/proc/${pid}/comm`) ?? "").trim()
    if (name !== "") return Effect.succeed(name)
  }
  return Effect.map(psValue(pid, "comm"), (value) => value ?? "unknown")
}

const normalizedProcessName = (name: string): string => {
  let base = basename(name).toLowerCase()
  if (base.endsWith(".exe")) base = base.slice(0, -4)
  if (base.startsWith(".")) base = base.slice(1)
  if (base.endsWith("-wrapped")) base = base.slice(0, -"-wrapped".length)
  return base.startsWith("python") ? "python" : base
}

/** Whether a process name is a disposable launcher rather than the owning harness. */
export const ownerExcluded = (name: string): boolean => {
  const normalized = normalizedProcessName(name)
  return OWNER_FALLBACK_NAMES.has(normalized) || /^python(\d+(\.\d+)*)?$/.test(normalized)
}

const posixOwnerCandidate: Effect.Effect<number, never, Spawner> = Effect.gen(function* () {
  const executable = Bun.which("ps")
  if (executable === null) return process.ppid
  let current = process.ppid
  const fallback = current
  const seen = new Set<number>()
  while (current > 1 && !seen.has(current)) {
    seen.add(current)
    const completed = yield* capture(executable, ["-o", "ppid=,comm=", "-p", String(current)], {
      timeoutMs: 2000,
    })
    if (completed === undefined || completed.exitCode !== 0) break
    const line = completed.stdout.trim()
    if (line === "") break
    const match = /^(\S+)(?:\s+(.*))?$/s.exec(line)
    const parent = match?.[1] === undefined ? Number.NaN : Number(match[1])
    if (!Number.isInteger(parent)) break
    const name = match?.[2]?.trim() || (yield* processName(current))
    if (!ownerExcluded(name)) return current
    current = parent
  }
  return fallback
})

/** Identify the harness process that owns newly launched workers. */
export const currentOwner: Effect.Effect<OwnerInfo, never, Spawner> = Effect.gen(function* () {
  const configured = process.env["CLANKCTL_OWNER_PID"]
  let pid = process.ppid
  if (configured) {
    const parsed = /^\s*[+-]?\d+\s*$/.test(configured) ? Number.parseInt(configured, 10) : Number.NaN
    pid = Number.isNaN(parsed) ? process.ppid : parsed
  } else if (process.platform !== "win32") {
    pid = yield* posixOwnerCandidate
  }
  return { pid, start: yield* processStart(pid), name: yield* processName(pid) }
})

export const sameProcess = (pid: number, start: string): Effect.Effect<boolean, never, Spawner> => {
  if (!pidAlive(pid)) return Effect.succeed(false)
  if (start === "") return Effect.succeed(true)
  return Effect.map(processStart(pid), (current) => current === start)
}

export const ownerAlive = (owner: OwnerInfo | null): Effect.Effect<boolean, never, Spawner> =>
  owner === null ? Effect.succeed(true) : sameProcess(owner.pid, owner.start)

export const slotPid = (path: string): number | undefined => {
  const first = (readText(path) ?? "").split(/\s+/).find((part) => part !== "")
  return first !== undefined && /^[+-]?\d+$/.test(first) ? Number.parseInt(first, 10) : undefined
}

export const slotsDirectory = (): string => join(home(), "slots")

const slotFiles = (): Array<string> =>
  (listDirectory(slotsDirectory()) ?? [])
    .filter((name) => name.endsWith(".lock"))
    .map((name) => join(slotsDirectory(), name))

/** Count concurrency slots owned by live runner processes. */
export const activeSlotCount = (): number => slotFiles().filter((path) => pidAlive(slotPid(path))).length

const terminatePid = (pid: number): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (!pidAlive(pid)) return
    signal(pid, "SIGTERM")
    const deadline = (yield* Clock.currentTimeMillis) + REAPER_SIGKILL_DELAY_SECONDS * 1000
    while ((yield* Clock.currentTimeMillis) < deadline) {
      if (!pidAlive(pid)) return
      yield* Effect.sleep(50)
    }
    if (!pidAlive(pid)) return
    signal(pid, "SIGKILL")
  })

const signal = (pid: number, name: NodeJS.Signals): void => {
  try {
    process.kill(pid, name)
  } catch {
    // The process already exited or is not ours to signal.
  }
}

export const runnerStarting = (status: WorkerStatus): boolean =>
  status.runner_pid === null && nowSeconds() - status.updated_at < RUNNER_START_GRACE_SECONDS

const suspendDeadWorker = (runDir: string, meta: WorkerMeta, status: WorkerStatus, error: string): void => {
  const prompts = [
    ...backendFor(meta.backend).unfinishedPrompts(fileLines(join(runDir, "events.jsonl"))),
    ...inboxPrompts(runDir, true),
  ]
  tryWriteStatus(runDir, {
    ...status,
    resume_prompts: [...status.resume_prompts, ...prompts],
    state: "suspended",
    error,
  })
}

const reapWorker = (runDir: string): Effect.Effect<void, never, Spawner> =>
  Effect.gen(function* () {
    const meta = readMeta(runDir)
    if (meta === undefined) return
    const status = readStatus(runDir, meta.id)
    if (status === undefined) return
    let runnerMatches = false
    if (status.runner_pid === null) {
      if (runnerStarting(status)) return
    } else {
      runnerMatches = yield* sameProcess(status.runner_pid, status.runner_start ?? "")
    }
    if (runnerMatches) return
    const agent = status.agent
    if (agent !== null && (yield* sameProcess(agent.pid, agent.start))) yield* terminatePid(agent.pid)
    if (LIVE_STATES.has(status.state)) suspendDeadWorker(runDir, meta, status, "runner exited")
  })

const reapSlots = (): void => {
  for (const path of slotFiles()) {
    if (!pidAlive(slotPid(path))) removeFile(path)
  }
}

/** Reconcile all workers and concurrency slots with the live process table. */
export const reapWorkers: Effect.Effect<void, never, Spawner> = Effect.gen(function* () {
  const runs = join(home(), "runs")
  for (const name of listDirectory(runs) ?? []) {
    yield* reapWorker(join(runs, name))
  }
  reapSlots()
})

/** Absolute path of the public entrypoint used to spawn runners and advertised to workers. */
export const cliEntrypoint = (): string => fileURLToPath(new URL("./main.ts", import.meta.url))

/** Spawn the detached runner for one worker; false when its backend executable is missing. */
export const spawnRunner = (id: string): Effect.Effect<boolean, unknown, Spawner> =>
  Effect.gen(function* () {
    const meta = readMeta(workerRunDir(id))
    if (meta === undefined || backendFor(meta.backend).command() === undefined) return false
    const runDir = workerRunDir(id)
    mkdirSync(runDir, { recursive: true })
    yield* spawnDetached(process.execPath, [cliEntrypoint(), "_runner", id], join(runDir, "runner.log"))
    return true
  })

export interface WorkerPolicy {
  readonly access: string
  readonly talk: string
  readonly group: string | null
  readonly allow_spawn: boolean
  readonly depth: number
}

export class CreateWorkerError extends Schema.TaggedError<
  CreateWorkerError,
  { readonly brand: unique symbol }
>()("CreateWorkerError", {
  reason: Schema.Literals(["exists", "agent_missing", "os"]),
  message: Schema.String,
}) {}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Create worker state, queue its first prompt, and spawn its runner. */
export const createWorker = (
  meta: WorkerMeta,
  prompt: string,
  policy: WorkerPolicy,
): Effect.Effect<WorkerRecord, CreateWorkerError, Spawner> =>
  Effect.gen(function* () {
    const runDir = workerRunDir(meta.id)
    yield* Effect.try({
      try: () => {
        mkdirSync(join(runDir, ".."), { recursive: true })
        mkdirSync(runDir)
      },
      catch: (error) =>
        new CreateWorkerError({
          reason: error instanceof Error && "code" in error && error.code === "EEXIST" ? "exists" : "os",
          message: errorMessage(error),
        }),
    })
    const owner = yield* currentOwner
    yield* Effect.try({
      try: () => {
        mkdirSync(join(runDir, "inbox"))
        writeMeta(runDir, meta)
        writeStatus(runDir, {
          ...initialStatus(meta.id, meta.effort),
          owner,
          access: policy.access,
          talk: policy.talk,
          group: policy.group,
          allow_spawn: policy.allow_spawn,
          depth: policy.depth,
        })
        inboxFile(runDir, "prompt", "md", prompt)
      },
      catch: (error) => new CreateWorkerError({ reason: "os", message: errorMessage(error) }),
    })
    const spawned = yield* spawnRunner(meta.id).pipe(
      Effect.mapError((error) => new CreateWorkerError({ reason: "os", message: errorMessage(error) })),
    )
    if (!spawned) return yield* new CreateWorkerError({ reason: "agent_missing", message: meta.backend })
    return {
      type: "worker",
      id: meta.id,
      backend: meta.backend,
      effort: meta.effort,
      model: meta.model,
      dir: runDir,
    }
  })

/** Plan explicit worker ids for a fan-out; undefined when the name is invalid or taken. */
export const plannedIds = (
  name: string | undefined,
  efforts: ReadonlyArray<string>,
): Array<string> | undefined => {
  if (name === undefined) return []
  if (!validWorkerId(name)) return undefined
  const ids = efforts.length === 1 ? [name] : efforts.map((effort) => `${name}-${effort}`)
  if (new Set(ids).size !== ids.length) return undefined
  return ids.every((id) => validWorkerId(id) && !workerDirTaken(id)) ? ids : undefined
}

export const automaticId = (effort: string): string | undefined => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const id = `${effort}-${randomBytes(3).toString("hex")}`
    if (!workerDirTaken(id)) return id
  }
  return undefined
}

export const callerWorkerId = (): string | undefined => process.env["CLANKCTL_WORKER_ID"] || undefined

export const workerDepth = (): number => {
  const configured = process.env["CLANKCTL_DEPTH"]
  if (configured === undefined || !/^\s*[+-]?\d+\s*$/.test(configured)) return 0
  return Math.max(0, Number.parseInt(configured, 10))
}

/** Why the calling worker may not spawn another worker, if it may not. */
export const runForbiddenFromWorker = (): string | undefined => {
  const caller = callerWorkerId()
  if (caller === undefined) return undefined
  const status = loadStatusOnly(caller)
  if (status === undefined || !status.allow_spawn) return "workers may not spawn workers"
  if (status.depth + 1 > MAX_WORKER_SPAWN_DEPTH) return "worker spawn depth would exceed 2"
  return undefined
}

/** Bind a worker to the current harness process. */
export const bindWorkerOwner = (id: string): Effect.Effect<boolean, never, Spawner> =>
  Effect.gen(function* () {
    if (loadWorkerStatus(id) === undefined) return false
    // Finding the owner spawns processes. Read the status after it, or this write would undo a
    // turn that the runner finished meanwhile and leave the worker "running".
    const owner = yield* currentOwner
    const loaded = loadWorkerStatus(id)
    if (loaded === undefined) return false
    const previous = loaded[1].owner
    // The runner also writes status.json; skip the read-modify-write when nothing changes.
    if (previous?.pid === owner.pid && previous.start === owner.start) return true
    return tryWriteStatus(workerRunDir(id), { ...loaded[1], owner }) !== undefined
  })
