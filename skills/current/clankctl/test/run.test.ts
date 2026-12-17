// Verify worker launch, effort mapping, model gates, and process isolation.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import {
  EXIT_AGENT_MISSING,
  EXIT_SUCCESS,
  EXIT_USAGE,
  EXPECTED_FANOUT_COUNT,
  decodeJsonObject,
  eventMethods,
  isJsonObject,
  listField,
  strField,
  useHarness,
} from "./support/harness.ts"

describe("run", () => {
  const harness = useHarness()

  for (const args of [[], ["--backend", "devin"]]) {
    test(`${args.length ? "explicit" : "default"} backend persists and appears in worker, status and inspect`, () => {
      const h = harness()
      const run = h.invoke("run", ...args, "--timeout", "8", "--prompt", "backend probe")
      expect(run.exitCode, run.stderr).toBe(EXIT_SUCCESS)
      const worker = run.jsonLines()[0] ?? {}
      expect(worker).toMatchObject({ type: "worker", backend: "devin" })
      const id = strField(worker, "id")
      const meta = decodeJsonObject(readFileSync(join(h.runDir(id), "meta.json"), "utf8"))
      expect(meta["backend"]).toBe("devin")
      h.waitAll(id)
      expect(h.status(id)).toMatchObject({ type: "status", backend: "devin" })
      const inspect = h.invoke("inspect", id)
      expect(inspect.exitCode, inspect.stderr).toBe(EXIT_SUCCESS)
      expect(inspect.jsonLines()[0]).toMatchObject({ type: "inspect", backend: "devin" })
    })
  }

  test("unsupported backend is a usage error before worker creation", () => {
    const h = harness()
    const result = h.invoke("run", "--backend", "codex", "--prompt", "unsupported backend")
    expect(result.exitCode).toBe(EXIT_USAGE)
    expect(result.jsonLines().at(-1)).toMatchObject({ type: "error", code: "usage" })
    expect(h.workerIds()).toEqual([])
  })

  test("run wait result happy path", () => {
    const h = harness()
    const workerId = h.start("say hello")
    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const waitedRows = waited.jsonLines()
    expect(waitedRows.length).toBeGreaterThan(0)
    expect(strField(waitedRows[0] ?? {}, "state")).toBe("idle")

    const result = h.invoke("result", workerId)
    expect(result.exitCode, result.stderr).toBe(EXIT_SUCCESS)
    expect(result.stdout).toContain("ECHO: say hello")
    expect(result.stdout).toContain("model=swe-2-1-xhigh")
  })

  test("effort model mapping", () => {
    const h = harness()
    const cases = [
      ["low", "swe-2-1-low"],
      ["medium", "swe-2-1-medium"],
      ["high", "swe-2-1-high"],
      ["xhigh", "swe-2-1-xhigh"],
      ["max", "swe-2-1-max"],
    ] as const
    const workerIds: string[] = []
    for (const [effort, model] of cases) {
      const result = h.invoke(
        "run",
        "--timeout",
        "8",
        "--idle-timeout",
        "2",
        "--effort",
        effort,
        "--prompt",
        "mapping check",
      )
      expect(result.exitCode, result.stderr).toBe(EXIT_SUCCESS)
      const rows = result.jsonLines()
      expect(rows.length).toBeGreaterThan(0)
      expect(strField(rows[0] ?? {}, "model")).toBe(model)
      workerIds.push(strField(rows[0] ?? {}, "id"))
    }
    h.waitAll(...workerIds)
  })

  test("unknown effort is usage error", () => {
    const result = harness().invoke("run", "--effort", "paid", "--prompt", "nope")
    expect(result.exitCode).toBe(EXIT_USAGE)
  })

  test("multiple efforts fan out and wait all", () => {
    const h = harness()
    const result = h.invoke(
      "run",
      "--name",
      "fan",
      "--timeout",
      "8",
      "--idle-timeout",
      "2",
      "--effort",
      "low",
      "--effort",
      "max",
      "--prompt",
      "fan-out work",
    )
    expect(result.exitCode, result.stderr).toBe(EXIT_SUCCESS)
    const rows = result.jsonLines()
    expect(rows.length).toBe(EXPECTED_FANOUT_COUNT)
    const ids = rows.map((row) => strField(row, "id"))
    expect(ids).toEqual(["fan-low", "fan-max"])
    expect(new Set(rows.map((row) => strField(row, "effort")))).toEqual(new Set(["low", "max"]))
    expect(new Set(rows.map((row) => strField(row, "model")))).toEqual(
      new Set(["swe-2-1-low", "swe-2-1-max"]),
    )

    const waited = h.invoke("wait", ...ids, "--all", "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const waitedRows = waited.jsonLines()
    expect(waitedRows.length).toBe(EXPECTED_FANOUT_COUNT + 1)
    expect(new Set(waitedRows.slice(0, -1).map((row) => strField(row, "state")))).toEqual(new Set(["idle"]))
    expect(strField(waitedRows.at(-1) ?? {}, "type")).toBe("wait")
  })

  test("missing devin binary exits 127", () => {
    const h = harness()
    const missing = join(h.tmpPath, "missing-devin")
    const result = h.invoke("run", "--prompt", "no binary", { env: { CLANKCTL_DEVIN: missing } })
    expect(result.exitCode).toBe(EXIT_AGENT_MISSING)
  })

  test("initial model gate failure sends no prompt", () => {
    const h = harness()
    const workerId = h.start("never send this", { env: { FAKE_DEVIN_MODEL: "claude-opus-5-5" } })
    const waited = h.invoke("wait", workerId, "--timeout", "8")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const status = h.status(workerId)
    expect(strField(status, "state")).toBe("failed")
    expect(strField(status, "error").startsWith("model gate")).toBe(true)
    expect(eventMethods(h.events(workerId))).not.toContain("session/prompt")
  })

  test("mid turn paid model switch fails worker", () => {
    const h = harness()
    const workerId = h.start("PAIDSWITCH during the turn")
    const waited = h.invoke("wait", workerId, "--timeout", "8")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const status = h.status(workerId)
    expect(strField(status, "state")).toBe("failed")
    const error = strField(status, "error")
    expect(error.startsWith("model gate")).toBe(true)
    expect(error).toContain("claude-opus-5-5")
  })

  test("subagent text filtering and status", () => {
    const h = harness()
    const workerId = h.start("SUBAGENT do the root work")
    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const result = h.invoke("result", workerId)
    expect(result.exitCode, result.stderr).toBe(EXIT_SUCCESS)
    expect(result.stdout).toContain("ECHO: SUBAGENT")
    expect(result.stdout).not.toContain("m1 narration")
    expect(result.stdout).not.toContain("subagent private text")
    const status = h.status(workerId)
    const subagents = listField(status, "subagents")
    expect(subagents.length).toBeGreaterThan(0)
    const subagent = subagents[0]
    if (!isJsonObject(subagent)) throw new Error("subagent entry is not an object")
    expect(strField(subagent, "id")).toBe("sub-1")
    expect(strField(subagent, "state")).toBe("completed")
  })

  test("paid subagent model trips gate", () => {
    const h = harness()
    const workerId = h.start("SUBAGENT paid worker", {
      env: { FAKE_DEVIN_SUBAGENT_MODEL: "claude-opus-5-5" },
    })
    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const status = h.status(workerId)
    expect(strField(status, "state")).toBe("failed")
    expect(strField(status, "error").startsWith("model gate: subagent=")).toBe(true)
  })

  test("process model and refusal env are sanitized", () => {
    const h = harness()
    const workerId = h.start("ENVCHECK process lease", { env: { DEVIN_REFUSAL_FALLBACK: "opus" } })
    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const result = h.invoke("result", workerId)
    expect(result.stdout).toContain("process_model=in-process")
    expect(result.stdout).toContain("refusal_fallback=unset")
  })

  test("transient error retries then succeeds", () => {
    const h = harness()
    const workerId = h.start("FLAKY eventually succeeds", {
      env: { CLANKCTL_TRANSIENT_DELAYS: "0.2,0.2,0.2" },
    })
    const waited = h.invoke("wait", workerId, "--timeout", "8")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const status = h.status(workerId)
    expect(strField(status, "state")).toBe("idle")
    const result = h.invoke("result", workerId)
    expect(result.stdout).toContain("ECHO: Continue the task")
  })
})
