// Verify the Pi backend against a fake `pi --mode rpc`: launch flags, turns, steering, cancel, and recovery.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import {
  EXIT_SUCCESS,
  EXIT_USAGE,
  objectField,
  strField,
  useHarness,
  waitForFileState,
  waitForTurnCount,
} from "./support/harness.ts"

const launches = (stateDir: string): string[][] =>
  readFileSync(join(stateDir, "argv.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string[])

const flag = (argv: string[], name: string) => argv[argv.indexOf(name) + 1]

describe("pi backend", () => {
  const harness = useHarness()

  test("run passes model, effort, session, and read-only tools to pi", () => {
    const h = harness()
    const run = h.invoke(
      "run",
      "--backend",
      "pi",
      "--model",
      "cliproxy/claude-opus-5-5",
      "--effort",
      "low",
      "--access",
      "read",
      "--prompt",
      "TOOL look around",
    )
    expect(run.exitCode, run.stderr).toBe(EXIT_SUCCESS)
    const worker = run.jsonLines()[0] ?? {}
    expect(worker).toMatchObject({
      type: "worker",
      backend: "pi",
      effort: "low",
      model: "cliproxy/claude-opus-5-5",
    })
    const id = strField(worker, "id")
    h.waitAll(id)
    const status = h.status(id)
    expect(status).toMatchObject({ state: "idle", backend: "pi", last_tool: "bash echo fake" })
    expect(objectField(status, "model_config")).toMatchObject({
      model: "cliproxy/claude-opus-5-5",
      thought_level: "low",
    })
    const result = h.invoke("result", id, "--json").jsonLines()[0] ?? {}
    expect(strField(result, "text")).toBe("ECHO: TOOL look around")
    expect(objectField(result, "usage")).toMatchObject({ inputTokens: 10, outputTokens: 5 })

    const [argv = []] = launches(h.env["FAKE_PI_STATE"] ?? "")
    expect(argv.slice(0, 2)).toEqual(["--mode", "rpc"])
    expect(flag(argv, "--model")).toBe("cliproxy/claude-opus-5-5")
    expect(flag(argv, "--thinking")).toBe("low")
    expect(flag(argv, "--tools")).toBe("-edit,-write")
    expect(flag(argv, "--session-id")).toBe(strField(status, "session_id"))
  })

  test("default model is left to pi and the parent's pi session does not leak", () => {
    const h = harness()
    const id = h.start("hello", "--backend", "pi", { env: { PI_SESSION_ID: "parent-session" } })
    h.waitAll(id)
    const [argv = []] = launches(h.env["FAKE_PI_STATE"] ?? "")
    expect(argv).not.toContain("--model")
    expect(argv).not.toContain("--tools")
    expect(flag(argv, "--session-id")).not.toBe("parent-session")
    expect(h.status(id)).toMatchObject({ model_config: { model: "fake/fake-model" } })
  })

  test("steer joins the running turn and a later send starts the next turn", () => {
    const h = harness()
    const id = h.start("SLEEP 1 first", "--backend", "pi")
    waitForFileState(h, id, ["running"], 5_000)
    expect(h.invoke("send", id, "--prompt", "steered").jsonLines()[0]).toMatchObject({ outcome: "injected" })
    h.waitAll(id)
    expect(h.invoke("result", id).stdout).toContain("ECHO: SLEEP 1 first | steered")
    expect(h.invoke("send", id, "--prompt", "second").jsonLines()[0]).toMatchObject({ outcome: "woken" })
    waitForTurnCount(h, id, 2, 5_000)
    expect(h.invoke("result", id).stdout).toContain("ECHO: second")
  })

  test("cancel aborts the turn", () => {
    const h = harness()
    const id = h.start("SLEEP 5 long", "--backend", "pi")
    waitForFileState(h, id, ["running"], 5_000)
    expect(h.invoke("cancel", id).exitCode).toBe(EXIT_SUCCESS)
    const done = waitForFileState(h, id, ["idle"], 5_000)
    expect(strField(done, "stop_reason")).toBe("cancelled")
  })

  test("provider errors fail the turn and dialogs never block", () => {
    const h = harness()
    const failed = h.start("FAIL now", "--backend", "pi")
    const blocked = h.start("DIALOG then answer", "--backend", "pi")
    h.waitAll(failed, blocked)
    expect(h.status(failed)).toMatchObject({ state: "failed", error: "provider exploded" })
    expect(h.status(blocked)).toMatchObject({ state: "idle" })
  })

  test("rate limits park and resume", () => {
    const h = harness()
    const id = h.start("RATE once", "--backend", "pi", { env: { CLANKCTL_RATE_LIMIT_EXTRA: "0" } })
    waitForFileState(h, id, ["parked"], 5_000)
    waitForTurnCount(h, id, 2, 8_000)
  })

  test("close then send reloads the same pi session", () => {
    const h = harness()
    const id = h.start("first", "--backend", "pi")
    h.waitAll(id)
    const session = strField(h.status(id), "session_id")
    h.invoke("close", id)
    waitForFileState(h, id, ["closed"], 5_000)
    expect(h.invoke("send", id, "--prompt", "again").jsonLines()[0]).toMatchObject({ outcome: "revived" })
    waitForTurnCount(h, id, 2, 8_000)
    const runs = launches(h.env["FAKE_PI_STATE"] ?? "")
    expect(runs.length).toBe(2)
    expect(runs.map((argv) => flag(argv, "--session-id"))).toEqual([session, session])
  })

  test("devin rejects --model and invalid model ids are usage errors", () => {
    const h = harness()
    expect(h.invoke("run", "--model", "x/y", "--prompt", "no").exitCode).toBe(EXIT_USAGE)
    expect(h.invoke("run", "--backend", "pi", "--model", "bad model", "--prompt", "no").exitCode).toBe(
      EXIT_USAGE,
    )
    expect(h.workerIds()).toEqual([])
  })

  test("doctor reports the pi default model", () => {
    const doctor = harness().invoke("doctor", "--backend", "pi")
    expect(doctor.exitCode, doctor.stderr).toBe(EXIT_SUCCESS)
    expect(doctor.jsonLines()[0]).toMatchObject({
      type: "doctor",
      backend: "pi",
      version: "0.0.0-fake",
      gate: { ok: true },
      config_options: { model: { current: "fake/fake-model" } },
    })
  })
})
