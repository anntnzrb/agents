# Backends

Each backend drives one headless agent CLI through its own machine interface. clankctl never modifies the agent; it only uses the flags and protocol the agent exposes.

## Contents

- [devin](#devin)
- [pi](#pi)

## devin

- Launch: `devin acp --model <swe-2-1-effort> --process-model in-process`, one Agent Client Protocol session per worker. `send` after `close` reloads it with `session/load`.
- Models: SWE-2.1 only. `--effort` selects the variant: `low` runs `swe-2-1-low`, `max` runs `swe-2-1-max`. `run --model` is a usage error.
- Model gate: after the handshake the runner sets `model`, `speed=standard`, and `thought_level`, then reads them back. Any other model or speed, including a Devin subagent on a non-SWE model, fails the worker with an error that starts with `model gate`. Set Devin's `agent.subagent_model` setting to a SWE-2.1 model.
- Quota: SWE-2.1 at standard speed is free, and so are the standard SWE-2 and SWE-2 Flash variants, which the gate still rejects. Priority and ultrafast variants and the other model families have per-token prices. Check `devin models` for the current list. The runner strips `DEVIN_MODEL`, `DEVIN_PROCESS_MODEL`, and `DEVIN_REFUSAL_FALLBACK` from the agent environment so they cannot override the gate.
- Access: `write` runs bypass mode; `read` runs plan mode, which removes the subagent tool.
- Rate limits: a `rate limit ... reset in N minutes` or `N seconds` error parks the worker for that long, or for 3 minutes when it names no reset time. Run at most 2 Devin workers at once.
- `doctor --full` lists every model Devin offers, not only the ones the gate allows.
- Evidence: `references/devin-snapshot-2026-12-12.md`.

## pi

- Launch: `pi --mode rpc --session-dir <run dir>/session --session-id <id> [--model <provider/id>] --thinking <effort>`. The session file lives in the worker's run directory, so `send` after `close` and `resume` reload the same conversation.
- Models: `--model` takes anything `pi --model` accepts, preferably an exact `provider/id` because a bare id can be ambiguous across providers. Without `--model`, Pi uses its configured default. `status` reports the resolved model in `model_config.model`.
- Effort: `--effort` becomes Pi's thinking level. Pi clamps it to what the model supports; `model_config.thought_level` shows the effective level.
- Cost: Pi workers spend the selected provider's tokens or quota. `result --json` reports `usage` with token counts and `cost` in US dollars.
- Access: `write` keeps Pi's default tools; `read` adds `--tools -edit,-write`, leaving `bash` and the read tools.
- Steering: a `send` during a turn becomes Pi `steer`, delivered after the current tool calls finish. `cancel` sends `abort`.
- Dialogs: extension dialogs (`select`, `confirm`, `input`, `editor`) are dismissed at once, so an extension that asks for approval sees a cancellation.
- Isolation: the runner strips `PI_SESSION_ID`, `PI_SESSION_FILE`, `PI_PROVIDER`, `PI_MODEL`, and `PI_REASONING_LEVEL`, which a parent Pi exports to its shells, so a worker never inherits the parent's session or model.
- Project trust: RPC mode cannot ask. Pi applies saved decisions from `~/.pi/agent/trust.json` and otherwise its `defaultProjectTrust` setting.
- Rate limits: errors that mention a rate limit, usage limit, quota, `429`, or a cooldown park the worker; a `reset_seconds` value in the error sets the wait, else 3 minutes.
- `doctor --backend pi` reports the Pi version and the default model from a throwaway session with no tools.
