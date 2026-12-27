# Model selection snapshot

Read this file when reconsidering a `roles.toml` target. All data was collected on 2026-12-27. Models and effort levels change often, so check the date before you rely on a number.

## FrontierCode 2.0 by effort

The [FrontierCode leaderboard](https://cognition.com/frontiercode) measures whether a maintainer would merge the change. These rows come from the per-effort data embedded in that page.

| Model | Effort | Score | Cost per rollout | Role |
| --- | --- | ---: | ---: | --- |
| SWE-2.1 | low | 16.7% | $0.39 | |
| SWE-2.1 | medium | 26.1% | $0.77 | scout |
| SWE-2.1 | high | 30.5% | $1.18 | |
| SWE-2.1 | xhigh | 37.4% | $2.38 | implementer |
| SWE-2.1 | max | 41.3% | $4.44 | |
| GPT-6.3 Astra | medium | 35.3% | $1.34 | |
| GPT-6.3 Astra | high | 39.3% | $2.22 | reviewer |
| GPT-6.3 Astra | xhigh | 43.9% | $2.89 | |

- Cognition makes SWE-2.1 and runs this benchmark, so it is not an independent source for that model.
- SWE-2.1 ran in the Devin CLI and Astra in Codex. No row measures OpenCode, which every role uses.
- Costs are list API prices, not subscription or gateway charges.
- The benchmark measures writing code, not review, recon, or gate runs.

[Artificial Analysis](https://artificialanalysis.ai/models) lists no SWE-2.1 release. It scores Astra at `high` 57.6 on its Intelligence Index and 64.1 on Terminal-Bench 4.1. [Cognition reports](https://cognition.com/blog/swe-2-1) 50.0 for SWE-2.1 on Terminal-Bench 4.1, without stating the effort.

## Why each target

- **Implementer:** `xhigh` is the highest effort the user permits. It scores 11.3 points above `medium`.
- **Reviewer:** Astra scores 1.9 points above the implementer and comes from a different model family, which reduces shared blind spots.
- **Scout:** `medium` scores 9.4 points above `low`. Recon and gate runs do not need the implementer's effort.

## Route check

Each target completed one small delegated task through T3 0.1.18 on Windows. The tasks prove that the route works, not how the models handle hard work. T3 returned the requested model and effort, but its `executedModel` field was `null`.
