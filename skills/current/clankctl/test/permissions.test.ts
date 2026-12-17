// Verify permission handling, access modes, talk policies, and spawn guards.
import { describe, expect, test } from "bun:test"

import { EXIT_SUCCESS, EXIT_USAGE, type Json, isJsonObject, strField, useHarness } from "./support/harness.ts"

describe("permissions", () => {
  const harness = useHarness()

  test("permission request auto approves allow always", () => {
    const h = harness()
    const workerId = h.start("PERMISSION use the tool")
    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const result = h.invoke("result", workerId)
    expect(result.stdout).toContain("PERMISSION: allow_always")
  })

  test("read access uses plan and write fails", () => {
    const h = harness()
    const started = h.invoke(
      "run",
      "--access",
      "read",
      "--timeout",
      "8",
      "--idle-timeout",
      "2",
      "--prompt",
      "WRITE a file",
    )
    expect(started.exitCode, started.stderr).toBe(EXIT_SUCCESS)
    const workerId = strField(started.jsonLines()[0] ?? {}, "id")
    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const status = h.status(workerId)
    expect(strField(status, "access")).toBe("read")
    expect(strField(status, "state")).toBe("failed")
    expect(strField(status, "error")).toContain("plan mode")
    const setModeEvents: Array<Json | undefined> = []
    for (const event of h.events(workerId)) {
      const message = event["msg"]
      if (!isJsonObject(message) || message["method"] !== "session/set_mode") continue
      const params = message["params"]
      if (isJsonObject(params)) setModeEvents.push(params["modeId"])
    }
    expect(setModeEvents).toContain("plan")
  })

  test("talk none and parent policies are enforced", () => {
    const h = harness()
    const silent = h.start("silent worker", "--talk", "none")
    const silentWait = h.invoke("wait", silent, "--timeout", "5")
    expect(silentWait.exitCode, silentWait.stderr).toBe(EXIT_SUCCESS)
    const denied = h.invoke("send", silent, "--prompt", "no talking", { env: { CLANKCTL_WORKER_ID: silent } })
    expect(denied.exitCode).toBe(EXIT_USAGE)
    expect(strField(denied.jsonLines().at(-1) ?? {}, "code")).toBe("forbidden")

    const parentOnly = h.start("parent-only worker", "--talk", "parent")
    const parentWait = h.invoke("wait", parentOnly, "--timeout", "5")
    expect(parentWait.exitCode, parentWait.stderr).toBe(EXIT_SUCCESS)
    const peerDenied = h.invoke("send", parentOnly, "--prompt", "no peer", {
      env: { CLANKCTL_WORKER_ID: parentOnly },
    })
    expect(peerDenied.exitCode).toBe(EXIT_USAGE)
    expect(strField(peerDenied.jsonLines().at(-1) ?? {}, "code")).toBe("forbidden")
    const parentAllowed = h.invoke("send", "parent", "--prompt", "parent hello", {
      env: { CLANKCTL_WORKER_ID: parentOnly },
    })
    expect(parentAllowed.exitCode, parentAllowed.stderr).toBe(EXIT_SUCCESS)
  })

  test("worker spawn recursion guard and rm forbidden", () => {
    const h = harness()
    const normal = h.start("normal worker")
    const normalWait = h.invoke("wait", normal, "--timeout", "5")
    expect(normalWait.exitCode, normalWait.stderr).toBe(EXIT_SUCCESS)
    const denied = h.invoke("run", "--prompt", "nested", { env: { CLANKCTL_WORKER_ID: normal } })
    expect(denied.exitCode).toBe(EXIT_USAGE)
    expect(strField(denied.jsonLines().at(-1) ?? {}, "code")).toBe("forbidden")

    const spawner = h.start("spawner worker", "--allow-spawn")
    const spawnerWait = h.invoke("wait", spawner, "--timeout", "5")
    expect(spawnerWait.exitCode, spawnerWait.stderr).toBe(EXIT_SUCCESS)
    const allowed = h.invoke(
      "run",
      "--name",
      "child-worker",
      "--timeout",
      "8",
      "--idle-timeout",
      "2",
      "--prompt",
      "nested child",
      { env: { CLANKCTL_WORKER_ID: spawner } },
    )
    expect(allowed.exitCode, allowed.stderr).toBe(EXIT_SUCCESS)
    expect(strField(allowed.jsonLines()[0] ?? {}, "id")).toBe("child-worker")
    h.waitAll("child-worker")
    expect(h.status("child-worker")).toMatchObject({ state: "idle", depth: 1 })
    const rmDenied = h.invoke("rm", spawner, { env: { CLANKCTL_WORKER_ID: spawner } })
    expect(rmDenied.exitCode).toBe(EXIT_USAGE)
    expect(strField(rmDenied.jsonLines().at(-1) ?? {}, "code")).toBe("forbidden")
  })
})
