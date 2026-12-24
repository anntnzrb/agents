"""The variant catalog and the reviewed metric guide."""

import io
import json

import pytest

from artificial_analysis import cli
from artificial_analysis.catalog import describe_catalog, load_guide
from artificial_analysis.contracts import as_dict, as_list, parse_json
from artificial_analysis.rsc import FetchResult
from pages import Row, component, page_text, rows_of, run_cli

CATALOG_ROWS: list[Row] = [
    {
        "slug": "nova-low",
        "name": "Nova (low)",
        "release": {"slug": "nova", "name": "Nova"},
        "effort": {"slug": "low", "label": "low", "level": 20},
        "isReasoning": True,
        "healthbench": 0.0,
        "gdpval": None,
        "morningbrief": None,
        "cost": {"total": 2, "tasks": [{"slug": "scicode", "usd": 1}]},
    },
    {
        "slug": "nova-high",
        "name": "Nova (high)",
        "release": {"slug": "nova", "name": "Nova"},
        "effort": {"slug": "high", "label": "high", "level": 40},
        "isReasoning": True,
        "healthbench": 0.5,
        "gdpval": 1200,
        "morningbrief": None,
        "cost": {"total": 3, "cached": 1},
    },
]


@pytest.fixture
def live_site(monkeypatch: pytest.MonkeyPatch) -> dict[str, str]:
    """Serve pages from memory; a missing page fails like the network."""
    pages = {
        "https://artificialanalysis.ai/models": page_text(
            {"manifest": {"path": "/data/x.txt", "key": "aa"}, "initialModels": []}
        ),
        "https://artificialanalysis.ai/evaluations": page_text(
            {
                "evaluations": [
                    {
                        "href": "/evaluations/healthbench",
                        "name": "HealthBench",
                        "summary": "Health conversations.",
                    },
                    {"href": "/evaluations/when2call", "name": "When2Call"},
                    {"href": "/evaluations/brand-new", "name": "Brand New"},
                ]
            }
        ),
    }

    def fetch_page(url: str, **_: object) -> FetchResult:
        if url not in pages:
            raise OSError("unavailable")
        return FetchResult(pages[url], 200, {}, "2026-01-01T00:00:00+00:00")

    def fetch_manifest(*_args: object, **_kwargs: object) -> tuple[list[Row], Row]:
        return CATALOG_ROWS, {"sha256": "abc", "population": "manifest_models"}

    monkeypatch.setattr(cli, "fetch_page", fetch_page)
    monkeypatch.setattr(cli, "fetch_manifest_models", fetch_manifest)
    return pages


def _main(capsys: pytest.CaptureFixture[str], *args: str) -> tuple[int, Row]:
    code = cli.main([*args, "--json-errors"])
    return code, as_dict(parse_json(capsys.readouterr().out))


@pytest.mark.usefixtures("live_site")
def test_metrics_returns_published_values_and_names_missing_ones(
    capsys: pytest.CaptureFixture[str],
) -> None:
    code, payload = _main(capsys, "metrics", "--select", "Nova:low")
    assert code == 0
    (row,) = rows_of(as_dict(payload["data"]))
    assert row["slug"] == "nova-low"
    assert row["effort_slug"] == "low"
    assert row["metrics"] == {
        "healthbench": 0.0,
        "cost.total": 2,
        "cost.tasks.scicode.usd": 1,
    }
    assert row["missing"] == ["cost.cached", "gdpval", "morningbrief"]


@pytest.mark.usefixtures("live_site")
def test_metrics_filters_by_key_and_rejects_unknown_input(
    capsys: pytest.CaptureFixture[str],
) -> None:
    _, payload = _main(capsys, "metrics", "--select", "nova", "--metric", "gdpval")
    rows = rows_of(as_dict(payload["data"]))
    assert [(row["metrics"], row["missing"]) for row in rows] == [
        ({}, ["gdpval"]),
        ({"gdpval": 1200}, []),
    ]
    for args in (["--select", "nova", "--metric", "typo"], ["--select", "nova:max"]):
        code, failure = _main(capsys, "metrics", *args)
        assert code == 2
        assert as_dict(failure["error"])["code"] == "usage_error"


@pytest.mark.usefixtures("live_site")
def test_catalog_reports_drift_and_unreadable_pages(
    capsys: pytest.CaptureFixture[str], live_site: dict[str, str]
) -> None:
    live_site["https://artificialanalysis.ai/evaluations/healthbench"] = page_text(
        component({"initialModels": [{"slug": "a", "rawScore": 1, "novelScore": 2}]})
    )
    code, payload = _main(capsys, "catalog", "--deep")
    assert code == 0
    data = as_dict(payload["data"])
    drift = as_dict(data["drift"])
    assert drift["new_evaluations"] == ["brand-new"]
    assert drift["new_metric_keys"] == ["cost"]
    pages = {str(page["slug"]): page for page in rows_of(data, "pages")}
    assert pages["healthbench"]["unknown_fields"] == ["novelScore"]
    assert pages["when2call"]["readable"] is False
    assert pages["when2call"]["error"] == "unavailable"


@pytest.mark.usefixtures("live_site")
@pytest.mark.parametrize("term", ["vague", "clarification"])
def test_search_finds_vague_request_metrics_with_limits(
    capsys: pytest.CaptureFixture[str], term: str
) -> None:
    _, payload = _main(capsys, "catalog", "--search", term)
    found = {
        str(row["slug"]): row
        for row in rows_of(as_dict(payload["data"]), "evaluations")
    }
    health = found["healthbench"]
    assert "Health conversations only" in str(health["limits"])
    assert "decision models" in str(found["when2call"]["limits"])
    assert health["matched_fields"] == ["slices.theme.context_seeking"]


def test_search_ranks_entries_that_match_more_words_first() -> None:
    listed: dict[str, Row] = {"x-new": {"name": "Tau legal", "keywords": []}}
    result = describe_catalog(load_guide(), listed, set(), search="tau legal")
    assert rows_of(result, "evaluations")[0]["slug"] == "x-new"


def test_guide_describes_every_entry() -> None:
    guide = load_guide()
    entries = as_dict(guide["evaluations"])
    assert entries
    for slug, value in entries.items():
        entry = as_dict(value)
        assert entry["measures"], slug
        assert str(entry["url"]).startswith("https://artificialanalysis.ai/"), slug
        assert set(as_dict(entry.get("field_notes"))) <= {
            str(field) for field in as_list(entry["fields"])
        }


@pytest.mark.usefixtures("live_site")
def test_rpc_serves_metrics_and_catalog() -> None:
    requests: list[Row] = [
        {"id": 1, "type": "metrics", "args": {"select": "nova:high"}},
        {"id": 2, "type": "catalog", "args": {"search": "vague"}},
        {"id": 3, "type": "metrics", "args": {}},
        {"id": 4, "type": "metrics", "args": {"select": ["nova", 1]}},
    ]
    output = io.StringIO()
    lines = "\n".join(json.dumps(request) for request in requests)
    assert cli.run_rpc(stdin=io.StringIO(lines), stdout=output) == 0
    responses = [as_dict(parse_json(line)) for line in output.getvalue().splitlines()]
    assert [response["success"] for response in responses] == [True, True, False, False]


def test_schema_lists_commands_and_error_codes() -> None:
    code, payload = run_cli("schema")
    assert code == 0
    data = as_dict(payload["data"])
    assert {"metrics", "catalog"} <= set(as_dict(data["commands"]))
    assert "extraction_error" in as_list(data["error_codes"])
