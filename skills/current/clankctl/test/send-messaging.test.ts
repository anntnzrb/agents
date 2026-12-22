// Verify prompt delivery, effort controls, and worker messaging.
import { describe, expect, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import {
  EXIT_SUCCESS,
  EXPECTED_WORKER_COUNT,
  readMessageEnvelopes,
  strField,
  useHarness,
  waitForFileState,
  waitForStatusField,
  waitForTurnCount,
} from "./support/harness.ts"

describe("send and messaging", () => {
  const harness = useHarness()

  test("send after idle queues and keeps session", () => {
    const h = harness()
    const workerId = h.start("first task")
    const firstWait = h.invoke("wait", workerId, "--timeout", "5")
    expect(firstWait.exitCode, firstWait.stderr).toBe(EXIT_SUCCESS)
    const firstSession = strField(h.status(workerId), "session_id")

    const sent = h.invoke("send", workerId, "--prompt", "second task")
    expect(sent.exitCode, sent.stderr).toBe(EXIT_SUCCESS)
    const sentRows = sent.jsonLines()
    expect(sentRows.length).toBeGreaterThan(0)
    expect(strField(sentRows[0] ?? {}, "outcome")).toBe("woken")

    waitForTurnCount(h, workerId, 2, 5_000)
    const secondWait = h.invoke("wait", workerId, "--timeout", "5")
    expect(secondWait.exitCode, secondWait.stderr).toBe(EXIT_SUCCESS)
    expect(strField(h.status(workerId), "session_id")).toBe(firstSession)
    const result = h.invoke("result", workerId)
    expect(result.stdout).toContain("ECHO: second task")
  })

  test("wait after waking send never returns the previous finished state", () => {
    // The sender's owner write must not count as the runner picking up the prompt.
    const h = harness()
    const workerId = h.start("turn 0", { env: { CLANKCTL_OWNER_PID: String(process.pid) } })
    h.waitAll(workerId)
    for (let turn = 1; turn <= 4; turn++) {
      const sent = h.invoke("send", workerId, "--prompt", `turn ${turn}`, {
        env: { CLANKCTL_OWNER_PID: "1" },
      })
      expect(strField(sent.jsonLines()[0] ?? {}, "outcome")).toBe("woken")
      h.invoke("adopt", workerId)
      const waited = h.invoke("wait", workerId, "--timeout", "5")
      expect(waited.jsonLines()[0]).toMatchObject({ state: "idle", turns: turn + 1 })
      expect(h.invoke("result", workerId).stdout).toContain(`ECHO: turn ${turn}`)
    }
  }, 30_000)

  test.skipIf(process.platform === "win32")(
    "adopt keeps a turn that finishes while it finds the owner",
    () => {
      const h = harness()
      const workerId = h.start("SLEEP 1 base work", { env: { CLANKCTL_OWNER_PID: "1" } })
      waitForFileState(h, workerId, ["running"], 5_000)
      // A slow `ps` holds adopt between its owner lookup and its status write.
      const bin = join(h.home, "slow-ps")
      mkdirSync(bin)
      writeFileSync(join(bin, "ps"), '#!/bin/sh\nsleep 0.5\nexec /bin/ps "$@"\n', { mode: 0o755 })

      const adopted = h.invoke("adopt", workerId, { env: { PATH: `${bin}:${process.env["PATH"] ?? ""}` } })
      expect(adopted.exitCode, adopted.stderr).toBe(EXIT_SUCCESS)
      const status = h.statusFile(workerId) ?? {}
      expect(status).toMatchObject({ state: "idle", turns: 1 })
      expect(status["owner"]).not.toMatchObject({ pid: 1 })
    },
    20_000,
  )

  test("send during running turn is steered", () => {
    const h = harness()
    const workerId = h.start("SLEEP 1 base work")
    waitForFileState(h, workerId, ["running"], 5_000)

    const sent = h.invoke("send", workerId, "--prompt", "extra instruction")
    expect(sent.exitCode, sent.stderr).toBe(EXIT_SUCCESS)
    const rows = sent.jsonLines()
    expect(rows.length).toBeGreaterThan(0)
    expect(strField(rows[0] ?? {}, "outcome")).toBe("injected")

    const waited = h.invoke("wait", workerId, "--timeout", "6")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const result = h.invoke("result", workerId)
    expect(result.stdout).toContain("STEER: extra instruction")
  })

  test("send two ids and all workers", () => {
    const h = harness()
    const first = h.start("first recipient")
    const second = h.start("second recipient")
    h.waitAll(first, second)

    const sent = h.invoke("send", first, second, "--prompt", "two targets")
    expect(sent.exitCode, sent.stderr).toBe(EXIT_SUCCESS)
    const rows = sent.jsonLines()
    expect(rows.map((row) => strField(row, "id"))).toEqual([first, second])
    expect(new Set(rows.map((row) => strField(row, "outcome")))).toEqual(new Set(["woken"]))

    for (const workerId of [first, second]) waitForTurnCount(h, workerId, 2, 5_000)
    const sentAll = h.invoke("send", "--all", "--prompt", "broadcast work")
    expect(sentAll.exitCode, sentAll.stderr).toBe(EXIT_SUCCESS)
    const allRows = sentAll.jsonLines()
    expect(new Set(allRows.map((row) => strField(row, "id")))).toEqual(new Set([first, second]))
    expect(new Set(allRows.map((row) => strField(row, "outcome")))).toEqual(new Set(["woken"]))
  })

  test("set effort while idle changes future turn", () => {
    const h = harness()
    const workerId = h.start("initial effort")
    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)

    const changed = h.invoke("set", workerId, "--effort", "low")
    expect(changed.exitCode, changed.stderr).toBe(EXIT_SUCCESS)
    expect(strField(changed.jsonLines()[0] ?? {}, "requested")).toBe("effort")
    waitForStatusField(h, workerId, "effort", "low", 5_000)

    const sent = h.invoke("send", workerId, "--prompt", "echo new effort")
    expect(sent.exitCode, sent.stderr).toBe(EXIT_SUCCESS)
    waitForTurnCount(h, workerId, 2, 5_000)
    const result = h.invoke("result", workerId)
    expect(result.stdout).toContain("effort=low")
  })

  test("set effort during turn applies after turn", () => {
    const h = harness()
    const workerId = h.start("SLEEP 1 effort timing")
    waitForFileState(h, workerId, ["running"], 5_000)
    const changed = h.invoke("set", workerId, "--effort", "max")
    expect(changed.exitCode, changed.stderr).toBe(EXIT_SUCCESS)

    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const result = h.invoke("result", workerId)
    expect(result.stdout).toContain("effort=xhigh")
    waitForStatusField(h, workerId, "effort", "max", 5_000)

    const sent = h.invoke("send", workerId, "--prompt", "echo max effort")
    expect(sent.exitCode, sent.stderr).toBe(EXIT_SUCCESS)
    waitForTurnCount(h, workerId, 2, 5_000)
    const second = h.invoke("result", workerId)
    expect(second.stdout).toContain("effort=max")
  })

  test("cancel all cancels every running worker", () => {
    const h = harness()
    const first = h.start("SLEEP 4 cancel one")
    const second = h.start("SLEEP 4 cancel two")
    for (const workerId of [first, second]) waitForFileState(h, workerId, ["running"], 5_000)

    const cancelled = h.invoke("cancel", "--all")
    expect(cancelled.exitCode, cancelled.stderr).toBe(EXIT_SUCCESS)
    expect(new Set(cancelled.jsonLines().map((row) => strField(row, "id")))).toEqual(new Set([first, second]))
    const waited = h.invoke("wait", first, second, "--all", "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    for (const workerId of [first, second]) {
      expect(strField(h.status(workerId), "stop_reason")).toBe("cancelled")
    }
  })

  test("mesh preamble lists sibling ids", () => {
    const h = harness()
    const started = h.invoke(
      "run",
      "--name",
      "meshy",
      "--mesh",
      "--timeout",
      "8",
      "--idle-timeout",
      "2",
      "--effort",
      "low",
      "--effort",
      "high",
      "--prompt",
      "ECHOALL mesh preamble",
    )
    expect(started.exitCode, started.stderr).toBe(EXIT_SUCCESS)
    const ids = started.jsonLines().map((row) => strField(row, "id"))
    expect(ids).toEqual(["meshy-low", "meshy-high"])
    h.waitAll(...ids)
    const lowResult = h.invoke("result", "meshy-low")
    const highResult = h.invoke("result", "meshy-high")
    expect(lowResult.stdout).toContain("meshy-high")
    expect(highResult.stdout).toContain("meshy-low")
    expect(lowResult.stdout).toContain("never to broadcasts")
  })

  test("worker to worker send is framed", () => {
    const h = harness()
    const started = h.invoke(
      "run",
      "--name",
      "peer",
      "--mesh",
      "--timeout",
      "8",
      "--idle-timeout",
      "2",
      "--effort",
      "low",
      "--effort",
      "high",
      "--prompt",
      "peer setup",
    )
    expect(started.exitCode, started.stderr).toBe(EXIT_SUCCESS)
    h.waitAll("peer-low", "peer-high")

    const sent = h.invoke("send", "peer-high", "--prompt", "ECHOALL hello peer", {
      env: { CLANKCTL_WORKER_ID: "peer-low" },
    })
    expect(sent.exitCode, sent.stderr).toBe(EXIT_SUCCESS)
    expect(strField(sent.jsonLines()[0] ?? {}, "outcome")).toBe("woken")
    waitForTurnCount(h, "peer-high", 2, 5_000)
    const result = h.invoke("result", "peer-high")
    expect(result.stdout).toContain("[message m-")
    expect(result.stdout).toContain("from peer-low")
  })

  test("worker broadcast all marks only mesh group", () => {
    const h = harness()
    const started = h.invoke(
      "run",
      "--name",
      "wide",
      "--mesh",
      "--timeout",
      "8",
      "--idle-timeout",
      "2",
      "--effort",
      "low",
      "--effort",
      "high",
      "--prompt",
      "broadcast setup",
    )
    expect(started.exitCode, started.stderr).toBe(EXIT_SUCCESS)
    h.waitAll("wide-low", "wide-high")

    const sent = h.invoke("send", "--all", "--prompt", "group broadcast", {
      env: { CLANKCTL_WORKER_ID: "wide-low" },
    })
    expect(sent.exitCode, sent.stderr).toBe(EXIT_SUCCESS)
    expect(new Set(sent.jsonLines().map((row) => strField(row, "id")))).toEqual(
      new Set(["wide-low", "wide-high"]),
    )
    const envelopes = readMessageEnvelopes(h).filter(
      (row) => row["from"] === "wide-low" && row["body"] === "group broadcast",
    )
    expect(envelopes.length).toBe(EXPECTED_WORKER_COUNT)
    expect(envelopes.every((row) => row["broadcast"] === true)).toBe(true)
  })

  test("send parent logs and messages reads it", () => {
    const h = harness()
    const sent = h.invoke("send", "parent", "--prompt", "parent note")
    expect(sent.exitCode, sent.stderr).toBe(EXIT_SUCCESS)
    expect(strField(sent.jsonLines()[0] ?? {}, "outcome")).toBe("injected")

    const messages = h.invoke("messages", "--to", "parent")
    expect(messages.exitCode, messages.stderr).toBe(EXIT_SUCCESS)
    const rows = messages.jsonLines()
    expect(rows.length).toBeGreaterThan(0)
    const row = rows[0] ?? {}
    expect(strField(row, "type")).toBe("message")
    expect(strField(row, "body")).toBe("parent note")
    expect(strField(row, "outcome")).toBe("injected")
  })
})
