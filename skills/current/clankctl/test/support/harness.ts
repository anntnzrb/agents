// Shared harness for clankctl CLI tests: isolated homes, CLI invocation, and polling helpers.
import { afterEach, beforeEach, expect } from "bun:test"
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { schemaFailures } from "./schema.ts"

export type Json = null | boolean | number | string | Json[] | JsonObject
export type JsonObject = { [key: string]: Json }

export const SKILL_DIR = resolve(import.meta.dir, "..", "..")
const SOURCE_PATH = join(SKILL_DIR, "src", "main.ts")
/** The CLI bundled from the current source, so each spawn skips transpiling every module. Named `main.ts` because the CLI respawns that sibling. */
export const MAIN_PATH = join(SKILL_DIR, "node_modules", ".cache", "clankctl-test", "main.ts")
const bundlePath = `${MAIN_PATH}.${process.pid}`
const bundled = Bun.spawnSync([
  process.execPath,
  "build",
  "--target=bun",
  SOURCE_PATH,
  "--outfile",
  bundlePath,
])
if (bundled.exitCode !== 0) throw new Error(`could not bundle clankctl: ${bundled.stderr.toString()}`)
// Parallel test processes share the path; a rename never exposes a partial file.
renameSync(bundlePath, MAIN_PATH)
export const FAKE_DEVIN_PATH = join(SKILL_DIR, "test", "fakes", "fake-devin.ts")
export const FAKE_PI_PATH = join(SKILL_DIR, "test", "fakes", "fake-pi.ts")
export const EXIT_SUCCESS = 0
export const EXIT_USAGE = 2
export const EXIT_AGENT_MISSING = 127
export const EXIT_WAIT_TIMEOUT = 124
export const EXPECTED_FANOUT_COUNT = 2
export const EXPECTED_SESSION_NEW_COUNT = 1
export const EXPECTED_WORKER_COUNT = 2
export const EXPECTED_INPUT_TOKENS = 22
export const EXPECTED_OUTPUT_TOKENS = 16
export const THROTTLE_TEST_CEILING = 4
export const POLL_INTERVAL_MS = 50
export const DEFAULT_INVOKE_TIMEOUT_MS = 10_000

const SCRUBBED_ENV = [
  "CLANKCTL_MAX_ACTIVE",
  "FAKE_DEVIN_MODEL",
  "FAKE_DEVIN_SUBAGENT_MODEL",
  "CLANKCTL_OWNER_PID",
  "CLANKCTL_OWNER_POLL",
  "CLANKCTL_RATE_LIMIT_EXTRA",
  "CLANKCTL_TRANSIENT_DELAYS",
  "CLANKCTL_THROTTLE_WINDOWS",
  "CLANKCTL_WORKER_ID",
  "CLANKCTL_DEPTH",
  "DEVIN_REFUSAL_FALLBACK",
  "DEVIN_MODEL",
  "DEVIN_PROCESS_MODEL",
  "CLANKCTL_PI",
  "FAKE_PI_STATE",
  "PI_SESSION_ID",
  "PI_SESSION_FILE",
  "PI_PROVIDER",
  "PI_MODEL",
  "PI_REASONING_LEVEL",
] as const

/** Every stdout record carrying a `type`, across all tests in this process. */
export const STDOUT_RECORDS: JsonObject[] = []
/** Every harness home created in this process. */
export const HARNESS_HOMES: string[] = []

export const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const isPlainInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value)

export const decodeJsonObject = (text: string): JsonObject => {
  const value: unknown = JSON.parse(text)
  if (!isJsonObject(value)) throw new Error(`expected a JSON object: ${JSON.stringify(text)}`)
  return value
}

const describe = (value: unknown): string => JSON.stringify(value)

export const requiredField = (obj: JsonObject, key: string): Json => {
  const value = obj[key]
  if (!Object.hasOwn(obj, key) || value === undefined)
    throw new Error(`missing key ${key} in ${describe(obj)}`)
  return value
}

export const strField = (obj: JsonObject, key: string): string => {
  const value = requiredField(obj, key)
  if (typeof value !== "string") throw new Error(`expected ${key} to be a string in ${describe(obj)}`)
  return value
}

