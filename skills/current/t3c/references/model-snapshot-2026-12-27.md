# Model selection snapshot

Read this file when reconsidering a `roles.toml` target. It records the evidence behind the current targets, as of the date below. Models, harnesses, and effort levels change often, so treat every number here as dated.

## Snapshot

- Date: 2026-12-27.
- T3 evidence: live `orchestrator_capabilities` output and delegated smoke tests on T3 0.1.18 for Windows.
- FrontierCode evidence: [Cognition's leaderboard](https://cognition.com/frontiercode), fetched 2026-12-27.
- Other SWE-2.1 evidence: [Cognition's release post](https://cognition.com/blog/swe-2-1), fetched 2026-12-27.
- Other Astra and Haiku evidence: [Artificial Analysis models](https://artificialanalysis.ai/models), fetched 2026-12-27. It lists no SWE-2.1 release.

## FrontierCode 2.0 by effort

Cognition's [FrontierCode leaderboard](https://cognition.com/frontiercode) measures whether a maintainer would merge the change. The visible table shows only each model's best effort. The rows below come from the per-effort data embedded in the same page.

| Model | Effort | Score | Pass rate | Cost per rollout | Output tokens | Role |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| SWE-2.1 | low | 16.7% | 18.7% | $0.39 | 31.2k | |
| SWE-2.1 | medium | 26.1% | 29.0% | $0.77 | 48.6k | scout |
| SWE-2.1 | high | 30.5% | 33.8% | $1.18 | 72.3k | |
| SWE-2.1 | xhigh | 37.4% | 41.2% | $2.38 | 147.8k | implementer |
| SWE-2.1 | max | 41.3% | 45.5% | $4.44 | 284.5k | |
| GPT-6.3 Astra | medium | 35.3% | 39.1% | $1.34 | 6.0k | |
| GPT-6.3 Astra | high | 39.3% | 43.5% | $2.22 | 11.1k | reviewer |
| GPT-6.3 Astra | xhigh | 43.9% | 48.0% | $2.89 | 17.9k | |
| Claude Haiku 5.5 | xhigh | 22.9% | 25.5% | $0.23 | 127.7k | previous scout |

- Cognition makes SWE-2.1 and runs this benchmark, so it is not an independent source for that model.
- SWE-2.1 ran in the Devin CLI, Astra in Codex, and Haiku in Claude Code. No row measures OpenCode, which every role uses.
- Cost is the mean spend at list API prices. It does not show what a subscription or gateway charges.
- The benchmark measures writing code. It does not directly measure review, recon, or gate runs.

## Other benchmarks

| Model | Source | Terminal-Bench 4.1 | Intelligence Index |
| --- | --- | ---: | ---: |
| SWE-2.1, effort not stated | Cognition | 50.0 | not published |
| GPT-6.3 Astra, high | Artificial Analysis | 64.1 | 57.6 |
| GPT-6.3 Astra, medium | Artificial Analysis | 60.6 | 53.7 |
| Claude Haiku 5.5, xhigh | Artificial Analysis | 28.8 | 31.2 |

The two sources use different harnesses, so compare across them only as a rough direction. Artificial Analysis also publishes FrontierCode 2.0 scores that differ from the leaderboard above, for example 45.0 for Astra at `high`. Do not mix the two sets.

## T3 target facts

- Every role uses provider instance `opencode`.
- `cliproxy/devin/swe-2-1` and `cliproxy/gpt-6.3-astra` each offer one option, `variant`, with `low`, `medium`, `high`, `xhigh`, and `max`.
- The catalog also lists `cliproxy/devin/swe-2-1-lightning` and `cliproxy/devin/swe-2-1-priority`. No role uses them.
- The catalog had no Devin ACP provider instance, and the `codex` instance was disabled. Both previous targets on those providers were unreachable.

## Why each target

| Role | Target | Evidence |
| --- | --- | --- |
| implementer | SWE-2.1 on OpenCode, `xhigh` | Its highest permitted effort, 11.3 points above `medium` on FrontierCode. The model and effort are unchanged; only the provider moved. |
| reviewer | GPT-6.3 Astra on OpenCode, `high` | Scores 1.9 points above the implementer on FrontierCode, and is a different model family, which reduces shared blind spots. |
| scout | SWE-2.1 on OpenCode, `medium` | Scores 3.2 points above the previous Haiku target on FrontierCode, at a higher list cost. `low` drops 9.4 points, and the user judged it too weak. Recon and gate runs do not need the implementer's effort. |

## Access and cost constraints

- No role uses `max` effort. The implementer starts at `xhigh`, so a retry has no higher permitted effort. It reuses the same target with the failure output and current diff as added context.

## Operational evidence

Each target ran one small delegated task on 2026-12-27. The tasks prove that the route works, not how the models handle hard work.

- Implementer: fixed a one-line bug without touching the test. The orchestrator reran the test, and it passed.
- Reviewer: found the pagination defect planted in a diff and gave a correct failing input.
- Scout: ran a suite with one deliberate failure and reported the failing test and exit code correctly. In a follow-up, it ran the suite through `execute` with `background: true`, got a job ID at once, and received the result as a completion notification.
- `task_status` returned the requested model and `variant` for each child. Its `executedModel` field was `null`, so T3 did not confirm independently which model served the request.
