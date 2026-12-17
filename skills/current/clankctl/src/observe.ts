import { closeSync, fstatSync, openSync, readSync } from "node:fs"
import { join } from "node:path"

import { Clock, Effect } from "effect"

import type { Args } from "./args.ts"
import { backendFor } from "./backends/index.ts"
import { INBOX_POLL, TERMINAL_STATES, WAIT_INITIAL_POLL, WAIT_POLL } from "./domain/constants.ts"
import {
  type EffortStats,
  EventRecord,
  InspectRecord,
  StatsRecord,
  StatusRecord,
  ThrottleRecord,
  TurnRecord,
  WaitRecord,
} from "./domain/records.ts"
import { emit, emitObject, encodeRecord, fail, filterFields, writeStdoutLine } from "./output.ts"
import {
  fileLines,
  loadStatusOnly,
  loadWorkerStatus,
  publicStatus,
  queuedItems,
  readLastTurn,
  readTurns,
  splitLines,
  statusForId,
  workerExists,
  workerIds,
  workerRunDir,
} from "./store.ts"
import { throttleInfo } from "./throttle.ts"

export { commandWatch } from "./watch.ts"

const unknownWorker = (id: string) => fail("unknown_worker", `unknown worker id: ${id}`, 2, id)

const requireWorkers = Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
  for (const id of ids) if (!workerExists(id)) return yield* unknownWorker(id)
})

const statusRows = (ids: ReadonlyArray<string>) => ids.map(statusForId).filter((row) => row !== undefined)

const allStatuses = () =>
  workerIds()
    .map(loadWorkerStatus)
    .filter((row) => row !== undefined)
    .sort(([a], [b]) => b.created_at - a.created_at)
    .map(([meta, status]) => publicStatus(meta, status))

const statusTsv = (row: StatusRecord) =>
  [row.id, row.state, row.effort, row.turns, row.idle_for?.toFixed(1), row.last_tool, row.error]
    .map((value) => String(value ?? "").replace(/[\t\n]/g, " "))
    .join("\t")

export const commandStatus = Effect.fn("commandStatus")(function* (args: Args) {
  yield* requireWorkers(args.ids)
  const rows = args.ids.length ? statusRows(args.ids) : allStatuses()
  if (args.output_format === "tsv") {
    yield* writeStdoutLine("id\tstate\teffort\tturns\tidle_for\tlast_tool\terror")
    for (const row of rows) yield* writeStdoutLine(statusTsv(row))
    return 0
  }
  for (const row of rows) yield* emitObject(filterFields(encodeRecord(StatusRecord, row), args.fields))
  yield* emit(ThrottleRecord, { type: "throttle", ...throttleInfo() })
  return 0
})

const isTerminal = (row: StatusRecord) => row.state !== undefined && TERMINAL_STATES.has(row.state)
const monotonicMs = Clock.monotonicTimeNanos.pipe(Effect.map((ns) => Number(ns) / 1e6))

export const commandWait = Effect.fn("commandWait")(function* (args: Args) {
  yield* requireWorkers(args.ids)
  const deadline = (yield* monotonicMs) + args.timeout * 1000
  let interval = WAIT_INITIAL_POLL * 1000
  while (true) {
    const rows = statusRows(args.ids)
    const met =
      rows.length === args.ids.length && (args.wait_all ? rows.every(isTerminal) : rows.some(isTerminal))
    const remaining = deadline - (yield* monotonicMs)
    if (met || remaining <= 0) {
      for (const row of rows) yield* emit(StatusRecord, row)
      yield* emit(WaitRecord, { type: "wait", condition_met: met, timed_out: !met, ids: args.ids })
      if (!met) return yield* fail("timeout", "wait timeout", 124)
      return 0
    }
    yield* Effect.sleep(Math.min(interval, remaining))
    interval = Math.min(interval * 2, WAIT_POLL * 1000)
  }
})

export const commandResult = Effect.fn("commandResult")(function* (args: Args) {
  const id = args.worker_id
  yield* requireWorkers([id])
  const turn = readLastTurn(id)
  if (turn === undefined) return yield* fail("runtime", `no finished turn for worker: ${id}`, 1, id)
  if (args.json_output) yield* emit(TurnRecord, { type: "turn", ...turn })
  else yield* writeStdoutLine(turn.text)
  return 0
})

