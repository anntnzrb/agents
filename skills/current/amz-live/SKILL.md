---
name: amz-live
description: "Use when searching Amazon products, comparing live prices, filtering ratings, finding deals, or shortlisting items."
license: AGPL-3.0-or-later
compatibility: Requires `uv`. Uses bundled skill-local `scripts/cli.py`. Network access required for live mode.
metadata:
  author: anntnzrb

---

# amz-live

Read-only Amazon catalog search through the bundled skill-local CLI. Use it for Amazon product discovery, price comparison, shortlist generation, cheap-but-decent recommendations, connector/type-specific cable hunts, structured output, delivery-location reruns, and process/RPC integration.

## Entry points

- From the skill root: `uv run --script <skill-dir>/scripts/cli.py ...`
- If `SKILLS_DIR` is set: `uv run --script <skill-dir>/scripts/cli.py ...`
- Otherwise resolve the skill directory, then run `uv run --script <skill-dir>/scripts/cli.py ...`
- For process integration: `uv run --script <skill-dir>/scripts/cli.py --mode rpc`

## Core rules

- Prefer `--llm-json` unless the user explicitly wants human text
- Start cheap; avoid `--details` on a broad first pass unless the shortlist is already tiny
- Set `--zip` for a US delivery session; check `summary.delivery_location` before comparing prices
- Add `--details --detail-limit 2` only for finalists
- Add `--scoring` when the user wants “best”, “good enough”, “not trash”, “value”, or ranking help
- Answer from envelope fields, not vibes
- With `--llm-json`, a failure prints `{"ok":false,"error":{"code","message"}}` on stdout and exits `1`. Check `ok` before reading results; human-mode failures go to stderr
- For Prime deals, read `references/operational-contract.md` before reporting discounts or membership requirements
- For US Prime deals, search product keywords with `--zip` and `--deals`. `--badge "Prime"` keeps event or membership labels; use `prime_exclusive` for membership claims. The CLI discovers the current deal filter. Inspect `query.deal_refinement`; an event name alone is not a deal catalog
- Do not dump raw JSON unless asked

## Required follow-up reads

|Need|Read|When|
|---|---|---|
|CLI flags and machine-readable contract|`references/cli.md`|Before relying on a flag or output field `SKILL.md` does not show|
|Shortest correct command|`references/cheatsheet.md`|For discovery, shortlist, details, scoring, zip-aware search, fixture parsing, or trusted fields|
|Multi-step routing|`references/workflows.md`|For recommendations, accessory filtering, finalist validation, locality reruns, enrichment, or answer shape|
|Operational contract|`references/operational-contract.md`|For deals, membership prices, output modes, locality, enrichment, scoring, failures, or evidence fields|
|Process integration|`references/rpc.md`|For `--mode rpc`, request/response schema, `zipCode`, or `query.zip_code`|
|Recovery|`references/troubleshooting.md`|For blocked fetches, sparse details, locale drift, parser drift, conflicting fields, or fixture debugging|

## Workflow

1. Identify the task shape:
   - discovery
   - shortlist/ranking
   - detail validation
   - programmatic integration
   - blocked fetch debugging
   - location-sensitive reruns
2. Run an `--llm-json` discovery pass with `--limit 10`; add `--zip` if locality matters
3. Tighten with `--max-price`, `--min-rating`, `--include`, `--exclude`, `--title-contains`, `--badge`, `--zip`, `--page`, `--pages`, or `--amazon-sort`
4. For finalists, rerun with `--details --detail-limit 2 --scoring --limit 5`
5. Inspect top 3-5 results, then summarize price, rating, review count, brand, merchant trust when available, delivery-locality caveat when using `--zip`, and mismatch/risk

## Reference routing

Use the Required follow-up reads table near the top of this file; do not preload references for routine searches.
