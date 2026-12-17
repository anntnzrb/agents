import { join } from "node:path"

import { Clock, Effect } from "effect"

import type { Args } from "./args.ts"
import { backendFor } from "./backends/index.ts"
import { TERMINAL_STATES, WATCH_QUIET_FIRST, WATCH_QUIET_REPEAT } from "./domain/constants.ts"
import { EventRecord } from "./domain/records.ts"
import { readMessages } from "./messaging.ts"
import { emit, fail } from "./output.ts"
import {
  fileLines,
  loadStatusOnly,
  loadWorkerStatus,
  readLastTurn,
  workerExists,
  workerIds,
  workerRunDir,
} from "./store.ts"

interface Snapshot {
  state: string | undefined
  turns: number
  tools: number
  quietNext: number
}

const toolsFor = (id: string) => {
  const meta = loadWorkerStatus(id)?.[0]
  return meta ? backendFor(meta.backend).toolEvents(fileLines(join(workerRunDir(id), "events.jsonl"))) : []
}

const snapshot = (id: string): Snapshot => {
  const status = loadStatusOnly(id)
  return {
    state: status?.state,
    turns: status?.turns ?? 0,
    tools: status ? toolsFor(id).length : 0,
    quietNext: WATCH_QUIET_FIRST,
  }
}

const scanWorker = Effect.fnUntraced(function* (id: string, previous: Snapshot) {
  const status = loadStatusOnly(id)
  if (!status) return false
  const ts = (yield* Clock.currentTimeMillis) / 1000
  const { state, turns, last_event_at } = status
  if (previous.state !== undefined && previous.state !== state) {
    yield* emit(EventRecord, { type: "event", ts, id, event: "state", from: previous.state, to: state })
  }
  previous.state = state
  if (turns > previous.turns) {
    const turn = readLastTurn(id)
    if (turn)
      yield* emit(EventRecord, {
        type: "event",
        ts,
        id,
        event: "turn",
        stop_reason: turn.stop_reason,
        error: turn.error,
        tokens: turn.usage,
      })
    previous.turns = turns
  }
  const titles = toolsFor(id)
  for (const title of titles.slice(previous.tools)) {
    yield* emit(EventRecord, { type: "event", ts, id, event: "tool", title })
  }
  previous.tools = titles.length
  if (state !== "running") previous.quietNext = WATCH_QUIET_FIRST
  else if (last_event_at !== null && ts - last_event_at >= previous.quietNext) {
    const idle_for = ts - last_event_at
    yield* emit(EventRecord, { type: "event", ts, id, event: "quiet", idle_for })
    previous.quietNext = idle_for + WATCH_QUIET_REPEAT
  }
  return TERMINAL_STATES.has(state)
})

export const commandWatch = Effect.fn("commandWatch")(function* (args: Args) {
  for (const id of args.ids) {
    if (!workerExists(id)) return yield* fail("unknown_worker", `unknown worker id: ${id}`, 2, id)
  }
  const watched = new Map<string, Snapshot>()
  for (const id of args.ids.length ? args.ids : workerIds()) watched.set(id, snapshot(id))
  let messageCount = readMessages().length
  while (true) {
    if (!args.ids.length) {
      for (const id of workerIds()) if (!watched.has(id)) watched.set(id, snapshot(id))
    }
    let allTerminal = watched.size > 0
    for (const [id, previous] of watched) {
      if (!(yield* scanWorker(id, previous))) allTerminal = false
    }
    const messages = readMessages()
    for (const message of messages.slice(messageCount)) {
      yield* emit(EventRecord, {
        type: "event",
        ts: (yield* Clock.currentTimeMillis) / 1000,
        event: "message",
        id: message.id,
        from: message.from,
        to: message.to,
        preview: [...message.body].slice(0, 120).join(""),
      })
    }
    messageCount = messages.length
    if (args.until_done && allTerminal) return 0
    yield* Effect.sleep(args.interval * 1000)
  }
})
