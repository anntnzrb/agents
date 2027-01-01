// Verify pure logic exposed by the clankctl modules.
import { describe, expect, test } from "bun:test"

import { classify } from "../src/backends/devin/gate.ts"
import { EFFORT_MODELS } from "../src/backends/devin/models.ts"
import { EFFORTS } from "../src/domain/constants.ts"
import {
  decodeWorkerMeta,
  decodeWorkerStatus,
  encodeWorkerStatus,
  makeWorkerStatus,
  type WorkerStatus,
} from "../src/domain/records.ts"
import { talkTargetAllowed } from "../src/messaging.ts"
import { ownerExcluded } from "../src/procs.ts"
import { decreasedLimit, increasedLimit } from "../src/throttle.ts"

const noLookup = (): WorkerStatus | undefined => undefined

describe("pure logic", () => {
  test("effort models cover the closed effort domain", () => {
    expect(Object.keys(EFFORT_MODELS)).toEqual([...EFFORTS])
    expect(EFFORT_MODELS).toEqual({
      low: "swe-2-1-low",
      medium: "swe-2-1-medium",
      high: "swe-2-1-high",
      xhigh: "swe-2-1-xhigh",
      max: "swe-2-1-max",
    })
  })

  test("rate limit classification reads minute and second resets", () => {
    expect(classify("Reached free model rate limit. Your limit will reset in 45 seconds")).toEqual({
      _tag: "rate",
      resetSeconds: 45,
    })
    expect(classify("Reached free model rate limit. Your limit will reset in 1 second")).toEqual({
      _tag: "rate",
      resetSeconds: 1,
    })
    expect(classify("rate limit hit; reset in 26 minutes")).toEqual({
      _tag: "rate",
      resetSeconds: 1560,
    })
    expect(classify("rate limit hit; reset in 0 minutes")).toEqual({
      _tag: "rate",
      resetSeconds: 0,
    })
    expect(classify("rate limit hit")).toEqual({ _tag: "rate", resetSeconds: 180 })
    expect(classify("connection timed out")).toEqual({ _tag: "transient" })
    expect(classify("permission denied")).toBeUndefined()
  })

  test("persisted launch metadata rejects unknown backends and unsafe model ids", () => {
    const meta = {
      id: "worker",
      backend: "devin",
      effort: "low",
      model: EFFORT_MODELS.low,
      cwd: ".",
      created_at: 1,
      timeout: 8,
      idle_timeout: 2,
    } as const
    expect(decodeWorkerMeta(JSON.stringify(meta))).toEqual(meta)
    expect(decodeWorkerMeta(JSON.stringify({ ...meta, backend: "pi", model: null }))).toMatchObject({
      model: null,
    })
    expect(decodeWorkerMeta(JSON.stringify({ ...meta, model: "a b; rm -rf /" }))).toBeUndefined()
    expect(decodeWorkerMeta(JSON.stringify({ ...meta, backend: "codex" }))).toBeUndefined()
  })

  test("status record decoding round trip", () => {
    const status = makeWorkerStatus("worker", {
      state: "running",
      session_id: "session-1",
      runner_pid: 1234,
      runner_start: "start-token",
      turns: 2,
      tokens: { input: 11, output: 8 },
      stop_reason: null,
      error: null,
      updated_at: 12.5,
      effort: "high",
      access: "read",
      talk: "mesh",
      group: "team",
      allow_spawn: true,
      depth: 1,
    })
    expect(decodeWorkerStatus(encodeWorkerStatus(status), "worker")).toEqual(status)
  })

  test("status record decode failure uses default state", () => {
    const decoded = decodeWorkerStatus("not json", "missing-worker")
    expect(decoded.id).toBe("missing-worker")
    expect(decoded.state).toBe("pending")
  })

  test("talk policy none parent and mesh", () => {
    const silent = makeWorkerStatus("silent", { talk: "none" })
    expect(talkTargetAllowed(silent, "parent", noLookup)).toBe(false)

    const parentOnly = makeWorkerStatus("parent-only", { talk: "parent" })
    expect(talkTargetAllowed(parentOnly, "parent", noLookup)).toBe(true)
    expect(talkTargetAllowed(parentOnly, "peer", noLookup)).toBe(false)

    const caller = makeWorkerStatus("caller", { talk: "mesh", group: "team" })
    const loadPeer = (id: string): WorkerStatus => makeWorkerStatus(id, { group: "team" })
    expect(talkTargetAllowed(caller, "peer", loadPeer)).toBe(true)
    expect(talkTargetAllowed(caller, "parent", loadPeer)).toBe(true)

    const loadOutsider = (id: string): WorkerStatus => makeWorkerStatus(id, { group: "other" })
    expect(talkTargetAllowed(caller, "peer", loadOutsider)).toBe(false)
  })

  test("throttle decrease halves the active limit", () => {
    const limit = 8
    const active = 4
    const minimum = 1
    expect(decreasedLimit(limit, active)).toBe(Math.floor(active / 2))
    expect(decreasedLimit(limit, 0)).toBe(minimum)
  })

  test("throttle increase adds one until the ceiling", () => {
    const initialLimit = 1
    const ceiling = 3
    expect(increasedLimit(initialLimit, ceiling)).toBe(initialLimit + 1)
    expect(increasedLimit(ceiling, ceiling)).toBe(ceiling)
  })

  test("owner walk skips launchers including nix wrappers", () => {
    // Skip shells, uv, bun, node, and Nix-wrapped launchers when looking for the owner.
    for (const name of [
      "bash",
      "uv",
      ".uv-wrapped",
      "/nix/store/x/bin/.uv-wrapped",
      "python3.14",
      "bun",
      "bunx",
      "node",
      ".bun-wrapped",
    ]) {
      expect(ownerExcluded(name), name).toBe(true)
    }
    for (const name of ["claude", "codex", "omp", "fakeharness"]) {
      expect(ownerExcluded(name), name).toBe(false)
    }
  })
})
