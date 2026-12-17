# clankctl maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when Devin releases a new SWE model (for example SWE-2.2 or SWE-3), when a Devin CLI update changes ACP behavior, or when Devin changes how SWE models consume quota.

## Rule: verify, never carry forward

Every model fact in this skill was verified for SWE-2.1 on Devin CLI 3000.17.16. A new model can change the family id, the effort names, the effort behavior, the speed tiers, the quota rules, and the rate limits. Do not assume that any of them carries over. Re-verify each fact below from a primary source or a live probe, and record the evidence in a new snapshot before you change code or `SKILL.md`.

## Facts to re-verify

| Fact | Where the skill depends on it | How to verify |
| --- | --- | --- |
| The model family id that ACP reports, such as `swe-2-1-medium` | The `model` value the runner sets and `ALLOWED_MODEL_PATTERN` in `src/backends/devin/gate.ts` | `doctor --full` |
| The effort names and their order | `EFFORTS` and `EFFORT_MODELS` in `src/domain/constants.ts`, the effort table in `SKILL.md` | `doctor --full`, the Devin models page |
| Which `speed` value does not consume quota | The `speed` value the runner sets and checks | `devin models`, `doctor --full` |
| Which model ids and tiers consume quota | The model gate, the quota statements in `SKILL.md` | `devin models` prices, Devin pricing and models pages |
| That setting `model` resets `thought_level` | The order of `session/set_config_option` calls in the runner | A probe that sets each option and reads `configOptions` back |
| The rate-limit message text and reset format | `RATE_LIMIT_PATTERN` and `RATE_RESET_PATTERN` in `src/backends/devin/gate.ts` | Devin CLI logs under `<devin data>/cli/logs/` after a rate-limited run |
| Steering, cancel, `session/load`, and stdin-close behavior | The runner loop and the tests in `test/lifecycle.test.ts` | The probes described in the snapshot |
| Devin `_meta` fields for subagents, message ids, and tool names | Turn text, `last_tool`, and the subagent gate | T3 Code `devinAcp.ts`, a live run that starts a subagent |
| Process model and session lease: in-process turns die with the client, daemon turns do not | `--process-model in-process` in the runner launch, the owner and reaper logic | A probe that kills the ACP client mid-turn and checks whether the turn keeps writing |
| Which ACP mode is read-only and drops the subagent tool (`plan` today) | `--access read` | A probe that asks the worker to write a file, run `touch`, and list its tools in each mode |
| How each effort behaves, and which effort to default to | The effort guidance in `SKILL.md` and the `run` default | Cognition's release post for the model, a timed comparison of efforts on the same brief |

## Bump procedure

1. Read the newest `references/model-snapshot-<date>.md` to learn what was verified last time.
2. Run `bun run <skill-dir>/src/main.ts doctor --full` with the new Devin CLI. Record the Devin version, the `model`, `thought_level`, and `speed` options, and the gate verdict.
3. Run `devin models` and record which variants are free and which have per-token prices.
4. Read the new model's Cognition release post and the Devin models pages. Record what they say about effort levels, quota, and limits, with URLs.
5. Write `references/model-snapshot-<new date>.md` with the evidence. Mark every claim as verified, from a source, or inferred. Keep the old snapshot until the new one is complete, then delete it.
6. Change `src/domain/constants.ts` and `src/backends/devin/gate.ts`: the effort constants, the family id, the allowed-model pattern, and the rate-limit patterns. Change `test/fakes/fake-devin.ts` to report the new values.
7. Run a timed comparison: the same brief at each effort on a real task. Update the effort table and the default in `SKILL.md` from the results, not from the previous model's guidance.
8. Run the checks in [Verify the package](#verify-the-package), then a live run with `run`, `send`, `cancel`, and `wait` against the real CLI.

## Verify the package

Run these checks from the agents repository checkout after you change the skill:

```text
bun run --cwd skills/current/clankctl effect:diagnostics
uv run --script skills/current/skill-creator/scripts/cli.py gates skills/current/clankctl --tests
uv run --script skills/current/skill-creator/scripts/cli.py quick-validate skills/current/clankctl
uv run --script skills/current/skill-creator/scripts/cli.py lint skills/current/clankctl
```

The end-to-end tests replace Devin with `test/fakes/fake-devin.ts` through `CLANKCTL_DEVIN`. They need no Devin account and no network.
