# Artificial Analysis command routing


## Section index

- [Commands](#commands)
  - [fetch](#fetch)
  - [compare](#compare)
  - [query](#query)
  - [qa](#qa)
  - [evaluation](#evaluation)
  - [metrics and catalog](#metrics-and-catalog)
  - [eval-cost](#eval-cost)
  - [stats](#stats)
  - [diff](#diff)
  - [diagnose](#diagnose)
  - [Error and credential routing](#error-and-credential-routing)
  - [schema](#schema)
- [RPC mode](#rpc-mode)
- [Reliability defaults](#reliability-defaults)

Scope: exact command selection, invocation examples, RPC mode, reliability behavior.

## Commands

### fetch
Fetch a live snapshot from the provider leaderboard RSC source and authenticated official model API.

```bash
uv run --script <skill-dir>/scripts/cli.py fetch
```

Schema-v2 snapshot structure:
- One canonical model record per slug.
- Slim provider endpoint records joined by `model_slug`.
- Free API canonical model pricing supplies input, output, cache-hit, and cache-write rates.
- Provider endpoint pricing remains separate from model pricing.

### compare
Compare canonical models across published releases and reasoning efforts without duplicating provider endpoints:

```bash
uv run --script <skill-dir>/scripts/cli.py compare \
  --select "Muse Spark 1.3" --select "Astra:low,non-reasoning"
```

Run `fetch` first for current questions. Each repeated `--select` names a release, optionally followed by `:effort,effort`. An unrestricted release selects all observed variants. Family matching uses published release names and slugs. Ambiguous names and missing requested efforts raise errors.

Translate user natural-language requests into selectors. Use `compare` for multi-model comparison. Discover unknown effort labels from the source.
For dedicated benchmark comparisons, discover variants with `compare`, then read the benchmark with `evaluation`. Match exact canonical model slugs, preserve page metric names, and report missing variants. Keep page results separate from API composite scores.
### query
Filter and sort snapshot rows deterministically.

```bash
uv run --script <skill-dir>/scripts/cli.py query --model claude-opus-5-6 --sort-by speed --order desc --limit 5
```

### qa
Translate a natural-language question into query arguments.

```bash
uv run --script <skill-dir>/scripts/cli.py qa "best provider for claude opus 5.6 by speed top 3"
```

### evaluation
Extract model scores from a dedicated public benchmark page or replayed HTML/RSC file:

```bash
uv run --script <skill-dir>/scripts/cli.py evaluation \
  https://artificialanalysis.ai/evaluations/<benchmark-slug> --sort-by score --order desc --limit 10
uv run --script <skill-dir>/scripts/cli.py evaluation --input <temp-dir>/evaluation.html
```

Generic evaluation extraction depends on page schema structure. Dedicated page scores remain separate from official model snapshot metrics.

### metrics and catalog
Find what measures a skill, then read it for the chosen variants:

```bash
uv run --script <skill-dir>/scripts/cli.py catalog --search "vague"
uv run --script <skill-dir>/scripts/cli.py metrics --select "Claude Opus 5.6:low" --metric healthbench
```

Both read public pages without an API key. Use `evaluation` for subscores that the catalog lacks.

### eval-cost
Estimate per-variant evaluation cost. Use the page metric and the total rollout count from the methodology; FrontierCode 2.0 has 132 tasks with three attempts each.

```bash
uv run --script <skill-dir>/scripts/cli.py eval-cost \
  https://artificialanalysis.ai/evaluations/frontiercode-2-0 \
  --metric score --attempts 396 --snapshot <temp-dir>/full-data.json
```

A published `evalCost.total` wins and is AA's measured cost. Without it, the calculation assumes all cacheable input is cached and uses the manifest cache-hit price, then the snapshot cache-hit price, and falls back to input pricing when neither is available. That fallback is derived, not measured. Missing inputs yield null. Snapshot pricing is optional and joined by exact slug. This command is CLI-only.

### stats
Display snapshot counts and top providers.

```bash
uv run --script <skill-dir>/scripts/cli.py stats
```

### diff
Compare snapshots while preserving legacy endpoint and provider keys:

```bash
uv run --script <skill-dir>/scripts/cli.py diff old.json new.json
uv run --script <skill-dir>/scripts/cli.py diff old.json new.json --schema-aware
```

Pass `--schema-aware` to inspect model, field, metric, evidence/status, freshness/parser/schema, duplicate, or diagnostic changes. Matching uses stable IDs first. Treat possible renames as suggestions without merging records.

### diagnose
Inspect local health without fetching:

```bash
uv run --script <skill-dir>/scripts/cli.py diagnose \
  --snapshot <temp-dir>/snapshot.json --cache-dir <temp-dir>/aa-cache
```

Reports redacted snapshot, cache, schema, parser, freshness, artifact, and diagnostic state. Runs locally without network requests. RPC mode returns one response per input line.

### Error and credential routing
- Pass `--json-errors` to write one compact redacted error object to stdout. Pass `--legacy-errors` for human-readable stderr errors.
- RPC returns stable error codes and one response per non-empty request.
- Set `ARTIFICIAL_ANALYSIS_API_KEY` in the environment or set `ARTIFICIAL_ANALYSIS_ENV_FILE` to a restricted file path outside the skill tree. Pass credentials through environment variables rather than command arguments.
- Do not rely on skill-root or ancestor `.env` files.
- Asset-sync processes MUST exclude `.env` and secret files when generating homes.
- Provide HTTPS URLs to `evaluation`, or use `--input` for local saved HTML/RSC files. Credential query parameters are redacted automatically.

### schema
Output the machine-readable capability contract.

```bash
uv run --script <skill-dir>/scripts/cli.py schema
```

## RPC mode
Use RPC mode when another process consumes JSONL envelopes.

```bash
uv run --script <skill-dir>/scripts/cli.py --mode rpc
```

## Reliability defaults
- ETag cache and 304 reuse use `freshness.mode: "cache-revalidated"`.
- Fall back to the last-good snapshot when `--stale-policy allow-last-good` or `--allow-stale` is enabled.
- `--strict` serves as the alias for the `error` policy.
- Enforce sanity thresholds with `--min-endpoints` and `--min-providers`.
- Local inputs set `freshness.mode: "snapshot"` and `historical: true`.
