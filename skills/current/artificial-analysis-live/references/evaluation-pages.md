# Artificial Analysis evaluation pages

Use this guide for dedicated benchmark pages at `/evaluations/<slug>`, the Coding Agent Index at `/agents/coding-agents`, and the model catalog at `/models`.

## Contents

- [Source routing](#source-routing)
- [Generic command](#generic-command)
- [Tables on a page](#tables-on-a-page)
- [Metric catalog](#metric-catalog)
- [Extraction](#extraction)
- [Comparability](#comparability)
- [Evidence and comparison gates](#evidence-and-comparison-gates)
- [URL and artifact safety](#url-and-artifact-safety)

## Source routing

Query provider endpoint speed, latency, and price by running `fetch` on `/leaderboards/providers`, then running `query`.

Query published capability indices from the free models API by running `fetch`, then running `query`. The free API does not supply individual benchmark scores.

Query dedicated benchmark leaderboards at `/evaluations/<slug>` with `evaluation <url>`.

Find the evaluation or subscore that measures something by running `catalog --search`.

Query every catalog metric for chosen model variants by running `metrics --select`. The catalog covers far more variants than an evaluation page embeds, but it holds headline scores and few subscores. Use both sources when a question needs a subscore and full coverage.

Use `eval-cost` for derived per-variant evaluation costs. Read [Evaluation cost](cli.md#evaluation-cost) for pricing sources, cache assumptions, and the rollout denominator.

Dedicated evaluation pages remain separate from official model snapshot metrics.

Evaluator input accepts public HTML or Next.js Flight payloads, or saved HTML/RSC files via `--input` for reproducible local extraction without network requests.

## Generic command

```text
uv run --script <skill-dir>/scripts/cli.py evaluation \
  https://artificialanalysis.ai/evaluations/<benchmark-slug> \
  --sort-by score --order desc --limit 25 \
  --output-json <temp-dir>/evaluation.json
```

Saved response:

```text
uv run --script <skill-dir>/scripts/cli.py evaluation \
  --input <temp-dir>/evaluation.html
```

This command returns source metadata, frame and row counts, applied filters, and rows. Rows copied directly from the page set `value_status: "published"`. Sorted, limited, and calculated values set `value_status: "derived"`.

## Tables on a page

`tables` lists every table that the page embeds, with its `index`, `path`, `row_count`, numeric `fields`, and whether it was `selected`. Some pages embed two results: HealthBench and CritPt v2 each publish a second table of equal length. Others embed a short chart table and a longer one with fewer fields. Check the list before treating `rows` as everything the page publishes.

```text
uv run --script <skill-dir>/scripts/cli.py evaluation \
  https://artificialanalysis.ai/evaluations/healthbench --table 1 \
  --sort-by slices.theme.context_seeking --order desc
```

- Without `--table`, `rows` holds the largest list with a known score field, or else the largest model table. The first one wins a tie.
- `--table` reads the embedded table even when the page has a catalog manifest.
- Table indexes follow page order and can change when the page changes. Match on `fields` or `path`.
- `unreadable_rows` counts list items that have no recognizable name. Report it when it is not zero.
- `is_model_table` is false for chart points, example files, and similar lists.
- In a field path, `[]` stands for every item of a list inside the row. `--sort-by` does not accept such paths.

## Metric catalog

```text
uv run --script <skill-dir>/scripts/cli.py catalog --search "clarification"
uv run --script <skill-dir>/scripts/cli.py metrics --select "Claude Opus 5.6:low"
uv run --script <skill-dir>/scripts/cli.py metrics --select "Claude Opus 5.6" --metric healthbench --metric gdpval
```

- `catalog` joins the live evaluation index with a reviewed guide: `measures`, `limits`, `catalog_keys`, and `fields`. `--search` matches any of the words, ranks entries that match more words first, and lists the `matched_fields`.
- `drift` names evaluations and metric keys that the guide lacks, and those that the site no longer publishes. `--deep` also reads every page and reports `unknown_fields` or the reason a page is unreadable. It makes about 70 requests; use it to audit coverage, not to answer a question.
- `metrics` selectors follow the same rules as `compare`. Paths are dotted; items of a list are keyed by their `slug`.
- `missing` names a whole key when the variant publishes nothing under it, or the exact paths that other variants publish. Missing means unpublished, never zero.
- Read `catalog_note` before comparing a catalog value with a page score. Some keys use another scale or cover only one of the page's tables.

## Extraction

- Parse Next.js `self.__next_f.push(...)` payloads and standard colon-delimited RSC frames.
- Most evaluation pages embed a model subset, each row with a generic `score`, `tokenCounts`, and `evalCost`, and report `coverage: embedded_rows`. Treat the rows as a subset, not the full catalog.
- Decision-model, Progress Index, PersonalityBench, and Coding Agent Index rows have no generic `score`. Read their `fields` for the metric name.
- When a page publishes a catalog manifest, live `evaluation` runs follow the same-origin HTTPS manifest and decode the frontend AES-GCM/gzip payload to retrieve the full catalog.
- Set `coverage: manifest_models` when catalog retrieval succeeds. Record the manifest URL, retrieval timestamp, and SHA-256 hash in `population_source` separately from the page payload.
- Replaying saved HTML never makes network requests. A saved page containing a manifest but only initial rows reports `coverage: initial_models_only`. Present this accurately as a partial subset rather than the full population.
- Legacy embedded score rows remain supported. Generic extraction cannot guarantee unannounced future page layouts.
- Preserve unknown fields in the output payload. Field preservation does not establish units or benchmark semantics.
- If no recognizable rows exist, raise an extraction error. If manifest decoding fails, raise an error; do not silently fall back to initial rows.
- Select published metric paths explicitly. Read the row keys first: current pages use `score`, and older payloads use names such as `automationBenchPartialScore` and `automationBenchBreakdown.strictScore`. The `automationBenchBreakdown.strictScore` metric measures full workflow success, whereas `completion` measures partial attempt progress.
- Keep missing metrics recorded as missing even when their model appears in the catalog. Fail sorting requests when values are missing or incomparable instead of returning an unsorted list as a ranking.

## Comparability

- Keep dedicated benchmark scores separate from official model snapshot metrics (`intelligence`, `coding`, `agentic`).
- Retain the benchmark version, task count, repeat count, test harness, sandbox configuration, and score definition with rows whenever the source exposes them. Benchmark versions change across evaluation runs.
- Preserve cost and token scopes separately. API evaluation spend, subscription quotas, per-task costs, and per-attempt costs represent distinct quantities.
- Mark calculated values such as total cost divided by task count as derived, even when both inputs come directly from published fields.
- NEVER average scores across benchmark populations into a single composite quality score without explicit normalization and defined workloads.

## Evidence and comparison gates

Rows copied directly from the page retain `value_status: "published"`. Sorting, limiting, arithmetic operations, and derived classifications remain `value_status: "derived"`.

When available, additive metric evidence records raw and normalized values, units, source path, source field, parser version, artifact hash, semantics, and comparison eligibility.

Retain missing, placeholder, malformed, non-finite, unit-mismatched, mixed-scope, or unverified semantic values in the output, but block them from comparison operations.

Lossless JSON source artifacts serve as the authoritative reference for unknown fields. Markdown and TSV exports provide fixed column views.

NEVER merge dedicated benchmark scores with official model snapshot quality metrics based solely on matching model labels.

Record only verified published release and population evidence from the source. Set release and population fields to `null` and attach a `requirements_claim` overlap note when evidence is absent.

## URL and artifact safety

Public URL inputs require HTTPS. Redact query credentials before sending requests.

Pass `--input <file>` for deterministic local HTML or RSC replay. Set `freshness.mode: "snapshot"` for historical files.

Store source bytes using SHA-256 content addressing with immutable manifests. NEVER persist authorization headers, cookie headers, or raw environment file values.
