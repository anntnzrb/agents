# T3c skill maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when T3 Code changes its orchestration tools, when a role's model leaves the catalog, or when the user changes role routing.

## Sources

Read the installed T3 build, not memory. The live tool schemas in the harness are authoritative for parameters. `SKILL.md` repeats only the call shape and the caveats that schemas cannot express.

| Source | Where | Read |
| --- | --- | --- |
| T3 orchestration tools | `<T3 home>/runtime/versions/<active version>/t3`, or `t3.exe` on Windows | Tool definitions and the anchors below |
| Active T3 version | `<T3 home>/runtime/service-state.json` | `activeVersion` |
| Live tool schemas | The harness tool list, for example `ToolSearch` with `select:mcp__t3-code__delegate_task` | Input schemas for the tools in the `SKILL.md` Tools table |
| Model catalog | `orchestrator_capabilities` | Provider instance IDs, model IDs, and option IDs for each `roles.toml` target |
| Model benchmarks | The `artificial-analysis-live` skill | Intelligence Index, `costPerTask`, and Terminal-Bench for candidate models |
| Coding benchmark by effort | [FrontierCode leaderboard](https://cognition.com/frontiercode) | Score and cost at the exact effort a role uses. The visible table shows only each model's best effort; the page's embedded `data` object has every effort |
| Current evidence | The newest `references/model-snapshot-<date>.md` | The dated numbers and reasons behind each `roles.toml` target |

`<T3 home>` is `T3CODE_HOME`, or `~/.t3` when unset.

The build is one large file with minified code. Search it as text, and print only a short window around each match. Most function names survive, but local names change between builds. This pattern matches the tool definitions:

```text
rg -a -o '`(delegate_task|task_status|task_cancel|t3_thread_launch|t3_thread_send|t3_thread_read|t3_thread_interrupt|t3_thread_organize|t3_worktree_status|orchestrator_capabilities|watch_pull_request|unwatch_pull_request)`,\{[^}]{0,20}description:.{0,120}' <build>
```

## Facts the skill relies on

Last checked on T3 0.1.18 for Windows on 2026-12-27. Recheck each fact against its anchor after a T3 update. If one no longer holds, fix `SKILL.md` before anything else.

| Fact in `SKILL.md` | Anchor to search |
| --- | --- |
| A child receives only the task string. `role` adds one prefix line, except for `general` | `function taskPrompt` |
| A delegate gets T3's orchestration instructions. The `opencode` driver sets them as a session instruction entry | `function t3OrchestrationSystemPrompt`, `function t3AcpPromptWithInstructions`, and `session.instructions.entry.put` |
| The `opencode` driver takes effort as `variant`, and an unknown option ID fails | `orchestrator_capabilities` output for the model, then `rejected options` |
| An `opencode` child runs the `build` agent, or `plan` in plan mode | `agentFor=` |
| A child inherits the parent's runtime mode, and outside full access an `opencode` session asks before shell and edit | `function resolveRuntimeMode`, then `sessionRules=(` |
| A child shares the parent checkout by default. `isolation: "worktree"` creates a prepared checkout from the parent commit and excludes uncommitted edits | the `isolation` input schema, then `Unable to resolve the parent checkout commit` |
| An async child wakes the parent. A wait child does not wake it until its timeout | `completionWake:t.mode` |
| `watch_pull_request` wakes the thread on checks, comments, or conflicts, and keeps the thread marked as working | the `watch_pull_request` tool description and its `until` input |
| `unwatch_pull_request` stops the watch | the `unwatch_pull_request` tool description |
| A target on another provider or model does not inherit the thread's options. It uses saved options or the model default | `function savedModelOptions`, then its callers |
| Nothing stops a child from calling `delegate_task` | `OrchestratorMcpService.delegateTask`, which checks only for an active parent run (`parent_not_active`) |
| Reading a terminal result through `t3_thread_read` acknowledges the wake | the `t3_thread_read` tool description |
| `orchestrator_capabilities` returns a short default list, `search` finds other models, and `canRunChildTask` is false for a disabled provider | the `orchestrator_capabilities` tool description, then `Provider instance is disabled` |
| A message to a finished child starts a new task, and `t3_thread_send` returns its `taskId` | the `t3_thread_send` tool description |
| `t3_thread_launch` without `workspaceStrategy` selects the project root, not the caller's worktree. It accepts `clientRequestId`; after an error or lost reply, reuse the same key for the same launch | the `t3_thread_launch` tool description and its `workspaceStrategy` input |
| `t3_thread_launch` accepts `modelSelection` with `instanceId`, `model`, and `options` as an object | the `t3_thread_launch` input schema |
| `notifyOnCompletion` on `t3_thread_launch` wakes the caller once, when the first run ends | the `notifyOnCompletion` input description |
| `t3_thread_organize` archives a thread with `action: "archive"` | the `t3_thread_organize` input schema |

## Settled decisions

The user settled decisions 1 to 11 on 2026-10-11 and 12 to 15 on 2026-10-15, amended 3, 4, 5, 6, 7, 8, and 15 on 2026-10-29, amended 3, 7, and 8 on 2026-11-18, amended 3 on 2026-12-03, and amended 1, 3, 7, and 8 on 2026-12-27. A refresh MUST NOT silently reverse them. If evidence argues against one, report it and ask.

1. The orchestrator is the thread the user chats with. It can run any model at any effort, so this skill configures only the delegates and never names an orchestrator model. The orchestrator never appears in `roles.toml`.
2. No role uses `max` effort.
3. Every role runs on the `opencode` driver. The implementer and the scout run SWE-2.1, at `xhigh` and `medium` effort. The reviewer runs GPT-6.3 Astra at `high` effort, so a different model family reviews the implementer's work. The scout is the only delegated role an Anthropic model may serve.
4. Three roles, ordered by importance: implementer, reviewer, scout. The scout does both read-only recon and gate runs. Both need the same model, driver, and options, so a separate runner role only added a routing decision. The orchestrator runs at most one quick targeted check itself and sends full suites and CI gates to the scout. The implementer runs only one targeted check. Escalation is one implementer retry, not a separate role. The retry uses `retry_options` when `roles.toml` defines them.
5. The scout stays read-only and also reviews prose-only or mechanical diffs when the user asks. The orchestrator makes mechanical and prose edits itself. The reviewer reviews only code diffs that change behavior.
6. Escalation stops after one retry. The orchestrator then takes over when its context makes the fix clear. Otherwise it reports to the user. Infrastructure failures, such as a driver crash, a transport error, `provider_unavailable`, or `model_unavailable`, do not spend that retry.
7. The scout uses the `opencode` driver for its wider tool set and its background execution: its `execute` tool accepts `background: true` and delivers the result as a completion notification. The nested `tools.shell` call has no background option. Pi was rejected because its `bash` tool has no background option. A Pi child can only append `&`. Codex was rejected for the scout because Codex children ran the background step in the foreground and, in one trial, took 133 s against 38 s for `opencode`. The `claudeAgent` driver is untested for the scout. Oh-my-pi through the `acpRegistry` driver is the parked alternative. The user rejected `low` effort for the scout as too weak.
8. Gemini models are unavailable. Luna, Sonnet, and Sol at low effort are excluded from delegated roles.
9. The orchestrator never blocks a turn. Waiting for a child result through completion wakes or PR status through `watch_pull_request` is allowed; yielding a turn while retaining task ownership is not abandoning the task. The orchestrator unwatches PRs before final handoff.
10. Children share the orchestrator's checkout by default. Parallel shared slices need disjoint owned files; `isolation: "worktree"` is only for a separate committed checkout or PR.
11. Delegation uses T3 tools only.
12. The orchestrator may steer or follow up a child through `t3_thread_send` on its `childThreadId`. Independent review rounds still start with a new `delegate_task`.
13. Delegated threads from `t3_thread_launch` serve multi-round dialogues. Each round ends with a result file, a `t3_thread_send` in `queue` mode to the orchestrator, no running processes, and an idle thread. The orchestrator archives the thread when the dialogue ends.
14. Every delegate runs unattended. Its brief forbids asking the user and routes questions to the orchestrator, forbids production access, external writes, leftover processes, commits, and pushes. Its report starts with a short summary. A report too large for a tool result goes complete to a file under `<temp-dir>`, and the final message carries the summary and the path; detail is never truncated. The skill stays project-agnostic.
15. Work splits by context, not by kind. The orchestrator does work whose context it already holds and delegates slices that need little from its conversation and return a compact result. It also delegates work that would hold its turn for more than a few minutes. It writes briefs and notes outside the repository.

## Refresh procedure

1. Read `activeVersion`, then run the definition search above against that build. Compare each tool's description and parameters with `SKILL.md`.
2. Recheck every row in [Facts the skill relies on](#facts-the-skill-relies-on).
3. Call `orchestrator_capabilities` with `search` for each `roles.toml` target, and confirm the provider instance, model ID, and option values exist.
4. When a new candidate model ships, or the snapshot is more than a month old, fetch fresh data through `artificial-analysis-live` and from the FrontierCode leaderboard, and write a new `references/model-snapshot-<YYYY-MM-DD>.md` from that data. Never edit an older snapshot. Propose any `roles.toml` change to the user.
5. Dispatch one read-only scout with the `roles.toml` scout target and a brief that reads a known file. Compare its report with the file.
6. Run the checks in `docs/skills.md` under "Validate skill metadata".
