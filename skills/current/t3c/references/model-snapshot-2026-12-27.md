# Model selection snapshot

Read this file when reconsidering a `roles.toml` target. It records the evidence behind the current targets, as of the date below. Models, harnesses, and effort levels change often, so treat every number here as dated.

## Snapshot

- Date: 2026-12-27.
- T3 evidence: live `orchestrator_capabilities` output and delegated smoke tests on T3 0.1.18 for Windows.
- SWE-2.1 evidence: [Cognition's release post](https://cognition.com/blog/swe-2-1), fetched 2026-12-27.
- Astra and Haiku evidence: [Artificial Analysis models](https://artificialanalysis.ai/models), fetched 2026-12-27. It lists no SWE-2.1 release.

## Published benchmark rows

Cognition ran SWE-2.1 in the Devin CLI harness, not in OpenCode, and does not state the effort level. The two sources use different harnesses, so compare across them only as a rough direction.

| Model | Source | Terminal-Bench 4.1 | FrontierCode 2.0 | Intelligence Index |
| --- | --- | ---: | ---: | ---: |
| SWE-2.1 | Cognition | 50.0 | 41.3 | not published |
| GPT-6.3 Astra, high | Artificial Analysis | 64.1 | 45.0 | 57.6 |
| GPT-6.3 Astra, medium | Artificial Analysis | 60.6 | 44.8 | 53.7 |
| Claude Haiku 5.5, xhigh | Artificial Analysis | 28.8 | 29.9 | 31.2 |

Neither source compares SWE-2.1 effort levels. The choice of `xhigh` for the implementer and `medium` for the scout is the user's, not a benchmark result.

## T3 target facts

- Every role uses provider instance `opencode`.
- `cliproxy/devin/swe-2-1` and `cliproxy/gpt-6.3-astra` each offer one option, `variant`, with `low`, `medium`, `high`, `xhigh`, and `max`.
- The catalog also lists `cliproxy/devin/swe-2-1-lightning` and `cliproxy/devin/swe-2-1-priority`. No role uses them.
- The catalog had no Devin ACP provider instance, and the `codex` instance was disabled. Both previous targets on those providers were unreachable.

## Why each target

| Role | Target | Evidence |
| --- | --- | --- |
| implementer | SWE-2.1 on OpenCode, `xhigh` | Trained for long-horizon coding work. The model and effort are unchanged; only the provider moved. |
| reviewer | GPT-6.3 Astra on OpenCode, `high` | Stronger published coding rows than SWE-2.1, and a different model family from the implementer, which avoids shared blind spots. |
| scout | SWE-2.1 on OpenCode, `medium` | Published coding rows above Haiku's. The user judged `low` too weak, and recon and gate runs do not need the implementer's effort. |

## Access and cost constraints

- No role uses `max` effort. The implementer starts at `xhigh`, so a retry has no higher permitted effort. It reuses the same target with the failure output and current diff as added context.

## Operational evidence

Each target ran one small delegated task on 2026-12-27. The tasks prove that the route works, not how the models handle hard work.

- Implementer: fixed a one-line bug without touching the test. The orchestrator reran the test, and it passed.
- Reviewer: found the pagination defect planted in a diff and gave a correct failing input.
- Scout: ran a suite with one deliberate failure and reported the failing test and exit code correctly. In a follow-up, it ran the suite through `execute` with `background: true`, got a job ID at once, and received the result as a completion notification.
- `task_status` returned the requested model and `variant` for each child. Its `executedModel` field was `null`, so T3 did not confirm independently which model served the request.
