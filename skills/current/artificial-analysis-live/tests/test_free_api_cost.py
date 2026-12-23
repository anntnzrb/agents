"""Contracts for free API pagination and evaluation cost."""

import json
import os
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import pytest

from artificial_analysis import cli, rsc
from artificial_analysis.contracts import as_dict, as_list, parse_json


@pytest.mark.parametrize("version", [5, 5.1])
def test_free_api_collects_pages_and_preserves_nulls(version: float) -> None:
    def page(
        _key: str, *, timeout_seconds: float, url: str | None = None, **_kwargs: object
    ) -> rsc.FetchResult:
        _ = timeout_seconds
        number = 2 if url and "page=2" in url else 1
        body = json.dumps(
            {
                "tier": "free",
                "intelligence_index_version": version,
                "pagination": {
                    "page": number,
                    "page_size": 200,
                    "total_pages": 2,
                    "has_more": number == 1,
                },
                "data": [
                    {
                        "slug": f"m{number}",
                        "name": f"M{number}",
                        "model_creator": {},
                        "pricing": {"price_1m_input_tokens": 1},
                        "performance": {"median_output_tokens_per_second": 2},
                        "evaluations": {"artificial_analysis_intelligence_index": None},
                    }
                ],
            }
        )
        return rsc.FetchResult(body, 200, {}, "2026-01-01T00:00:00+00:00")

    with patch.object(rsc, "fetch_models", side_effect=page):
        result = rsc.fetch_all_models("key")
    payload = as_dict(parse_json(result.body))
    assert payload["intelligence_index_version"] == version
    models = rsc.normalize_official_models(result.body)
    assert [model["slug"] for model in models] == ["m1", "m2"]
    assert as_dict(models[0]["evaluations"])["intelligence_index"] is None
    assert models[0]["median_output_tokens_per_second"] == 2


def test_cost_prices_cache_and_marks_assumptions() -> None:
    from artificial_analysis.eval_cost import derive_eval_cost

    rows: list[dict[str, object]] = [
        {
            "slug": "model",
            "name": "Model (high)",
            "frontierCode20": 0.5,
            "canonicalEvalTokenCounts": {
                "frontierCode20": {
                    "input": 1000000,
                    "answer": 100000,
                    "reasoning": 100000,
                    "cacheableInput": 800000,
                }
            },
            "price1mInputTokens": 2,
            "price1mOutputTokens": 10,
        }
    ]
    priced = derive_eval_cost(
        rows,
        "frontierCode20",
        396,
        {"model": {"price_1m_cache_hit_tokens": 0.5}},
        source_url="https://example.test/evaluation",
        manifest_hash="abc",
    )
    assert priced[0]["total_cost_usd"] == 2.8
    assert priced[0]["cost_per_task_usd"] == pytest.approx(2.8 / 396)
    assert priced[0]["value_status"] == "derived"
    assert priced[0]["manifest_hash"] == "abc"
    assert priced[0]["cache_pricing"] == "cache_hit_assumed"
    rows[0]["cacheHitPrice"] = 0.25
    manifest_priced = derive_eval_cost(
        rows,
        "frontierCode20",
        396,
        {"model": {"price_1m_cache_hit_tokens": 0.5}},
        source_url="https://example.test/evaluation",
        manifest_hash="abc",
    )
    assert manifest_priced[0]["total_cost_usd"] == 2.6
    assert (
        as_dict(manifest_priced[0]["pricing_source"])["cache_hit"]
        == "evaluation_manifest"
    )


def test_cost_prefers_the_published_total() -> None:
    from artificial_analysis.eval_cost import derive_eval_cost

    rows: list[dict[str, object]] = [
        {
            "slug": "model",
            "score": 0.5,
            "tokenCounts": {"inputTokens": 1000000, "outputTokens": 200000},
            "evalCost": {"total": 99.0},
            "price1mInputTokens": 2,
        }
    ]
    priced = derive_eval_cost(
        rows,
        "score",
        198,
        {},
        source_url="https://example.test/evaluation",
        manifest_hash=None,
    )
    assert priced[0]["total_cost_usd"] == 99.0
    assert priced[0]["cost_per_task_usd"] == pytest.approx(0.5)
    assert priced[0]["total_cost_status"] == "published"
    assert priced[0]["cache_pricing"] == "published_total"