export const intField = (obj: JsonObject, key: string): number => {
  const value = requiredField(obj, key)
  if (!isPlainInt(value)) throw new Error(`expected ${key} to be an int in ${describe(obj)}`)
  return value
}

export const objectField = (obj: JsonObject, key: string): JsonObject => {
  const value = requiredField(obj, key)
  if (!isJsonObject(value)) throw new Error(`expected ${key} to be an object in ${describe(obj)}`)
  return value
}

export const listField = (obj: JsonObject, key: string): Json[] => {
  const value = requiredField(obj, key)
  if (!Array.isArray(value)) throw new Error(`expected ${key} to be a list in ${describe(obj)}`)
  return value
}

const parseJsonLines = (text: string): JsonObject[] =>
  text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .map(decodeJsonObject)

export class CliResult {
  constructor(
    readonly exitCode: number,
    readonly stdout: string,
    readonly stderr: string,
  ) {}

  jsonLines(): JsonObject[] {
    return parseJsonLines(this.stdout)
  }
}

export class InvokeTimeout extends Error {}

export interface InvokeOptions {
  readonly env?: Readonly<Record<string, string>>
  readonly input?: string
  readonly timeoutMs?: number
}

const collectRecords = (stdout: string): void => {
  for (const line of stdout.split(/\r?\n/)) {
    try {
      const row = decodeJsonObject(line)
      if (Object.hasOwn(row, "type")) STDOUT_RECORDS.push(row)
    } catch {
      continue
    }
  }
}

const SAFE_WORD = /^[\w@%+=:,./-]+$/

/** Quote one word with POSIX shell rules, like Python's `shlex.quote`. */
export const shellQuote = (word: string): string =>
  word !== "" && SAFE_WORD.test(word) ? word : `'${word.replaceAll("'", `'"'"'`)}'`

export const sleepMs = (ms: number): void => Bun.sleepSync(ms)

const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8")
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined
    throw cause
  }
}

let cachedSchemaRecords: JsonObject | null | undefined

export class Harness {
  readonly tmpPath: string
  readonly home: string
  readonly fakeState: string
  readonly env: Record<string, string>
  readonly recordStart = STDOUT_RECORDS.length

