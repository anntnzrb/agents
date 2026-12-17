// Verify inspection, streaming, logs, statistics, and compact output.
import { describe, expect, test } from "bun:test"

import {
  EXIT_SUCCESS,
  EXPECTED_INPUT_TOKENS,
  EXPECTED_OUTPUT_TOKENS,
  EXPECTED_WORKER_COUNT,
  type Harness,
  type JsonObject,
  POLL_INTERVAL_MS,
  decodeJsonObject,
  intField,
  isJsonObject,
  listField,
  objectField,
  requiredField,
  sleepMs,
  strField,
  useHarness,
  waitForFileState,
} from "./support/harness.ts"

/** Wait until the worker's event log holds a tool call of its running turn. */
const waitForInspectedTool = (h: Harness, workerId: string, timeoutMs: number): void => {
  const deadline = performance.now() + timeoutMs
  while (performance.now() < deadline) {
    const inspected = h.invoke("inspect", workerId, "--events", "5")
    const rows = inspected.exitCode === EXIT_SUCCESS ? inspected.jsonLines() : []
    const turn = rows[0]?.["turn"]
    if (isJsonObject(turn) && Array.isArray(turn["tools"]) && turn["tools"].length > 0) return
    sleepMs(POLL_INTERVAL_MS)
  }
  throw new Error(`${workerId} recorded no tool call within ${timeoutMs}ms`)
}