def test_provider_manifest_decodes_complete_endpoint_population() -> None:
    import gzip
    import hashlib

    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    key = bytes(range(32))
    rows = [{"host": {"slug": "host"}, "model": {"slug": "model"}}]
    raw = AESGCM(key).encrypt(
        hashlib.sha256(key).digest()[:12],
        gzip.compress(json.dumps(rows).encode()),
        None,
    )
    assert rsc.decode_provider_manifest(raw, key.hex()) == rows


def test_eval_cost_cli_replays_page_and_joins_snapshot(tmp_path: Path) -> None:
    snapshot = tmp_path / "snapshot.json"
    _ = snapshot.write_text(
        json.dumps(
            {
                "models": [
                    {
                        "slug": "model-high",
                        "pricing": {"price_1m_cache_hit_tokens": 0.5},
                    }
                ]
            }
        ),
        encoding="utf-8",
    )
    fixture = Path(__file__).parent / "fixtures" / "eval-cost" / "frontier.rsc"
    cli = Path(__file__).resolve().parents[1] / "scripts" / "cli.py"
    env = {name: os.environ[name] for name in ("PATH", "HOME") if name in os.environ}
    completed = subprocess.run(
        [
            sys.executable,
            str(cli),
            "eval-cost",
            "--input",
            str(fixture),
            "--metric",
            "frontierCode20",
            "--attempts",
            "396",
            "--snapshot",
            str(snapshot),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
        check=True,
    )
    data = as_dict(as_dict(parse_json(completed.stdout))["data"])
    rows = [as_dict(row) for row in as_list(data["rows"])]
    assert [row["slug"] for row in rows] == ["model-high", "model-low"]
    assert rows[0]["total_cost_usd"] == 2.8
    assert rows[1]["total_cost_usd"] is None
    assert rows[0]["pricing_snapshot_hash"]
    assert rows[0]["source_url"] == fixture.resolve().as_uri()
    assert rows[1]["cache_pricing"] == "input_rate_fallback"


def test_free_api_rejects_inconsistent_pagination() -> None:
    bad = json.dumps(
        {
            "tier": "free",
            "intelligence_index_version": 5,
            "pagination": {"page": 1, "total_pages": 1, "has_more": True},
            "data": [],
        }
    )
    with (
        patch.object(
            rsc,
            "fetch_models",
            return_value=rsc.FetchResult(bad, 200, {}, "2026-01-01"),
        ),
        pytest.raises(rsc.ExtractionError, match="pagination"),
    ):
        _ = rsc.fetch_all_models("key")


def test_free_api_rejects_repeated_model_across_pages() -> None:
    responses = [
        rsc.FetchResult(
            json.dumps(
                {
                    "tier": "free",
                    "intelligence_index_version": 5,
                    "pagination": {
                        "page": page,
                        "total_pages": 2,
                        "has_more": page == 1,
                    },
                    "data": [{"slug": "repeated-model"}],
                }
            ),
            200,
            {},
            "2026-01-01T00:00:00+00:00",
        )
        for page in (1, 2)
    ]
    with (
        patch.object(rsc, "fetch_models", side_effect=responses),
        pytest.raises(rsc.ExtractionError, match="Duplicate model slug"),
    ):
        _ = rsc.fetch_all_models("key")


def test_fetch_uses_advertised_manifest_despite_valid_partial_rows(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    host = {"slug": "provider", "name": "Provider"}
    models = [{"slug": f"model-{index}", "name": f"Model {index}"} for index in (1, 2)]
    rows: list[object] = [
        {"host": host, "model": model, "pricing": {"price1mInputTokens": 1}}
        for model in models
    ]
    page = "0:" + json.dumps(
        {
            "models": models,
            "hosts": [host],
            "rows": rows[:1],
            "manifest": {"path": "/manifest.bin", "key": "00" * 32},
        }
    )
    official = json.dumps({"status": 200, "prompt_options": {}, "data": []})
    snapshot = tmp_path / "snapshot.json"
    with (
        patch.object(cli, "_required_api_key", return_value="fixture-key"),
        patch.object(
            cli,
            "fetch_rsc",
            return_value=rsc.FetchResult(page, 200, {}, "2026-01-01T00:00:00+00:00"),
        ),
        patch.object(
            cli,
            "fetch_all_models",
            return_value=rsc.FetchResult(
                official, 200, {}, "2026-01-01T00:00:00+00:00"
            ),
        ),
        patch.object(
            cli,
            "fetch_provider_manifest",
            return_value=(rows, {"sha256": "manifest-digest"}),
        ),
    ):
        assert (
            cli.main(
                [
                    "fetch",
                    "--cache-dir",
                    str(tmp_path / "cache"),
                    "--output-json",
                    str(snapshot),
                    "--output-endpoints",
                    str(tmp_path / "endpoints.txt"),
                    "--output-url",
                    str(tmp_path / "url.txt"),
                    "--min-endpoints",
                    "1",
                    "--min-providers",
                    "1",
                ]
            )
            == 0
        )
    _ = capsys.readouterr()
    payload = as_dict(parse_json(snapshot.read_text(encoding="utf-8")))
    endpoints = [as_dict(row) for row in as_list(payload["hosts_models"])]
    assert {row["model_slug"] for row in endpoints} == {"model-1", "model-2"}
    sources = as_dict(as_dict(payload["meta"])["sources"])
    assert as_dict(sources["provider_manifest"])["sha256"] == "manifest-digest"


def _release_row(label: str, release: str, *, reasoning: bool) -> dict[str, object]:
    return {
        "id": label,
        "label": label,
        "host": {"slug": "host", "name": "Host"},
        "model": {"release": {"slug": release}, "reasoningModel": reasoning},
        "pricing": {"price1mInputTokens": 4, "cacheHitPrice": 0.2},
        "performance": {"outputSpeed": 125.0, "timeToFirstToken": 9.9},
        "features": {"contextWindowTokens": 1000},
    }


def test_release_rows_resolve_only_unique_variants() -> None:
    official: list[dict[str, object]] = [
        {"slug": "nova-2", "name": "Nova 2 (Max, Default Fallback)"},
        {"slug": "nova-2-low", "name": "Nova 2 (Low, Default Fallback)"},
        {"slug": "nova-2-pro", "name": "Nova 2 Pro (Low)"},
        {"slug": "kimi", "name": "Kimi (Reasoning)"},
        {"slug": "kimi-non-reasoning", "name": "Kimi (Non-reasoning)"},
    ]
    rows: list[object] = [
        _release_row("Nova 2 (low) (FP8)", "nova-2", reasoning=True),
        _release_row("Kimi", "kimi", reasoning=False),
        _release_row("Nova 2 (high)", "nova-2", reasoning=True),
        _release_row("Nova 2", "nova-2", reasoning=True),
    ]
    resolved = rsc.resolve_release_rows(rows, official)
    assert resolved is not None
    sections, unresolved = resolved
    models, hosts, endpoints = rsc.extract_lists([("provider_manifest", sections)])
    assert {row["slug"] for row in endpoints} == {
        "host_nova-2-low",
        "host_kimi-non-reasoning",
    }
    assert unresolved == ["Nova 2 (high)", "Nova 2"]
    assert [host["slug"] for host in hosts] == ["host"]
    nova = next(row for row in endpoints if row["slug"] == "host_nova-2-low")
    assert as_dict(nova["timescaleData"])["median_output_speed"] == 125.0
    assert nova["price_1m_cached_input_tokens"] == 0.2
    raw = as_dict(models[0]["raw_fields"])
    assert raw["effort"] == {"slug": "low", "label": "low"}


def test_release_rows_leave_variant_rows_to_the_existing_parser() -> None:
    rows: list[object] = [
        {"host": {"slug": "host"}, "model": {"slug": "model-1"}, "label": "Model"}
    ]
    assert rsc.resolve_release_rows(rows, []) is None