  constructor() {
    this.tmpPath = realpathSync(mkdtempSync(join(tmpdir(), "clankctl-test-")))
    this.home = join(this.tmpPath, "clankctl-home")
    this.fakeState = join(this.tmpPath, "fake-devin-state")
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value
    }
    for (const key of SCRUBBED_ENV) delete env[key]
    HARNESS_HOMES.push(this.home)
    env["CLANKCTL_HOME"] = this.home
    env["FAKE_DEVIN_STATE"] = this.fakeState
    env["CLANKCTL_DEVIN"] = [process.execPath, FAKE_DEVIN_PATH].map(shellQuote).join(" ")
    env["CLANKCTL_PI"] = [process.execPath, FAKE_PI_PATH].map(shellQuote).join(" ")
    env["FAKE_PI_STATE"] = join(this.tmpPath, "fake-pi-state")
    this.env = env
  }

  environment(env?: Readonly<Record<string, string>>): Record<string, string> {
    return { ...this.env, ...env }
  }

  command(...args: ReadonlyArray<string>): string[] {
    return [process.execPath, MAIN_PATH, ...args]
  }

  /** Run the CLI synchronously; throws InvokeTimeout when the hard timeout expires. */
  invoke(...argsAndOptions: ReadonlyArray<string | InvokeOptions>): CliResult {
    const args = argsAndOptions.filter((item): item is string => typeof item === "string")
    const options = argsAndOptions.find((item): item is InvokeOptions => typeof item !== "string") ?? {}
    const timeoutMs = options.timeoutMs ?? DEFAULT_INVOKE_TIMEOUT_MS
    const completed = Bun.spawnSync({
      cmd: this.command(...args),
      env: this.environment(options.env),
      stdin: options.input === undefined ? "ignore" : Buffer.from(options.input),
      stdout: "pipe",
      stderr: "pipe",
      timeout: timeoutMs,
      killSignal: "SIGKILL",
    })
    const stdout = completed.stdout.toString()
    const stderr = completed.stderr.toString()
    if (completed.exitedDueToTimeout === true) {
      throw new InvokeTimeout(`clankctl ${args.join(" ")} timed out after ${timeoutMs}ms\n${stderr}`)
    }
    collectRecords(stdout)
    return new CliResult(completed.exitCode ?? -1, stdout, stderr)
  }

  /** Run the CLI asynchronously; kills it and throws InvokeTimeout after the hard timeout. */
  async invokeAsync(...argsAndOptions: ReadonlyArray<string | InvokeOptions>): Promise<CliResult> {
    const args = argsAndOptions.filter((item): item is string => typeof item === "string")
    const options = argsAndOptions.find((item): item is InvokeOptions => typeof item !== "string") ?? {}
    const timeoutMs = options.timeoutMs ?? DEFAULT_INVOKE_TIMEOUT_MS
    const child = Bun.spawn({
      cmd: this.command(...args),
      env: this.environment(options.env),
      stdin: options.input === undefined ? "ignore" : Buffer.from(options.input),
      stdout: "pipe",
      stderr: "pipe",
    })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill("SIGKILL")
    }, timeoutMs)
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    clearTimeout(timer)
    if (timedOut)
      throw new InvokeTimeout(`clankctl ${args.join(" ")} timed out after ${timeoutMs}ms\n${stderr}`)
    collectRecords(stdout)
    return new CliResult(exitCode, stdout, stderr)
  }

  /** Start a worker with fast test timeouts and return its id. */
  start(prompt: string, ...extra: ReadonlyArray<string | InvokeOptions>): string {
    const result = this.invoke("run", "--timeout", "8", "--idle-timeout", "2", ...extra, "--prompt", prompt)
    expect(result.exitCode, result.stderr).toBe(EXIT_SUCCESS)
    const rows = result.jsonLines()
    expect(rows.length).toBeGreaterThan(0)
    return strField(rows[0] ?? {}, "id")
  }

  /** Join every named worker and check the CLI returned each status. */
  waitAll(...workerIds: ReadonlyArray<string>): void {
    const waited = this.invoke("wait", ...workerIds, "--all", "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    expect(
      waited
        .jsonLines()
        .slice(0, -1)
        .map((row) => strField(row, "id")),
    ).toEqual([...workerIds])
  }

  status(workerId: string): JsonObject {
    const result = this.invoke("status", workerId)
    expect(result.exitCode, result.stderr).toBe(EXIT_SUCCESS)
    const rows = result.jsonLines()
    expect(rows.length).toBeGreaterThan(0)
    return rows[0] ?? {}
  }

  runDir(workerId: string): string {
    return join(this.home, "runs", workerId)
  }

  statusFile(workerId: string): JsonObject | undefined {
    const raw = readText(join(this.runDir(workerId), "status.json"))
    return raw === undefined ? undefined : decodeJsonObject(raw)
  }

  events(workerId: string): JsonObject[] {
    const raw = readText(join(this.runDir(workerId), "events.jsonl"))
    return raw === undefined ? [] : parseJsonLines(raw)
  }

  workerIds(): string[] {
    const runs = join(this.home, "runs")
    if (!existsSync(runs)) return []
    return readdirSync(runs)
      .filter((name) => statSync(join(runs, name)).isDirectory())
      .sort()
  }

  runnerPid(workerId: string): number | undefined {
    const value = this.statusFile(workerId)?.["runner_pid"]
    return isPlainInt(value) ? value : undefined
  }

  /** Close every worker owned by the harness and wait for each runner to exit. */
  closeAll(): void {
    const workerIds = this.workerIds()
    const runnerPids = workerIds.map((id) => this.runnerPid(id))
    if (workerIds.length > 0) {
      try {
        this.invoke("close", ...workerIds, { timeoutMs: 5_000 })
      } catch (cause) {
        if (!(cause instanceof InvokeTimeout)) throw cause
      }
    }
    for (const workerId of workerIds) {
      try {
        waitForFileState(this, workerId, ["closed"], 2_000)
      } catch {
        continue
      }
    }
    // The runner writes "closed" just before it exits; wait for the exit itself.
    for (const pid of runnerPids) {
      if (pid !== undefined) waitForPidDeath(pid, 5_000)
    }
  }

  /** The `records` map from the unbundled `schema` command, fetched once per process; null when unavailable. */
  schemaRecords(): JsonObject | null {
    if (cachedSchemaRecords !== undefined) return cachedSchemaRecords
    const completed = Bun.spawnSync({
      cmd: [process.execPath, SOURCE_PATH, "schema"],
      env: this.environment(),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: DEFAULT_INVOKE_TIMEOUT_MS,
    })
    let records: JsonObject | null = null
    if (completed.exitCode === EXIT_SUCCESS) {
      try {
        const [doc] = parseJsonLines(completed.stdout.toString())
        const value = doc?.["records"]
        records = isJsonObject(value) ? value : null
      } catch {
        records = null
      }
    }
    cachedSchemaRecords = records
    return records
  }

  cleanup(): void {
    rmSync(this.tmpPath, { recursive: true, force: true })
  }
}

