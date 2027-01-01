# SWE-2.1 evidence snapshot

Read this file before you change the effort mapping, the model gate, the rate-limit handling, or the effort guidance in `SKILL.md`. It records what was verified about SWE-2.1 and Devin CLI 3000.17.16 on the date below. A new model or CLI release can change any of it, so treat every fact here as dated and verify it again with the procedure in `MAINTENANCE.md`.

## Contents

- [Snapshot](#snapshot)
- [Sources](#sources)
- [Verified ACP model configuration](#verified-acp-model-configuration)
- [Verified session behavior](#verified-session-behavior)
- [Quota and rate limits](#quota-and-rate-limits)
- [Effort semantics](#effort-semantics)
- [Devin subagents](#devin-subagents)
- [Unverified or inferred](#unverified-or-inferred)
- [Tested end to end](#tested-end-to-end)

## Snapshot

- Date: 2026-12-12.
- Devin CLI: `devin 3000.17.16 (fd34b432f577)`.
- Model family: SWE-2.1.
- Method: live ACP probes against `devin acp`, the documentation bundled with the CLI, a Firecrawl mirror of the web documentation, Cognition's posts, local Devin session logs, and the T3 Code source.

## Sources

| Source | Location | Used for |
| --- | --- | --- |
| Devin CLI models page | https://docs.devin.ai/cli/models | Reasoning levels, model selection |
| Devin CLI commands reference | https://docs.devin.ai/cli/reference/commands | `-p`, `--export`, workspace trust, `DEVIN_MODEL`, `DEVIN_REFUSAL_FALLBACK` |
| Devin CLI changelog | https://docs.devin.ai/cli/changelog/stable | Order of thinking levels; daemon sessions survive client closure |
| Devin CLI subagents page | https://docs.devin.ai/cli/subagents | Subagent profiles and model routing |
| Devin CLI permissions page | https://docs.devin.ai/cli/reference/permissions | Permission modes |
| Devin Desktop models page | https://docs.devin.ai/desktop/models | Five effort levels, Medium default |
| Devin chat models page | https://docs.devin.ai/desktop/chat/models | SWE-2.1 availability on Pro, Max, and Teams plans in Desktop and CLI |
| Cognition SWE-2 post | https://cognition.com/blog/swe-2 | How effort levels are trained and how they behave |
| Cognition SWE-2.1 post | https://cognition.com/blog/swe-2-1 | SWE-2.1 release |
| Cognition SWE-2.1 announcement | https://www.linkedin.com/posts/cognition-ai-labs_today-were-releasing-swe-21-our-latest-activity-7531072291921739776-I6rw | Max effort uses more tokens and turns |
| Bundled documentation | `<devin install>/_versions/<version>/share/devin/docs/` | Offline copy of the CLI documentation for that version |
| T3 Code Devin adapter | https://github.com/pingdotgg/t3code, `packages/provider-acp-registry/src/server/devinAcp.ts` | Devin `_meta` fields for subagents, message ids, and tool names |
| Agent Client Protocol | https://agentclientprotocol.com/ | Method and message shapes |

## Verified ACP model configuration

`session/new` and `session/load` return `configOptions`. Each option has `id`, `currentValue`, and `options`. Three options select the model:

| Option id | Values seen | Meaning |
| --- | --- | --- |
| `model` | `swe-2-1-medium` for SWE-2.1, `swe-2-1-priority`, and about 170 other models | Model family. The `-medium` suffix is part of the family id, not the effort |
| `thought_level` | `low`, `medium`, `high`, `xhigh`, `max` | Reasoning effort |
| `speed` | `standard`, `ultrafast` | Inference tier |

- `devin acp --model swe-2-1-<effort>` starts a session with `model=swe-2-1-medium` and `thought_level=<effort>`.
- `session/set_config_option` with `{"sessionId", "configId", "value"}` returns the updated `configOptions`.
- Setting `model` resets `thought_level` to `medium`. Set `model`, then `speed`, then `thought_level`.
- An invalid value returns JSON-RPC error `-32602` with a message that names the option.
- `DEVIN_MODEL=claude-opus-5-5` in the environment did not override `--model` for `devin acp`.
- Devin also sends `session/update` with `sessionUpdate: "config_option_update"` whenever an option changes.
- The `devin models` listing showed these SWE-2.1 variants as consuming quota: every `-priority` variant and every `-lightning` variant. In ACP, `-lightning` corresponds to `speed=ultrafast` and `-priority` to `model=swe-2-1-priority`.

## Verified session behavior

- `session/set_mode` with `modeId: "bypass"` returns `null`. Bypass runs tools without permission requests.
- A `session/prompt` sent while a turn runs is steered into that turn. Both prompts resolve when the turn ends, with the same `stopReason` and identical `usage`.
- `session/cancel` (a notification) ends the turn at once. The prompt resolves with `stopReason: "cancelled"`, and a running shell tool reports `failed`.
- `session/load` from a second process works while the Devin daemon holds the session. It replays history as `session/update` notifications before it responds.
- Closing stdin makes `devin acp` exit within about 0.3 seconds.
- With the default daemon process model, a turn keeps running in the Devin daemon after its `devin acp` client is killed: a shell command that the turn had started still completed. With `devin acp --process-model in-process`, the turn stops with the process. A new in-process `devin acp` can still `session/load` the session.
- The Devin documentation lists `DEVIN_REFUSAL_FALLBACK`, which switches models after a provider refusal, and `DEVIN_MODEL`, which sets the default ACP model (https://docs.devin.ai/cli/reference/commands).
- With `clientCapabilities.terminal: false`, Devin runs shell commands itself.
- `session/set_mode` with `plan` removes the `run_subagent` tool and the model is told it is read-only, but plan mode does not enforce it: a probe worker refused to write on its own, while a `low` worker in a later run wrote a file with `printf` and no permission request reached the client. `ask` keeps `run_subagent`. OS-level enforcement needs `devin --sandbox` (research preview; Linux needs `bwrap` and `socat`), which keeps the workspace writable (https://docs.devin.ai/cli/sandbox).
- Devin's `session/load` response has no `sessionId`; the client must keep the id it loaded. A `--config` file with `subagents_enabled: false` did not remove `run_subagent` in bypass mode.
- The CLI's owner detection must skip launcher processes. On Nix, `uv` runs as `.uv-wrapped`; without normalizing that name, workers bound to the launcher and were suspended as soon as `run` returned.
- `devin -p` fails in an untrusted directory unless `--respect-workspace-trust false` is passed. `devin -c` attaches to the most recent session in the directory, even one that another process is running.

## Quota and rate limits

- Devin's model picker labels SWE-2.1 `low` through `max` as free. Local Devin sessions on SWE-2.1 recorded `total_credit_cost=0`.
- Devin rate-limits SWE-2.1. The CLI log recorded `Reached free model rate limit. Upgrade to Max for higher limits, or switch to a different model. Your limit will reset in 3 minutes`. The Devin agent retried 3 times within about 0.5 seconds, then reported the ACP error `Unavailable`.
- The rate limit itself is not documented. Its size and window are unknown.
- Update from 2026-12-28: Devin rate-limited 4 to 5 parallel agents. Some errors give the reset in seconds: `Your limit will reset in N seconds`.
- Update from 2026-12-31, `devin models` on Devin CLI 3000.18.13: the standard variants of SWE-2.1, SWE-2, and SWE-2 Flash are listed as free. Their `-priority` and `-lightning` variants have per-token prices.

## Effort semantics

- Cognition trains every effort level in one reinforcement learning run. Each level has a linear cost penalty, where cost mixes inference cost and rollout time (Cognition SWE-2 post).
- Lower efforts act sooner. High and max plan more, explore more of the codebase, and verify more (Cognition SWE-2 post).
- Max effort learns to use more tokens and turns to reach the highest scores (Cognition SWE-2.1 announcement).
- Cognition reported that an earlier model over-explored and overthought simple tasks (Cognition SWE-2 post).
- The Devin documentation describes reasoning levels only as controlling how much compute the model spends thinking before it responds.
- Observed during the original Python runner build: a `max` worker spent about 16 minutes prototyping one helper function before it wrote its deliverable. An `xhigh` worker on a comparable task started writing sooner.
- Measured on 2026-12-13, one run per effort, so treat it as a signal and not a benchmark. Four workers ran in parallel on the same precise brief in separate worktrees of python-humanize: add a keyword-only `sep` parameter to `intcomma`, add tests, run the suite, commit. A blind grader ran the full suite and 9 hidden tests.

  | Effort | Wall time | Tool calls | Hidden tests | Notes |
  | --- | --- | --- | --- | --- |
  | `low` | 429 s | 28 | 9/9 | Slowest; added a `str` subclass sentinel to detect the default |
  | `medium` | 93 s | 7 | 9/9 | Smallest diff; also committed the `uv.lock` that the verify command generated |
  | `high` | 206 s | 17 | 9/9 | Also handled the locale's input separator |
  | `xhigh` | 318 s | 21 | 9/9 | Similar to `high` |

  All four made exactly one commit with the requested message. Parallel launch of four workers raised no rate limit.

## Devin subagents

- Profiles: `subagent_explore` uses Devin's default subagent model or `agent.subagent_model`. `subagent_general` uses the parent's model. A custom profile uses its `model` field, or else the default subagent model (Devin CLI subagents page).
- In ACP, subagent traffic carries `_meta["cognition.ai/subagent_context"].parentAgentId`. A tool call that starts a subagent carries `_meta["cognition.ai/subagent_started"]` with the subagent's `model` (T3 Code `devinAcp.ts`).
- Message chunks carry `_meta["cognition.ai/streamingMessageId"]`, and tool calls carry `_meta["cognition.ai/inferenceToolName"]` (T3 Code `devinAcp.ts`).

## Unverified or inferred

- That `max` raises a quality floor while lower efforts raise a ceiling. No source states this.
- The rate-limit size, window, and whether parallel sessions share one limit.
- Whether the `swe-2-1-priority` and `ultrafast` tiers are billed per token or against plan quota. The model picker shows per-token prices for them.
- How long SWE-2.1 stays free. The chat models page states no end date for Pro, Max, and Teams plans in Desktop and CLI.

## Tested end to end

On 2026-12-13, the original Python runner drove real SWE-2.1 workers against throwaway git worktrees of python-humanize, nine at once with no rate limit:

| Scenario | Result |
| --- | --- |
| `high` worker edits source, runs the 749-test suite, commits | One commit with the requested message; left the generated `uv.lock` uncommitted as asked |
| Steer with `send` during a running shell command | Delivered as `injected`; the final report answered both the brief and the steer |
| `cancel` during `sleep 300` | Turn ended with `stopReason: cancelled`; worker returned to `idle` |
| `run --mesh` pair, one asks and one answers through `send` | Question delivered, answer sent back with `--reply-to`, asker reported it |
| `--talk none` worker sends to `parent` | `forbidden` error record, exit 2 |
| Worker calls `run` and `rm` | Both `forbidden`, exit 2 |
| Owner process killed mid-turn | Worker `suspended` within seconds; runner and `devin acp` gone; `resume` re-bound it to the caller and the turn completed |
| `--access read` worker asked to write a file | The file was written; plan mode is advisory |

The same runs found two defects that the fake Devin had hidden, both now covered by tests: the owner walk did not skip Nix's `.uv-wrapped` launcher, and `session/load` responses carry no `sessionId`.
