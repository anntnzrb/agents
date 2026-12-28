# clankctl maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when a backend changes: Devin releases a new SWE model or an ACP change, Pi changes its RPC protocol or CLI flags, or a new backend is added.

## Layout

- `src/runner.ts`: the backend-neutral runner loop: inbox, slots, parking, limits, and owner checks.
- `src/backends/types.ts`: the `BackendModule` and `Session` contract every backend implements.
- `src/backends/devin/`: ACP protocol, model gate, and doctor for `devin acp`.
- `src/backends/pi/`: RPC protocol, session, and doctor for `pi --mode rpc`.
- `test/fakes/fake-devin.ts` and `test/fakes/fake-pi.ts`: offline impersonations that the end-to-end tests use through `CLANKCTL_DEVIN` and `CLANKCTL_PI`.

## Rule: verify, never carry forward

Every model fact for Devin was verified for SWE-2.1 on Devin CLI 3000.17.16. A new model can change the family id, the effort names, the effort behavior, the speed tiers, the quota rules, and the rate limits. Do not assume that any of them carries over. Re-verify each fact below from a primary source or a live probe, and record the evidence in a new snapshot before you change code or `SKILL.md`.

## Devin facts to re-verify

| Fact | Where the skill depends on it | How to verify |
| --- | --- | --- |
| The model family id that ACP reports, such as `swe-2-1-medium` | `EFFORT_MODELS` in `src/backends/devin/models.ts`, `ALLOWED_MODEL_PATTERN` in `src/backends/devin/gate.ts` | `doctor --full` |
| The effort names and their order | `EFFORTS` in `src/domain/constants.ts`, `EFFORT_MODELS`, the effort table in `SKILL.md` | `doctor --full`, the Devin models page |
| Which `speed` value does not consume quota | The `speed` value the session sets and checks | `devin models`, `doctor --full` |
| Which model ids and tiers consume quota | The model gate, the quota statements in `SKILL.md` and `references/backends.md` | `devin models` prices, Devin pricing and models pages |
| That setting `model` resets `thought_level` | The order of `session/set_config_option` calls in `src/backends/devin/session.ts` | A probe that sets each option and reads `configOptions` back |
| The rate-limit message text and reset format | `RATE_LIMIT_PATTERN` and `RATE_RESET_PATTERN` in `src/backends/devin/gate.ts` | Devin CLI logs under `<devin data>/cli/logs/` after a rate-limited run |
| Steering, cancel, `session/load`, and stdin-close behavior | `src/backends/devin/session.ts` and the tests in `test/lifecycle.test.ts` | The probes described in the snapshot |
| Devin `_meta` fields for subagents, message ids, and tool names | Turn text, `last_tool`, and the subagent gate | T3 Code `devinAcp.ts`, a live run that starts a subagent |
| Process model and session lease: in-process turns die with the client, daemon turns do not | `--process-model in-process` in the launch, the owner and reaper logic | A probe that kills the ACP client mid-turn and checks whether the turn keeps writing |
| Which ACP mode is read-only and drops the subagent tool (`plan` today) | `--access read` | A probe that asks the worker to write a file, run `touch`, and list its tools in each mode |
| How each effort behaves, and which effort to default to | The effort guidance in `SKILL.md` and the `run` default | Cognition's release post for the model, a timed comparison of efforts on the same brief |

## Devin bump procedure

1. Read the newest `references/devin-snapshot-<date>.md` to learn what was verified last time.
2. Run `bun run <skill-dir>/src/main.ts doctor --full` with the new Devin CLI. Record the Devin version, the `model`, `thought_level`, and `speed` options, and the gate verdict.
3. Run `devin models` and record which variants are free and which have per-token prices.
4. Read the new model's Cognition release post and the Devin models pages. Record what they say about effort levels, quota, and limits, with URLs.
5. Write `references/devin-snapshot-<new date>.md` with the evidence. Mark every claim as verified, from a source, or inferred. Keep the old snapshot until the new one is complete, then delete it.
6. Change `src/backends/devin/models.ts` and `src/backends/devin/gate.ts`: the family id, the allowed-model pattern, and the rate-limit patterns. Change `test/fakes/fake-devin.ts` to report the new values.
7. Run a timed comparison: the same brief at each effort on a real task. Update the effort table and the default in `SKILL.md` from the results, not from the previous model's guidance. Keep the table to two efforts, one for small work and one for everything else, unless the user changes that decision.
8. Run the checks in [Verify the package](#verify-the-package), then a live run with `run`, `send`, `cancel`, and `wait` against the real CLI.

## Pi facts to re-verify

Pi documents its RPC mode in its bundled `docs/rpc.md`, `docs/rpc-commands.md`, `docs/json.md`, and `docs/rpc-extension-ui.md`. After a Pi release that touches them, check:

| Fact | Where the skill depends on it |
| --- | --- |
| `--mode rpc`, `--session-dir`, `--session-id`, `--model`, `--thinking`, `--tools` flags | `piArguments` in `src/backends/pi/session.ts` |
| `prompt`, `steer`, `abort`, `get_state`, `set_thinking_level` commands and their responses | `src/backends/pi/session.ts` |
| `agent_settled` as the end of a turn, `message_end` assistant usage and `stopReason`, `auto_retry_end` | `src/backends/pi/session.ts`, `src/backends/pi/protocol.ts` |
| Extension dialog methods that block until answered | `DIALOG_METHODS` in `src/backends/pi/protocol.ts` |
| Environment variables Pi exports to child shells | `STRIPPED_ENV` in `src/backends/pi/session.ts` |

Change `test/fakes/fake-pi.ts` with the code, then run a live `run --backend pi` with `send`, `cancel`, `close`, and a second `send`.

## Add a backend

1. Implement `BackendModule` from `src/backends/types.ts` under `src/backends/<name>/`, and register it in `src/backends/index.ts` and `BACKENDS` in `src/domain/constants.ts`.
2. Drive the agent only through its documented headless interface; never patch the agent.
3. Add `test/fakes/fake-<name>.ts`, a `CLANKCTL_<NAME>` command override, and a test file like `test/pi-backend.test.ts`.
4. Document the backend in `references/backends.md` and the backend table in `SKILL.md`.

## Verify the package

Run these checks from the agents repository checkout after you change the skill:

```text
bun run --cwd <skill-dir> effect:diagnostics
uv run --script <galeno-dir>/scripts/cli.py gates <skill-dir> --tests
uv run --script <galeno-dir>/scripts/cli.py quick-validate <skill-dir>
uv run --script <galeno-dir>/scripts/cli.py lint <skill-dir>
```

The end-to-end tests need no Devin or Pi account and no network.