describe("cockpit", () => {
  const harness = useHarness()

  test("tail projection skips thought chunks", () => {
    const h = harness()
    const workerId = h.start("tail me")
    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)

    const raw = h.invoke("tail", workerId, "--raw")
    expect(raw.exitCode, raw.stderr).toBe(EXIT_SUCCESS)
    expect(raw.stdout).toContain("agent_thought_chunk")

    const projected = h.invoke("tail", workerId)
    expect(projected.exitCode, projected.stderr).toBe(EXIT_SUCCESS)
    const rows = projected.jsonLines()
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.map((row) => strField(row, "kind"))).not.toContain("agent_thought_chunk")
    const messageTexts = rows
      .filter((row) => strField(row, "kind") === "agent_message_chunk")
      .map((row) => strField(row, "text"))
    expect(messageTexts.some((text) => text.includes("ECHO: tail me"))).toBe(true)
  })

  test("inspect running turn shows tools and queue", () => {
    const h = harness()
    const workerId = h.start("SLEEP 5 inspect me")
    const running = waitForFileState(h, workerId, ["running"], 5_000)
    const runnerPid = intField(running, "runner_pid")
    // The runner records the fake's tool call after it reports `running`; stop it
    // only once that event is logged, or a loaded machine inspects an empty turn.
    waitForInspectedTool(h, workerId, 5_000)
    process.kill(runnerPid, "SIGSTOP")
    let inspected
    try {
      const sent = h.invoke("send", workerId, "--prompt", "queued steer")
      expect(sent.exitCode, sent.stderr).toBe(EXIT_SUCCESS)
      inspected = h.invoke("inspect", workerId, "--events", "5")
    } finally {
      process.kill(runnerPid, "SIGCONT")
    }
    expect(inspected.exitCode, inspected.stderr).toBe(EXIT_SUCCESS)
    const rows = inspected.jsonLines()
    expect(rows.length).toBeGreaterThan(0)
    const row = rows[0] ?? {}
    expect(strField(row, "type")).toBe("inspect")
    const tools = listField(objectField(row, "turn"), "tools")
    expect(tools.length).toBeGreaterThan(0)
    const firstTool = tools[0]
    if (!isJsonObject(firstTool)) throw new Error(`tool is not an object: ${JSON.stringify(firstTool)}`)
    expect(strField(firstTool, "title")).toBe("fake tool")
    const previews = listField(row, "queued")
      .filter(isJsonObject)
      .map((item) => strField(item, "preview"))
    expect(previews.some((preview) => preview.includes("queued steer"))).toBe(true)
    expect(Array.isArray(requiredField(row, "recent"))).toBe(true)
  })

  test("watch until done emits state and turn events", async () => {
    const h = harness()
    const watcher = Bun.spawn({
      cmd: h.command("watch", "--interval", "0.1", "--until-done"),
      env: h.environment(),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    })
    const output = Promise.all([new Response(watcher.stdout).text(), new Response(watcher.stderr).text()])
    const workerId = h.start("SLEEP 2 watch me")
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      watcher.kill("SIGKILL")
    }, 8_000)
    const exitCode = await watcher.exited
    clearTimeout(timer)
    const [stdout, stderr] = await output
    if (timedOut) throw new Error("watch --until-done did not exit")
    expect(exitCode, stderr).toBe(EXIT_SUCCESS)
    const rows: JsonObject[] = stdout
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map(decodeJsonObject)
    const events = rows.filter((row) => row["type"] === "event").map((row) => strField(row, "event"))
    expect(events, JSON.stringify(rows)).toContain("state")
    expect(events, JSON.stringify(rows)).toContain("turn")
    expect(rows.some((row) => row["id"] === workerId)).toBe(true)
  })

  test("stats totals match fake usage", () => {
    const h = harness()
    const first = h.start("stats one")
    const second = h.start("stats two")
    h.waitAll(first, second)

    const stats = h.invoke("stats")
    expect(stats.exitCode, stats.stderr).toBe(EXIT_SUCCESS)
    const rows = stats.jsonLines()
    expect(rows.length).toBeGreaterThan(0)
    const row = rows[0] ?? {}
    expect(intField(row, "workers")).toBe(EXPECTED_WORKER_COUNT)
    expect(intField(row, "turns")).toBe(EXPECTED_WORKER_COUNT)
    expect(intField(row, "input_tokens")).toBe(EXPECTED_INPUT_TOKENS)
    expect(intField(row, "output_tokens")).toBe(EXPECTED_OUTPUT_TOKENS)
    expect(intField(row, "cached_tokens")).toBe(0)
    const xhigh = objectField(objectField(row, "by_effort"), "xhigh")
    expect(intField(xhigh, "turns")).toBe(EXPECTED_WORKER_COUNT)
    expect(Object.hasOwn(objectField(row, "throttle"), "limit")).toBe(true)
  })

  test("logs print runner output", () => {
    const h = harness()
    const workerId = h.start("logs please")
    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const logs = h.invoke("logs", workerId, "--lines", "20")
    expect(logs.exitCode, logs.stderr).toBe(EXIT_SUCCESS)
    expect(logs.stdout).toContain("fake devin acp ready")
  })

  test("doctor reports gate and thought levels", () => {
    const doctor = harness().invoke("doctor")
    expect(doctor.exitCode, doctor.stderr).toBe(EXIT_SUCCESS)
    const rows = doctor.jsonLines()
    expect(rows.length).toBeGreaterThan(0)
    const row = rows[0] ?? {}
    expect(strField(row, "type")).toBe("doctor")
    expect(objectField(row, "gate")["ok"]).toBe(true)
    const thought = objectField(objectField(row, "config_options"), "thought_level")
    expect(new Set(listField(thought, "values"))).toEqual(new Set(["low", "medium", "high", "xhigh", "max"]))
    expect(strField(row, "backend")).toBe("devin")
    expect(strField(row, "version")).toContain("devin 3000.17.16")
  })

  test("doctor lists only gate allowed models unless full", () => {
    const h = harness()
    const compact = h.invoke("doctor")
    expect(compact.exitCode, compact.stderr).toBe(EXIT_SUCCESS)
    const compactModel = objectField(objectField(compact.jsonLines()[0] ?? {}, "config_options"), "model")
    expect(listField(compactModel, "values")).toEqual(["swe-2-1-medium"])
    const full = h.invoke("doctor", "--full")
    expect(full.exitCode, full.stderr).toBe(EXIT_SUCCESS)
    const fullModel = objectField(objectField(full.jsonLines()[0] ?? {}, "config_options"), "model")
    expect(new Set(listField(fullModel, "values"))).toEqual(
      new Set(["swe-2-1-medium", "swe-2-1-priority", "claude-opus-5-5-medium"]),
    )
  })

  test("doctor paid model exits one", () => {
    const doctor = harness().invoke("doctor", { env: { FAKE_DEVIN_MODEL: "claude-opus-5-5" } })
    expect(doctor.exitCode).toBe(1)
    const rows = doctor.jsonLines()
    expect(rows.length).toBeGreaterThan(0)
    const last = rows.at(-1) ?? {}
    expect(strField(last, "type")).toBe("error")
    expect(strField(last, "code")).toBe("gate")
  })

  test("status fields and tsv output", () => {
    const h = harness()
    const workerId = h.start("status shape")
    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const filtered = h.invoke("status", workerId, "--fields", "state,effort")
    expect(filtered.exitCode, filtered.stderr).toBe(EXIT_SUCCESS)
    const row = filtered.jsonLines()[0] ?? {}
    expect(new Set(Object.keys(row))).toEqual(new Set(["type", "id", "state", "effort"]))

    const tsv = h.invoke("status", workerId, "--format", "tsv")
    expect(tsv.exitCode, tsv.stderr).toBe(EXIT_SUCCESS)
    const lines = tsv.stdout.split(/\r?\n/)
    expect(lines[0]).toBe("id\tstate\teffort\tturns\tidle_for\tlast_tool\terror")
    expect((lines[1] ?? "").split("\t")[0]).toBe(workerId)
  })

  test("result json has turn type", () => {
    const h = harness()
    const workerId = h.start("json result")
    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const result = h.invoke("result", workerId, "--json")
    expect(result.exitCode, result.stderr).toBe(EXIT_SUCCESS)
    const row = result.jsonLines()[0] ?? {}
    expect(strField(row, "type")).toBe("turn")
    expect(strField(row, "text")).toContain("ECHO: json result")
  })
})
