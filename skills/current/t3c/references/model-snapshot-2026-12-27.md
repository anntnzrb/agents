# Model selection snapshot

Read this file when reconsidering a `roles.toml` target. Data was collected on 2026-12-27 unless a section gives another date. Models and effort levels change often, so check the date before you rely on a number.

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

## SWE-2.1 rate limits

Collected on 2026-12-29. This is the evidence for the model's `limits` table in `roles.toml`.

- Cognition publishes no limit for free models in the Devin CLI. The [Devin billing docs](https://docs.devin.ai/admin/billing/self-serve#free-mode) apply the two-session cap to cloud sessions and call it separate from free CLI models.
- One Devin Pro user [measured](https://github.com/iloveswiming909/opengrandprix4/pull/151) caps of about 256M input tokens per rolling 3 hours and 1.29B per day.
- Another user [reported](https://github.com/CognitionAI/devin-cli/issues/66) 44 limit errors in two days with at most two concurrent sessions on SWE-2. Two implementers therefore reduce limits but do not prevent them.
- In one Devin Pro account's logs, 9 of 11 resets on 2026-12-28 were at most 5 minutes away. The other two were about 21 and 38 minutes away.
- An `opencode` child retried for 10 minutes before T3 reported its rate limit. This was observed once. The delay is T3's fixed retry budget, so an immediate switch needs OpenCode to stop retrying on its own.
- The error names a "free model rate limit" and suggests another model. `devin models` lists the fallback at $0.30 input, $0.01 cached input, and $1.20 output per 1M tokens, and Devin [charges only non-free models to the plan quota](https://docs.devin.ai/desktop/accounts/quota.md#free-models). The fallback should therefore stay available during the limit, but nobody has observed that yet. Other free Devin models may share the limit.
- A test child changed from SWE-2.1 to the fallback in the same native session and recalled a word that existed only in the earlier conversation.
- The 5-minute launch gap is a starting guess, not a measured value.

## Route check

Each target completed one small delegated task through T3 0.1.18 on Windows. The tasks prove that the route works, not how the models handle hard work. T3 returned the requested model and effort, but its `executedModel` field was `null`.
