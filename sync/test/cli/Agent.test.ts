import { expect, test } from "bun:test"

import { agentBriefing } from "#cli/Agent"
import { parseCli } from "#cli/Parse"

test("agent takes no arguments", () => {
  expect(parseCli(["agent"])).toEqual({ _tag: "Agent" })
  expect(parseCli(["agent", "extra"])._tag).toBe("Usage")
})

test("briefing maps the SSOT, generated harness files, and wrappers onto this machine", () => {
  const unix = agentBriefing("/home/u", "linux")
  for (const expected of [
    "/home/u/src/agents",
    "/home/u/.local/share/agents/sync-current/sync",
    "/home/u/.codex/AGENTS.md",
    "/home/u/.claude/CLAUDE.md",
    "/home/u/.pi/agent/skills",
    "/home/u/src/agents/harnesses/pi/agent",
    "/home/u/.local/bin/codex",
    "/home/u/.local/bin/mcporter",
    "/home/u/.mcporter/mcporter.json",
    "sync launch <name> [-- <args...>]",
    "sync agent",
  ]) {
    expect(unix).toContain(expected)
  }
  expect(unix).not.toContain(".cmd")

  const windows = agentBriefing(String.raw`C:\Users\u`, "win32")
  for (const expected of [
    String.raw`C:\Users\u\src\agents`,
    String.raw`C:\Users\u\.local\share\agents\sync-current\sync.exe`,
    String.raw`C:\Users\u\.local\bin\codex.cmd`,
    String.raw`C:\Users\u\.claude\CLAUDE.md`,
  ]) {
    expect(windows).toContain(expected)
  }
})