// Advance only through complete lines so a partial UTF-8 sequence survives the next poll.
const readCompleteLines = (path: string, offset: number) => {
  let next = offset
  try {
    const fd = openSync(path, "r")
    try {
      const data = Buffer.alloc(Math.max(0, fstatSync(fd).size - offset))
      const bytes = readSync(fd, data, 0, data.length, offset)
      const end = data.subarray(0, bytes).lastIndexOf(10) + 1
      next += end
      const text = new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, end))
      return { next, lines: splitLines(text) }
    } finally {
      closeSync(fd)
    }
  } catch {
    return { next, lines: [] }
  }
}

const usageInt = (usage: unknown, key: string): number => {
  const value: unknown = typeof usage === "object" && usage !== null ? Reflect.get(usage, key) : undefined
  return typeof value === "number" && Number.isInteger(value) ? value : 0
}

export const commandTail = Effect.fn("commandTail")(function* (args: Args) {
  const id = args.worker_id
  const loaded = loadWorkerStatus(id)
  if (!loaded) return yield* unknownWorker(id)
  const { projection } = backendFor(loaded[0].backend)
  const path = join(workerRunDir(id), "events.jsonl")
  let offset = 0
  let lastData: number | undefined
  while (true) {
    const { next, lines } = readCompleteLines(path, offset)
    offset = next
    for (const line of lines) {
      if (args.raw) yield* writeStdoutLine(line)
      else {
        const event = projection(line)
        if (event !== undefined) yield* emit(EventRecord, event)
      }
    }
    if (!args.follow) return 0
    const now = yield* monotonicMs
    if (lastData === undefined || lines.length) lastData = now
    const status = statusForId(id)
    if (status && isTerminal(status) && now - lastData >= 1000) return 0
    yield* Effect.sleep(INBOX_POLL * 1000)
  }
})

export const commandInspect = Effect.fn("commandInspect")(function* (args: Args) {
  const id = args.worker_id
  const loaded = loadWorkerStatus(id)
  if (!loaded) return yield* unknownWorker(id)
  const [meta, status] = loaded
  const { inspectActiveTurn, projection } = backendFor(meta.backend)
  const dir = workerRunDir(id)
  const lines = fileLines(join(dir, "events.jsonl"))
  const last = readLastTurn(id)
  const record = encodeRecord(InspectRecord, {
    ...publicStatus(meta, status),
    type: "inspect",
    meta,
    queued: queuedItems(dir),
    turn: status.state === "running" ? inspectActiveTurn(lines) : null,
    last_turn: last ? { ...last, text: [...last.text].slice(0, 2000).join("") } : null,
    recent: lines
      .slice(-args.events)
      .map(projection)
      .filter((event) => event !== undefined),
  })
  yield* emitObject(filterFields(record, args.fields))
  return 0
})

export const commandStats = Effect.fn("commandStats")(function* (args: Args) {
  if (args.ids.some((id) => !workerExists(id))) return yield* unknownWorker(args.ids[0] ?? "")
  const targets = args.ids.length ? args.ids : workerIds()
  const byState = new Map<string, number>()
  const byEffort = new Map<string, EffortStats>()
  const totals = { turns: 0, input_tokens: 0, output_tokens: 0, cached_tokens: 0, subagents: 0 }
  for (const id of targets) {
    const status = loadStatusOnly(id)
    if (!status) continue
    byState.set(status.state, (byState.get(status.state) ?? 0) + 1)
    totals.subagents += status.subagents.length
    const effort = { workers: 0, turns: 0, input_tokens: 0, output_tokens: 0, ...byEffort.get(status.effort) }
    effort.workers++
    for (const { usage } of readTurns(id)) {
      const input = usageInt(usage, "inputTokens")
      const output = usageInt(usage, "outputTokens")
      totals.input_tokens += input
      totals.output_tokens += output
      totals.cached_tokens += usageInt(usage, "cachedReadTokens")
      totals.turns++
      effort.turns++
      effort.input_tokens += input
      effort.output_tokens += output
    }
    byEffort.set(status.effort, effort)
  }
  yield* emit(StatsRecord, {
    type: "stats",
    workers: targets.length,
    ...totals,
    by_state: Object.fromEntries(byState),
    by_effort: Object.fromEntries(byEffort),
    throttle: throttleInfo(),
  })
  return 0
})

export const commandLogs = Effect.fn("commandLogs")(function* (args: Args) {
  yield* requireWorkers([args.worker_id])
  const lines = fileLines(join(workerRunDir(args.worker_id), "runner.log"))
  for (const line of lines.slice(-args.lines)) yield* writeStdoutLine(line)
  return 0
})
