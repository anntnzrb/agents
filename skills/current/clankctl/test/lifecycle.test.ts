// Verify worker state transitions, suspension, cleanup, and recovery.
import { describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import {
  EXIT_SUCCESS,
  EXIT_USAGE,
  EXIT_WAIT_TIMEOUT,
  EXPECTED_SESSION_NEW_COUNT,
  HARNESS_HOMES,
  MAIN_PATH,
  decodeJsonObject,
  eventMethods,
  intField,
  objectField,
  sleepMs,
  strField,
  useHarness,
  waitForFileState,
  waitForPidDeath,
  waitForTurnCount,
} from "./support/harness.ts"

const LAUNCH_SCRIPT = `const child = Bun.spawnSync(process.argv.slice(2), { stdio: ["inherit", "inherit", "inherit"] })
process.exit(child.exitCode ?? 1)
`

const HOLD_SCRIPT = `import { closeSync, openSync } from "node:fs"
const [out, ...command] = process.argv.slice(2)
const fd = openSync(out ?? "run.out", "w")
Bun.spawnSync(command, { stdio: ["inherit", fd, "inherit"] })
closeSync(fd)
await Bun.sleep(30_000)
`

describe("lifecycle", () => {
  const harness = useHarness()

  test("status fields model config and computed dead state", () => {
    const h = harness()
    const workerId = h.start("SLEEP 5 status probe")
    const running = waitForFileState(h, workerId, ["running"], 5_000)
    const runnerPid = intField(running, "runner_pid")

    const status = h.status(workerId)
    const required = [
      "id",
      "state",
      "session_id",
      "runner_pid",
      "turns",
      "last_event_at",
      "last_tool",
      "tokens",
      "stop_reason",
      "error",
      "park_until",
      "updated_at",
      "effort",
      "cwd",
      "age",
      "idle_for",
      "model_config",
    ]
    expect(required.filter((key) => !Object.hasOwn(status, key))).toEqual([])
    const tokens = objectField(status, "tokens")
    expect(Object.hasOwn(tokens, "input")).toBe(true)
    expect(Object.hasOwn(tokens, "output")).toBe(true)
    const modelConfig = objectField(status, "model_config")
    expect(strField(modelConfig, "model")).toBe("swe-2-1-medium")
    expect(strField(modelConfig, "thought_level")).toBe("xhigh")
    expect(strField(modelConfig, "speed")).toBe("standard")

    process.kill(runnerPid, "SIGTERM")
    waitForPidDeath(runnerPid, 3_000)
    const dead = h.status(workerId)
    expect(strField(dead, "state")).toBe("suspended")
  })

  test("cancel mid sleep resolves cancelled", () => {
    const h = harness()
    const workerId = h.start("SLEEP 5 cancel me")
    waitForFileState(h, workerId, ["running"], 5_000)

    const cancelled = h.invoke("cancel", workerId)
    expect(cancelled.exitCode, cancelled.stderr).toBe(EXIT_SUCCESS)
    const rows = cancelled.jsonLines()
    expect(rows.length).toBeGreaterThan(0)
    expect(strField(rows[0] ?? {}, "requested")).toBe("cancel")

    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const status = h.status(workerId)
    expect(strField(status, "stop_reason")).toBe("cancelled")
  })

  test("close then send respawns with session load", () => {
    const h = harness()
    const workerId = h.start("before close")
    const firstWait = h.invoke("wait", workerId, "--timeout", "5")
    expect(firstWait.exitCode, firstWait.stderr).toBe(EXIT_SUCCESS)
    const firstSession = strField(h.status(workerId), "session_id")

    const closed = h.invoke("close", workerId)
    expect(closed.exitCode, closed.stderr).toBe(EXIT_SUCCESS)
    const closeWait = h.invoke("wait", workerId, "--timeout", "5")
    expect(closeWait.exitCode, closeWait.stderr).toBe(EXIT_SUCCESS)
    const closedStatus = waitForFileState(h, workerId, ["closed"], 5_000)
    expect(strField(closedStatus, "state")).toBe("closed")

    const sent = h.invoke("send", workerId, "--prompt", "after close")
    expect(sent.exitCode, sent.stderr).toBe(EXIT_SUCCESS)
    const rows = sent.jsonLines()
    expect(rows.length).toBeGreaterThan(0)
    expect(strField(rows[0] ?? {}, "outcome")).toBe("revived")
    waitForTurnCount(h, workerId, 2, 5_000)
    const secondWait = h.invoke("wait", workerId, "--timeout", "5")
    expect(secondWait.exitCode, secondWait.stderr).toBe(EXIT_SUCCESS)
    expect(strField(h.status(workerId), "session_id")).toBe(firstSession)

    const methods = eventMethods(h.events(workerId))
    expect(methods.filter((method) => method === "session/new").length).toBe(EXPECTED_SESSION_NEW_COUNT)
    expect(methods).toContain("session/load")
    const result = h.invoke("result", workerId)
    expect(result.stdout).toContain("ECHO: after close")
  })

  test("rate limit parks then resumes", () => {
    const h = harness()
    const started = h.invoke(
      "run",
      "--timeout",
      "30",
      "--idle-timeout",
      "2",
      "--prompt",
      "RATELIMIT finish later",
      {
        env: { CLANKCTL_RATE_LIMIT_EXTRA: "1" },
      },
    )
    expect(started.exitCode, started.stderr).toBe(EXIT_SUCCESS)
    const rows = started.jsonLines()
    expect(rows.length).toBeGreaterThan(0)
    const workerId = strField(rows[0] ?? {}, "id")
    const parked = waitForFileState(h, workerId, ["parked"], 5_000)
    expect(strField(parked, "state")).toBe("parked")
    expect(parked["park_until"] ?? null).not.toBeNull()

    // A zero-minute reset parks only for the configured extra margin.
    const waited = h.invoke("wait", workerId, "--timeout", "10", { timeoutMs: 12_000 })
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    expect(strField(h.status(workerId), "state")).toBe("idle")
    const result = h.invoke("result", workerId)
    expect(result.stdout).toContain("ECHO: Continue the task")
  })

  test("hang fails as stalled", () => {
    const h = harness()
    const workerId = h.start("HANG forever")
    const waited = h.invoke("wait", workerId, "--timeout", "15", { timeoutMs: 17_000 })
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const status = h.status(workerId)
    expect(strField(status, "state")).toBe("failed")
    expect(strField(status, "error")).toContain("stalled")
  })

  test("crash fails with devin exited", () => {
    const h = harness()
    const workerId = h.start("CRASH immediately")
    const waited = h.invoke("wait", workerId, "--timeout", "8")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const status = h.status(workerId)
    expect(strField(status, "state")).toBe("failed")
    expect(strField(status, "error")).toContain("devin exited")
  })

  test("wait respects subsecond deadline", () => {
    // A short wait must not sleep past its deadline between status reads.
    const h = harness()
    const workerId = h.start("SLEEP 5 short wait")
    waitForFileState(h, workerId, ["running"], 5_000)
    const startedAt = performance.now()
    const waited = h.invoke("wait", workerId, "--timeout", "0.125", { timeoutMs: 3_000 })
    const elapsedMs = performance.now() - startedAt
    expect(waited.exitCode, waited.stderr).toBe(EXIT_WAIT_TIMEOUT)
    expect(elapsedMs).toBeLessThan(2_000)
  })

  test("wait timeout exits 124", () => {
    const h = harness()
    const workerId = h.start("SLEEP 5 wait timeout")
    waitForFileState(h, workerId, ["running"], 5_000)
    const waited = h.invoke("wait", workerId, "--timeout", "0.2", { timeoutMs: 3_000 })
    expect(waited.exitCode).toBe(EXIT_WAIT_TIMEOUT)
    expect(waited.jsonLines().length).toBeGreaterThan(0)
  })

  test("unknown id exits 2", () => {
    const h = harness()
    for (const args of [
      ["status", "missing-worker"],
      ["wait", "missing-worker"],
      ["result", "missing-worker"],
    ]) {
      const result = h.invoke(...args)
      expect(result.exitCode, args.join(" ")).toBe(EXIT_USAGE)
    }
  })

  test("rm refuses live runner and force removes", () => {
    const h = harness()
    const workerId = h.start("remove me")
    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const runDir = h.runDir(workerId)
    expect(statSync(runDir).isDirectory()).toBe(true)

    const refused = h.invoke("rm", workerId)
    expect(refused.exitCode).toBe(1)
    expect(statSync(runDir).isDirectory()).toBe(true)

    const removed = h.invoke("rm", workerId, "--force", { timeoutMs: 17_000 })
    expect(removed.exitCode, removed.stderr).toBe(EXIT_SUCCESS)
    expect(existsSync(runDir)).toBe(false)
  })

  test("rm removes several workers with removed records", () => {
    const h = harness()
    const first = h.start("remove first")
    const second = h.start("remove second")
    const waited = h.invoke("wait", first, second, "--all", "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const removed = h.invoke("rm", first, second, "--force", { timeoutMs: 17_000 })
    expect(removed.exitCode, removed.stderr).toBe(EXIT_SUCCESS)
    const rows = removed.jsonLines()
    expect(rows.map((row) => [strField(row, "type"), strField(row, "id")])).toEqual([
      ["removed", first],
      ["removed", second],
    ])
    expect(existsSync(h.runDir(first))).toBe(false)
    expect(existsSync(h.runDir(second))).toBe(false)
  })

  test("retry after stall requeues last turn", () => {
    const h = harness()
    const started = h.invoke("run", "--timeout", "8", "--idle-timeout", "0.5", "--prompt", "HANG retry me")
    expect(started.exitCode, started.stderr).toBe(EXIT_SUCCESS)
    const workerId = strField(started.jsonLines()[0] ?? {}, "id")
    const waited = h.invoke("wait", workerId, "--timeout", "8")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    expect(strField(h.status(workerId), "state")).toBe("failed")

    const retried = h.invoke("retry", workerId)
    expect(retried.exitCode, retried.stderr).toBe(EXIT_SUCCESS)
    const rows = retried.jsonLines()
    expect(strField(rows[0] ?? {}, "outcome")).toBe("woken")
    waitForFileState(h, workerId, ["running"], 5_000)
  })

  // ps reports a symlinked interpreter by its own name only on Linux.
  test.skipIf(process.platform !== "linux")("owner skips nix wrapped launcher", async () => {
    const h = harness()
    const binDir = join(h.tmpPath, "bin")
    mkdirSync(binDir)
    const wrapper = join(binDir, ".bun-wrapped")
    symlinkSync(process.execPath, wrapper)
    const ownerBin = join(binDir, "fakeharness")
    symlinkSync(process.execPath, ownerBin)
    const launchScript = join(h.tmpPath, "launch.ts")
    writeFileSync(launchScript, LAUNCH_SCRIPT)
    const holdScript = join(h.tmpPath, "hold.ts")
    writeFileSync(holdScript, HOLD_SCRIPT)
    const out = join(h.tmpPath, "run.out")
    const launch = [
      wrapper,
      launchScript,
      process.execPath,
      MAIN_PATH,
      "run",
      "--timeout",
      "8",
      "--prompt",
      "SLEEP 2 ECHOALL wrapped launcher",
    ]
    const owner = Bun.spawn({
      cmd: [ownerBin, holdScript, out, ...launch],
      env: { ...h.env, CLANKCTL_OWNER_POLL: "0.2" },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    })
    try {
      const deadline = performance.now() + 10_000
      while (performance.now() < deadline && !(existsSync(out) && readFileSync(out, "utf8").trim() !== "")) {
        sleepMs(100)
      }
      const workerId = strField(decodeJsonObject(readFileSync(out, "utf8").trim().split("\n")[0] ?? ""), "id")
      const status = waitForFileState(h, workerId, ["idle"], 10_000)
      expect(strField(objectField(status, "owner"), "name")).toBe("fakeharness")
      owner.kill("SIGKILL")
      await owner.exited
      waitForFileState(h, workerId, ["suspended"], 10_000)
      waitForPidDeath(intField(status, "runner_pid"), 5_000)
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) {
        owner.kill("SIGKILL")
        await owner.exited
      }
    }
  })

  test("owner death suspends and resume completes", async () => {
    const h = harness()
    const owner = Bun.spawn({
      cmd: [process.execPath, "-e", "await Bun.sleep(60_000)"],
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    })
    try {
      const workerId = h.start("SLEEP 0.5 ECHOALL owner death", {
        env: { CLANKCTL_OWNER_PID: String(owner.pid), CLANKCTL_OWNER_POLL: "0.2" },
      })
      const running = waitForFileState(h, workerId, ["running"], 5_000)
      const runnerPid = intField(running, "runner_pid")
      const devinPid = intField(objectField(running, "devin"), "pid")
      owner.kill("SIGKILL")
      await owner.exited
      const suspended = waitForFileState(h, workerId, ["suspended"], 10_000)
      expect(strField(suspended, "error")).toBe("owner exited")
      waitForPidDeath(runnerPid, 3_000)
      waitForPidDeath(devinPid, 3_000)

      const resumed = h.invoke("resume", workerId)
      expect(resumed.exitCode, resumed.stderr).toBe(EXIT_SUCCESS)
      expect(strField(resumed.jsonLines()[0] ?? {}, "outcome")).toBe("revived")
      const waited = h.invoke("wait", workerId, "--timeout", "8")
      expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
      const result = h.invoke("result", workerId)
      expect(result.stdout).toContain("interrupted")
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) {
        owner.kill("SIGKILL")
        await owner.exited
      }
    }
  })

  test("reaper kills orphaned fake and resume works", () => {
    const h = harness()
    const workerId = h.start("SLEEP 0.5 ECHOALL reap me")
    const running = waitForFileState(h, workerId, ["running"], 5_000)
    const runnerPid = intField(running, "runner_pid")
    const devinPid = intField(objectField(running, "devin"), "pid")
    process.kill(runnerPid, "SIGKILL")
    waitForPidDeath(runnerPid, 3_000)

    const status = h.status(workerId)
    expect(strField(status, "state")).toBe("suspended")
    expect(strField(status, "error")).toBe("runner exited")
    waitForPidDeath(devinPid, 3_000)

    const resumed = h.invoke("resume", workerId)
    expect(resumed.exitCode, resumed.stderr).toBe(EXIT_SUCCESS)
    const waited = h.invoke("wait", workerId, "--timeout", "8")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const result = h.invoke("result", workerId)
    expect(result.stdout).toContain("interrupted")
  })

  test("no fake or runner processes leak", () => {
    const h = harness()
    const workerId = h.start("SLEEP 0.5 leak check")
    const running = waitForFileState(h, workerId, ["running"], 5_000)
    const fakePid = intField(objectField(running, "devin"), "pid")
    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    h.closeAll()
    waitForPidDeath(fakePid, 5_000)
    const homes = new Set(HARNESS_HOMES)
    const leaks: string[] = []
    if (existsSync("/proc") && statSync("/proc").isDirectory()) {
      for (const entry of readdirSync("/proc")) {
        if (!/^\d+$/.test(entry)) continue
        let cmdline: string[]
        let environ: string[]
        try {
          cmdline = readFileSync(join("/proc", entry, "cmdline"), "utf8").split("\0")
          environ = readFileSync(join("/proc", entry, "environ"), "utf8").split("\0")
        } catch {
          continue
        }
        const commandText = cmdline.join(" ")
        if (!commandText.includes("fake-devin.ts") && !commandText.includes("_runner")) continue
        const environmentText = environ.join("\n")
        if ([...homes].some((home) => environmentText.includes(home))) leaks.push(`${entry}: ${commandText}`)
      }
    }
    expect(leaks).toEqual([])
  })
})
