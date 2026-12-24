"""Every table on an evaluation page is listed and selectable."""

from pathlib import Path

import pytest

from artificial_analysis.contracts import as_dict, as_list
from artificial_analysis.rsc import extract_evaluation_manifest
from pages import Row, component, page_text, rows_of, run_cli


def _evaluate(tmp_path: Path, page: str, *args: str) -> Row:
    source = tmp_path / "page.rsc"
    _ = source.write_text(page, encoding="utf-8")
    code, payload = run_cli("evaluation", "--input", str(source), *args)
    assert code == 0, payload
    return as_dict(payload["data"])


@pytest.mark.parametrize(
    ("props", "field"),
    [
        (
            {
                "contestants": [
                    {
                        "contestantSlug": "a",
                        "name": "A",
                        "indexScore": 7,
                        "scores": {"when2callAccuracy": 0.5},
                    }
                ]
            },
            "scores.when2callAccuracy",
        ),
        ({"models": [{"slug": "a", "name": "A", "progressIndex": 7}]}, "progressIndex"),
        (
            {
                "initialModels": [
                    {"slug": "a", "judged": {"scores": {"direct": 1010.5}}}
                ]
            },
            "judged.scores.direct",
        ),
        (
            {"benchmarkRows": [{"displayLabel": "Agent - A", "indexScore": 7}]},
            "indexScore",
        ),
    ],
)
def test_pages_without_a_known_score_name_return_rows(
    tmp_path: Path, props: Row, field: str
) -> None:
    data = _evaluate(tmp_path, page_text(component(props)))
    assert len(rows_of(data)) == 1
    (table,) = rows_of(data, "tables")
    assert table["selected"] is True
    assert field in as_list(table["fields"])


def test_every_table_is_listed_and_selectable(tmp_path: Path) -> None:
    first = [{"slug": "a", "score": 1}, {"slug": "b", "score": 2}]
    second = [
        {"slug": "a", "score": 3, "slices": {"theme": {"context_seeking": 0.25}}},
        {"slug": "b", "score": 4, "slices": {"theme": {"context_seeking": None}}},
    ]
    page = page_text(
        component({"professional": component({"initialModels": first})}),
        component({"slug": "healthbench", "initialModels": second}),
    )

    data = _evaluate(tmp_path, page)
    assert [row["score"] for row in rows_of(data)] == [1, 2]
    tables = rows_of(data, "tables")
    assert [table["selected"] for table in tables] == [True, False]
    assert [table["row_count"] for table in tables] == [2, 2]
    assert "slices.theme.context_seeking" in as_list(tables[1]["fields"])

    chosen = _evaluate(tmp_path, page, "--table", "1")
    values = [
        as_dict(as_dict(row["slices"])["theme"])["context_seeking"]
        for row in rows_of(chosen)
    ]
    assert values == [0.25, None]


def test_missing_table_is_a_usage_error(tmp_path: Path) -> None:
    source = tmp_path / "page.rsc"
    _ = source.write_text(
        page_text({"rows": [{"slug": "a", "score": 1}]}), encoding="utf-8"
    )
    code, payload = run_cli("evaluation", "--input", str(source), "--table", "1")
    assert code == 2
    assert as_dict(payload["error"])["code"] == "usage_error"


def test_rows_stored_as_references_are_read(tmp_path: Path) -> None:
    page = page_text(
        component({"rows": [{"displayLabel": "Best", "indexScore": 9}]}),
        component(
            {
                "benchmarkRows": [
                    "$0:props:rows:0",
                    {
                        "displayLabel": "Other",
                        "indexScore": 5,
                        "model": "$0:props:rows:0:displayLabel",
                    },
                    "$5:props:rows:0",
                ]
            }
        ),
    )
    data = _evaluate(tmp_path, page)
    assert [row["displayLabel"] for row in rows_of(data)] == ["Best", "Other"]
    assert rows_of(data)[1]["model"] == "Best"
    assert rows_of(data, "tables")[1]["unreadable_rows"] == 1


def test_unreadable_page_is_named(tmp_path: Path) -> None:
    source = tmp_path / "empty.rsc"
    _ = source.write_text(
        page_text({"models": [{"slug": "a", "price1mInputTokens": 3}]}),
        encoding="utf-8",
    )
    code, payload = run_cli("evaluation", "--input", str(source))
    assert code == 2
    message = str(as_dict(payload["error"])["message"])
    assert "missing recognizable model rows" in message
    assert "empty.rsc" in message


def test_manifest_beside_models_wins_over_an_earlier_one() -> None:
    endpoints = {"manifest": {"path": "/data/endpoints.txt", "key": "aa"}}
    models: Row = {
        "manifest": {"path": "/data/models.txt", "key": "bb"},
        "initialModels": [],
    }
    assert extract_evaluation_manifest([("0", endpoints), ("1", models)]) == {
        "path": "/data/models.txt",
        "key": "bb",
    }
    assert extract_evaluation_manifest([("0", endpoints)]) == endpoints["manifest"]
