// Verify slot serialization and adaptive concurrency control.
import { describe, expect, test } from "bun:test"

import {
  EXIT_SUCCESS,
  THROTTLE_TEST_CEILING,
  intField,
  sleepMs,
  strField,
  throttleRecord,
  useHarness,
  waitForFileState,
} from "./support/harness.ts"

describe("throttle", () => {
  const harness = useHarness()

  test("max active one serializes workers", () => {
    const h = harness()
    h.env["CLANKCTL_MAX_ACTIVE"] = "1"
    const first = h.start("SLEEP 1 slot holder")
    const second = h.start("waiting for slot")
    waitForFileState(h, first, ["running"], 5_000)

    const secondStatus = h.statusFile(second)
    expect(secondStatus).toBeDefined()
    expect(strField(secondStatus ?? {}, "state")).toBe("pending")

    const waited = h.invoke("wait", first, second, "--all", "--timeout", "8", { timeoutMs: 10_000 })
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const rows = waited.jsonLines()
    expect(new Set(rows.slice(0, -1).map((row) => strField(row, "state")))).toEqual(new Set(["idle"]))
  })

  test("adaptive throttle decreases blocks and recovers", () => {
    const h = harness()
    const env = { CLANKCTL_MAX_ACTIVE: "4", CLANKCTL_THROTTLE_WINDOWS: "0.5,1" }
    const rateIds: string[] = []
    for (let index = 0; index < 3; index += 1) {
      const started = h.invoke(
        "run",
        "--timeout",
        "8",
        "--idle-timeout",
        "2",
        "--prompt",
        `RATELIMIT burst ${index}`,
        {
          env,
        },
      )
      expect(started.exitCode, started.stderr).toBe(EXIT_SUCCESS)
      rateIds.push(strField(started.jsonLines()[0] ?? {}, "id"))
    }
    for (const workerId of rateIds) waitForFileState(h, workerId, ["parked"], 5_000)
    const throttle = throttleRecord(h.invoke("status", { env }))
    expect(intField(throttle, "limit")).toBeLessThan(THROTTLE_TEST_CEILING)

    const sleeper = h.start("SLEEP 1 throttle holder", { env })
    waitForFileState(h, sleeper, ["running"], 5_000)
    const blocked = h.start("blocked worker", { env })
    sleepMs(300)
    const blockedStatus = h.statusFile(blocked)
    expect(blockedStatus).toBeDefined()
    expect(strField(blockedStatus ?? {}, "state")).toBe("pending")

    const waited = h.invoke("wait", sleeper, blocked, "--all", "--timeout", "8", { timeoutMs: 10_000, env })
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const deadline = performance.now() + 4_000
    let recovered = 1
    while (performance.now() < deadline) {
      recovered = intField(throttleRecord(h.invoke("status", { env })), "limit")
      if (recovered > 1) break
      sleepMs(200)
    }
    expect(recovered).toBeGreaterThan(1)
  })
})
