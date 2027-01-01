import { describe, expect, test } from "bun:test"

import { invocationArgs, parseCli } from "#cli/Parse"

const bin = (name: string) => `C:\\Users\\u\\.local\\bin\\${name}`

describe("CLI parsing", () => {
  test("selects sync and update", () => {
    expect(parseCli([])).toEqual({ _tag: "Sync" })
    expect(parseCli(["sync"])).toEqual({ _tag: "Sync" })
    expect(parseCli(["update"])).toEqual({ _tag: "Update" })
    expect(parseCli(["update", "ignored"])).toEqual({
      _tag: "Usage",
      text: "sync: usage: sync\nRun 'sync --help' for available commands.\n",
    })
  })

  test("a launcher's file name selects its command and forwards every argument", () => {
    const args = ["update", "--help", "--", "a b"]
    expect(invocationArgs(bin("claude.exe"), args)).toEqual(["launch", "claude", "--", ...args])
    expect(invocationArgs(bin("Codex.EXE"), [])).toEqual(["launch", "codex", "--"])
    expect(invocationArgs(bin("mcporter.exe"), args)).toEqual(["launch", "mcporter", "--", ...args])
    for (const name of ["sync.exe", "bun.exe", "other.exe"]) {
      expect(invocationArgs(bin(name), args)).toEqual(args)
    }
    expect(invocationArgs("/home/u/.local/share/agents/sync-current/sync", args)).toEqual(args)
  })

  test("preserves launch arguments only after the separator", () => {
    expect(parseCli(["launch", "codex"])).toEqual({ _tag: "Launch", name: "codex", args: [] })
    expect(parseCli(["launch", "codex", "--", "--help", "a b"])).toEqual({
      _tag: "Launch",
      name: "codex",
      args: ["--help", "a b"],
    })
    expect(parseCli(["launch", "codex", "arg"])).toEqual({
      _tag: "Usage",
      text: "sync: usage: launch NAME -- [ARGS...]\n",
    })
    expect(parseCli(["launch", ""])).toEqual({
      _tag: "Usage",
      text: "sync: usage: launch NAME -- [ARGS...]\n",
    })
  })

  test("dispatches both maintenance jobs", () => {
    expect(parseCli(["job", "npm-cache-clean"])).toEqual({ _tag: "Job", name: "npm-cache-clean" })
    expect(parseCli(["job", "refresh-packages"])).toEqual({ _tag: "Job", name: "refresh-packages" })
    expect(parseCli(["job"])).toEqual({
      _tag: "Usage",
      text: "sync: usage: job <npm-cache-clean|refresh-packages>\n",
    })
    expect(parseCli(["job", "other"])._tag).toBe("Usage")
    expect(parseCli(["job", "refresh-packages", "extra"])._tag).toBe("Usage")
  })

  test("rejects invalid commands and extra sync arguments", () => {
    const expected = {
      _tag: "Usage",
      text: "sync: usage: sync\nRun 'sync --help' for available commands.\n",
    } as const
    expect(parseCli(["unknown"])).toEqual(expected)
    expect(parseCli(["sync", "--help", "extra"])).toEqual(expected)
    expect(parseCli(["--help", "extra"])).toEqual(expected)
  })

  test("launch help takes precedence over remaining arguments", () => {
    expect(parseCli(["launch", "help", "extra"])).toEqual(parseCli(["launch", "--help"]))
  })
})
