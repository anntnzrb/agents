---
name: flight-live
description: "Use when searching live flights, comparing airfare across dates, filtering nonstop routes, or ranking travel options."
license: AGPL-3.0-or-later
compatibility: Requires `uv` and the sibling `agent-browser` skill. Network access required.
metadata:
  author: anntnzrb

---

# flight-live

Operator manual for the bundled read-only flight CLI.

## Credentials

No credentials. No API keys. No commercial APIs.

## Entry points

- From skill root: `uv run --script <skill-dir>/scripts/cli.py ...`
- From anywhere: `uv run --script <skill-dir>/scripts/cli.py ...`
- If `SKILLS_DIR` is not set: `uv run --script <skill-dir>/scripts/cli.py ...`
- For process integration: `uv run --script <skill-dir>/scripts/cli.py --mode rpc`
- Offline schema, no network: `uv run --script <skill-dir>/scripts/cli.py --schema`

## Core rule

Prefer `--llm-json` unless user asks for human text.

## Fast pattern

```bash
uv run --script <skill-dir>/scripts/cli.py \
  --origin GYE \
  --destination MIA \
  --depart-start 2026-08-01 \
  --depart-end 2026-10-31 \
  --trip-type roundtrip \
  --stay-min 4 \
  --stay-max 10 \
  --llm-json
```

## Failure handling

With `--llm-json`, a failure prints `{"ok":false,"error":{"code","message"}}` on stdout. Codes: `MISSING_EXECUTABLE` (exit `127`), `SEARCH_FAILED` and `INVALID_REQUEST` (exit `1`). Check `ok` before reading results. Human-mode failures and usage errors go to stderr.

Common failures:

- missing `uv` or unavailable sibling `agent-browser` wrapper (hard fail)
- provider execution/network failures (hard fail)
- over-constrained filters (empty shortlist with guidance in `decision.actions`)

Recovery order:

1. run `uv run --script <agent-browser-skill-dir>/scripts/cli.py --version`
2. widen date window
3. disable `--nonstop`
4. raise/remove `--max-budget`
5. relax `--stay-min/--stay-max`

## Evidence fields to trust most

Top-level:

- `warnings`
- `summary.planner_received`
- `summary.after_filters`
- `summary.returned`
- `resolved.origin.iata` / `resolved.destination.iata`
- `insights.weekend_premium_pct`
- `decision.recommendation`

Per result:

- `effective_price`
- `nonstop`
- `depart_date` / `return_date`
- `score`
- `reasons`
- `hints`

## RPC usage

Use RPC for strict JSONL envelopes (`ping`, `get_schema`, `search`).

## Required follow-up reads

| Need | Read | When |
| --- | --- | --- |
| CLI flags, output modes, and wrapper details | `references/cli.md` | Before relying on a flag or output field `SKILL.md` does not show |
| Search commands and trusted fields | `references/cheatsheet.md` | Constructing or interpreting a search |
| Decision workflow | `references/workflows.md` | Comparing options or presenting recommendations |
| JSONL request and response contract | `references/rpc.md` | Using `--mode rpc` |
| Failure diagnosis | `references/troubleshooting.md` | Any provider, filter, or RPC failure |
