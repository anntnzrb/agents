# T3c skill maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when T3 Code changes its orchestration tools, when a role's model leaves the catalog, or when the user changes role routing.

## Refresh the skill

1. Read `activeVersion` in `<T3 home>/runtime/service-state.json`. `<T3 home>` is `T3CODE_HOME`, or `~/.t3` when unset.
2. Compare the live T3 tool descriptions and input schemas with `SKILL.md`. They are authoritative for parameters.
3. Recheck every row in [Facts to recheck](#facts-to-recheck). Fix `SKILL.md` first when one no longer holds.
4. Search `orchestrator_capabilities` for each `roles.toml` target. Do the same for each `fallback`. Confirm the provider, model, and option values. Delete a `limits` table whose model no role uses, unless the user plans to switch back.
5. When a new candidate model ships or the snapshot is over a month old, write a new `references/model-snapshot-<YYYY-MM-DD>.md` from fresh data, then delete the old one. Use the `artificial-analysis-live` skill and the [FrontierCode leaderboard](https://cognition.com/frontiercode). The leaderboard table shows only each model's best effort; the page's embedded `data` object has every effort. Propose any target change to the user.
6. Dispatch one read-only scout to read a known file, and compare its report with the file.
7. Run the checks in `docs/skills.md` under "Validate skill metadata".

## Facts to recheck

Last checked on T3 0.1.18 for Linux on 2026-12-31. Tool schemas do not state these facts. Search for each anchor in `<T3 home>/runtime/versions/<active version>/t3`, or `t3.exe` on Windows. The file is large and minified, so print a short window around each match:

```text
rg -a -o '.{0,200}<anchor>.{0,400}' <build>
```

| Fact | Anchor |
| --- | --- |
| A child receives only the task string, plus one prefix line for its `role` | `function taskPrompt` |
| Every delegate gets T3's orchestration instructions, which encourage delegation, and nothing stops a child from delegating | `session.instructions.entry.put`, `OrchestratorMcpService.delegateTask` |
| An `opencode` child runs the `build` agent, or `plan` in plan mode | `agentFor=` |
| Outside full access, an `opencode` child asks before shell and edit commands | `sessionRules=` |
| A target on another provider or model does not inherit this thread's options | `function savedModelOptions` |
| An option ID the model does not offer fails | `rejected options` |
| An `opencode` thread keeps its native session when its model changes | `session.switchModel` |

## Settled decisions

The user settled these. A refresh MUST NOT silently reverse them. If evidence argues against one, report it and ask.

- The skill configures only the delegates. The orchestrator can run any model, so never name one.
- There are three roles: implementer, reviewer, and scout. The scout does both recon and gate runs, because a separate runner role only added a routing decision.
- The implementer runs on Devin over ACP. The scout and the reviewer run on the `opencode` driver. The scout needs its background execution: `execute` accepts `background: true` and reports completion.
- The reviewer uses a different model family from the implementer.
- No role uses `max` effort. A fallback may. SWE-2.1 at `low` is too weak for the scout.
- Only the scout may run an Anthropic model. Luna, Sonnet, and Sol at low effort are excluded from every role.
- Model-specific limits live only in the `limits` tables of `roles.toml`, so that swapping a role's model needs no change to `SKILL.md`. Never name a model in `SKILL.md`.
- When a model has a `fallback`, a rate limit moves the child to it immediately, without waiting for the reset. The fallback spends quota that the free model leaves unused, never quota reserved for other roles.
- The switch happens inside the child thread. A new child would lose the conversation and repeat finished work.
- A failed implementation never goes back to a delegate, because repeated attempts cost more than the orchestrator taking over.
- The scout never edits. The orchestrator makes prose and mechanical edits itself.
- Delegation uses T3 tools only.
- The skill stays project-agnostic.
