# OpenCode plugins

## Manual continuation

`tmap/index.ts` mirrors oh-my-pi's `.` continue shortcut through the OpenCode v2 `context` hook. Every user
message that contains only a single period is replaced, in model-visible context only, by oh-my-pi's
manual-continue directive. Persisted history keeps the period. Every period is rewritten, not only the latest,
and the system prompt is never changed, so replayed context stays identical and the provider prompt cache
keeps hitting. Messages with attachments are left unchanged. Unlike oh-my-pi, a period sent during a running
turn joins it at the next model step instead of interrupting it, and `c` is an ordinary message.

OpenCode discovers every directory under the global `plugins/` directory. Only `cliproxy` is configured
explicitly, because it takes options. A configured plugin must be a directory; OpenCode drops a configured
file path with a warning.

## T3 Code skill loading

`t3c/index.ts` tells sessions that run in T3 Code to load the `t3c` skill, like the `SessionStart` hooks of the Claude
and Codex harnesses. OpenCode has hooks only in plugins. The plugin recognizes a T3 Code session by the `t3-code`
instruction entry that T3 Code attaches, and leaves every other session unchanged. It adds the text to each model
request, so the text survives compaction. T3 Code delegates carry the same entry and have no parent session, so the text
itself tells them not to load the skill.

## Automatic backgrounding

`autobg/tui.ts` is a CLI-only plugin, discovered from the global `plugins/` directory without a config entry. When a tool
call in a root session that is open in the terminal is still running after five seconds, it calls
`session.background`, the same action as the `session.background` keybind. OpenCode moves only blocking shell and
subagent jobs and later notifies the session with their full result. Headless clients such as `opencode run` and T3
Code do not load CLI plugins, so their sessions keep blocking tool calls.

## Validation

From a temporary copy of `harnesses/opencode/` (to avoid installing dependencies into the SSOT):

```sh
bun install --frozen-lockfile
bun test ./tests/plugins.test.ts
bun x --package typescript tsc --noEmit --strict --skipLibCheck --types node \
  --target esnext --module nodenext --moduleResolution nodenext \
  plugins/tmap/index.ts plugins/t3c/index.ts plugins/cliproxy/index.ts plugins/autobg/tui.ts
```

Tests exercise the continuation and skill loading hooks and model discovery with mocked HTTP responses, validate model
records against the v2 schema, check transform replay, recover from a gateway outage at startup, keep inventory on refresh failure,
bound and abort a hung gateway request, survive a reload that dies, and stop polling when the plugin scope closes. Discovery runs on Effect's `TestClock`;
the backgrounding threshold and session scoping use fake timers.

Run the same isolated test command as CI from the repository root:

```bash
uv run --script .github/scripts/ci.py harness opencode
```

The runner copies the owning harness into a temporary directory and uses the committed Bun lockfile. It does not change the installed harness or require provider credentials.