/**
 * Register a fresh isolated harness per test. After each test, close every worker, then validate the
 * records that test emitted against the `schema` command so the schema contract holds regardless of
 * file execution order.
 */
export const useHarness = (): (() => Harness) => {
  let current: Harness | undefined
  beforeEach(() => {
    current = new Harness()
  })
  afterEach(() => {
    const harness = current
    current = undefined
    if (harness === undefined) return
    try {
      harness.closeAll()
      const records = harness.schemaRecords()
      if (records !== null) {
        expect(schemaFailures(records, STDOUT_RECORDS.slice(harness.recordStart))).toEqual([])
      }
    } finally {
      harness.cleanup()
    }
  })
  return () => {
    if (current === undefined) throw new Error("harness used outside a test")
    return current
  }
}

export const readMessageEnvelopes = (harness: Harness): JsonObject[] => {
  const raw = readText(join(harness.home, "messages.jsonl"))
  return raw === undefined ? [] : parseJsonLines(raw)
}

const poll = <A>(timeoutMs: number, probe: () => A | undefined, failure: () => string): A => {
  const deadline = performance.now() + timeoutMs
  while (performance.now() < deadline) {
    const found = probe()
    if (found !== undefined) return found
    sleepMs(POLL_INTERVAL_MS)
  }
  throw new Error(failure())
}

export const waitForStatusField = (
  harness: Harness,
  workerId: string,
  key: string,
  wanted: Json,
  timeoutMs: number,
): JsonObject =>
  poll(
    timeoutMs,
    () => {
      const status = harness.statusFile(workerId)
      return status !== undefined && Bun.deepEquals(status[key], wanted) ? status : undefined
    },
    () => `${workerId} field ${key} did not become ${JSON.stringify(wanted)}`,
  )

export const throttleRecord = (result: CliResult): JsonObject => {
  const rows = result.jsonLines()
  expect(rows.length).toBeGreaterThan(0)
  const row = rows.at(-1) ?? {}
  expect(strField(row, "type")).toBe("throttle")
  return row
}

export const waitForFileState = (
  harness: Harness,
  workerId: string,
  wanted: ReadonlyArray<string>,
  timeoutMs: number,
): JsonObject => {
  let lastState = "missing"
  return poll(
    timeoutMs,
    () => {
      const status = harness.statusFile(workerId)
      if (status === undefined) return undefined
      lastState = strField(status, "state")
      return wanted.includes(lastState) ? status : undefined
    },
    () => `${workerId} state ${lastState}; wanted ${JSON.stringify([...wanted].sort())}`,
  )
}

export const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (cause) {
    return cause instanceof Error && "code" in cause && cause.code === "EPERM"
  }
}

export const waitForPidDeath = (pid: number, timeoutMs: number): void => {
  poll(
    timeoutMs,
    () => (pidAlive(pid) ? undefined : true),
    () => `process ${pid} did not exit`,
  )
}

export const waitForTurnCount = (
  harness: Harness,
  workerId: string,
  count: number,
  timeoutMs: number,
): JsonObject =>
  poll(
    timeoutMs,
    () => {
      const status = harness.statusFile(workerId)
      return status !== undefined && intField(status, "turns") >= count ? status : undefined
    },
    () => `${workerId} did not finish turn ${count}`,
  )

export const eventMethods = (events: ReadonlyArray<JsonObject>): string[] => {
  const methods: string[] = []
  for (const event of events) {
    const message = event["msg"]
    if (!isJsonObject(message)) continue
    const method = message["method"]
    if (typeof method === "string") methods.push(method)
  }
  return methods
}
