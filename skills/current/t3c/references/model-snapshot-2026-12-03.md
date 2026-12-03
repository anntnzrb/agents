# Model selection snapshot

Read this file when reconsidering a `roles.toml` target. It records the evidence behind the current targets, as of the date below. Models, harnesses, and effort levels change often, so treat every number here as dated.

## Snapshot

- Date: 2026-12-03.
- Primary model evidence: [Cognition's SWE-2.1 release post](https://cognition.com/blog/swe-2-1) and [Devin model documentation](https://docs.devin.ai/desktop/models), fetched 2026-12-03.
- T3 evidence: live `orchestrator_capabilities` output and T3 source inspection on 2026-12-03.
- Artificial Analysis evidence: unavailable for this snapshot. The live fetch failed with `Missing sections in RSC payload: models, hostsModels`; the last-good local snapshot predated SWE-2.1.

## Published benchmark rows

Cognition published these rows for SWE-2.1. Closed models ran in their own harnesses, while SWE-2.1 ran in the Devin CLI harness. Treat the comparison as directional, not harness-neutral.

| Benchmark | SWE-2.1 | GPT-6.2 Sol | Claude Opus 5.5 |
| --- | ---: | ---: | ---: |
| Terminal-Bench 4.1 | 50.0 | 61.5 | 65.8 |
| FrontierCode 2.0 | 41.3 | 43.8 | 47.3 |
| ProgramBench | 44.0 | 66.0 | 65.0 |
| SWE Marathon | 54.9 | 68.8 | 73.1 |
| SWE-Atlas QA | 71.0 | 61.3 | 77.4 |

No published row isolates the quality delta of `thought_level = "xhigh"`. Treat XHigh as a latency and token-tradeoff choice, not as a benchmark-proven uplift.

## T3 target facts

- Provider instance: `acpRegistry_devin`.
- Model ID: `swe-2-1-medium`. The `medium` suffix is part of the exposed ACP model ID, not the selected thought level.
- Options: `mode = "bypass"`, `thought_level = "xhigh"`, `speed = "standard"`.
- T3 treats `mode` as an agent-mode option. Explicitly picking `bypass` makes the target suitable only for a full-access parent thread.
- T3 has no delegate concurrency setting. Parallelism comes from multiple async `delegate_task` calls.
- Devin has native subagent support through ACP metadata. Those native children are not the same objects as T3 app-owned delegated tasks, so t3c briefs continue to forbid delegation.

## Why each target

| Role | Target | Evidence |
| --- | --- | --- |
| implementer | Devin SWE-2.1, XHigh, standard speed, bypass mode | SWE-2.1 is trained and evaluated for long-horizon work in the Devin CLI harness. Its published scores do not lead frontier models, but the implementer benefits most from native harness fit and sustained tool use. |
| reviewer | GPT-6.2 Sol, medium | Published coding rows favor Sol over SWE-2.1 on most listed benchmarks. Keeping a different model family also avoids correlated reviewer blind spots. |
| scout | Claude Haiku 5.5 on OpenCode, xhigh variant | Recon and gate runs are high-volume, read-only work. The OpenCode driver remains the verified scout driver, and SWE-2.1 XHigh would add cost and latency without a matching requirement. |

## Access and cost constraints

- No role uses `max` effort.
- The implementer starts at XHigh, so a retry has no permitted higher-effort escalation. A retry uses the same target with the failure output and current diff as added context.
- `speed = "standard"` is deliberate. Ultrafast is out of scope for this routing change.
- Public Devin pricing and promotions are dated and plan-dependent. Do not encode them as routing evidence beyond this snapshot's date.

## Operational evidence

- The target appeared in the live T3 catalog with the exact provider, model, and option values above.
- A read-only delegated smoke test against the exact implementer target completed with PASS on 2026-12-03. It reported the expected target and made no edits.
