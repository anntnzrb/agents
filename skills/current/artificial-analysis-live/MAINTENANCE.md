# Maintain artificial-analysis-live

Maintainer procedure, not loaded by SKILL.md. Run it when `catalog` reports a non-empty `drift` list, when `catalog --deep` reports `unknown_fields` or an unreadable page, or when `evaluation` fails on a page that Artificial Analysis still publishes.

## Update the metric guide

`<skill-dir>/lib/artificial_analysis/evaluation_guide.json` holds the reviewed descriptions. The live site supplies names, summaries, and scores.

1. Run `uv run --script <skill-dir>/scripts/cli.py catalog --deep`.
2. For each new evaluation, read its page and AA's [methodology](https://artificialanalysis.ai/methodology). Add an entry with `url`, `group`, `measures`, `catalog_keys`, and `fields`. Add `limits` for anything that would mislead a reader who sees only the score.
3. For each new metric key, run `metrics` and `evaluation` for the same variants. Add the key to an evaluation's `catalog_keys` only when the values are equal, allowing for a documented scale difference. Otherwise add it to `other_catalog_keys`.
4. For each unknown field, add its dotted path to the evaluation's `fields`. `*` matches one path segment. Put a field in `shared_fields` only when unrelated pages publish it.
5. For a delisted evaluation, set `"unlisted": true` while its page still loads. Remove the entry when the page is gone.
6. Mark an interpretation that AA does not state as an inference in `limits` or `field_notes`.
7. Rerun `catalog --deep`. Every drift list and `unknown_fields` list must be empty, and every page readable.

`is_metric_field` in `<skill-dir>/lib/artificial_analysis/tables.py` excludes cost, token, timing, interval, and identity numbers from this check. Extend it only for that kind of field, never to hide an unreviewed result.
