# Copyright (c) 2026 agents-sync. SPDX-License-Identifier: AGPL-3.0-or-later
"""Regression tests for benchmark aggregation contracts."""

import json
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Final, cast

from scripts.aggregate_benchmark import (
    DELTA_UNAVAILABLE,
    BenchmarkData,
    DeltaSummary,
    RunResult,
    aggregate_results,
    generate_benchmark,
    generate_markdown,
)

if TYPE_CHECKING:
    import pytest

SKILL_DIR: Final[Path] = Path(__file__).resolve().parents[1]
EXPECTED_RUNS_PER_CONFIGURATION: Final[int] = 2
EXPECTED_TOKENS: Final[int] = 1234
EXPECTED_DURATION: Final[float] = 12.0
EXPECTED_WARNING_COUNT: Final[int] = 2


@dataclass(frozen=True, slots=True, kw_only=True)
class RunFixture:
    """Options for one minimal benchmark run fixture."""

    eval_name: str = "eval-1"
    config: str = "with_skill"
    run_number: int = 1
    pass_rate: float = 0.9
    duration: float = 10.0
    output_chars: int = 0
    expectations: list[dict[str, object]] | None = None
    timing: dict[str, object] | None = None


def write_json(path: Path, payload: object) -> None:
    """Write one JSON fixture file, creating its parent directories."""
    path.parent.mkdir(parents=True, exist_ok=True)
    _ = path.write_text(json.dumps(payload), encoding="utf-8")


def write_run(benchmark_dir: Path, fixture: RunFixture) -> Path:
    """Write one minimal run directory below a benchmark root."""
    run_dir = (
        benchmark_dir / fixture.eval_name / fixture.config / f"run-{fixture.run_number}"
    )
    expectations = fixture.expectations
    if expectations is None:
        expectations = [
            {"text": "The output exists", "passed": True, "evidence": "fixture"}
        ]
    grading: dict[str, object] = {
        "expectations": expectations,
        "summary": {
            "passed": 0,
            "failed": 0,
            "total": 0,
            "pass_rate": fixture.pass_rate,
        },
        "execution_metrics": {
            "total_tool_calls": 0,
            "errors_encountered": 0,
            "output_chars": fixture.output_chars,
        },
        "timing": {"total_duration_seconds": fixture.duration},
    }
    write_json(run_dir / "grading.json", grading)
    if fixture.timing is not None:
        write_json(run_dir / "timing.json", fixture.timing)
    return run_dir


def run_result(pass_rate: float) -> RunResult:
    """Build one in-memory run result with only the pass rate varying."""
    return {
        "eval_id": 1,
        "run_number": 1,
        "pass_rate": pass_rate,
        "passed": 0,
        "failed": 0,
        "total": 0,
        "time_seconds": 10.0,
        "tokens": 100,
        "tool_calls": 0,
        "errors": 0,
        "expectations": [],
        "notes": [],
    }


def first_run_result(benchmark: BenchmarkData) -> dict[str, object]:
    """Return the nested result object from the first benchmark row."""
    return cast("dict[str, object]", benchmark["runs"][0]["result"])


def test_skill_configuration_is_primary_in_summary_delta_and_markdown(
    tmp_path: Path,
) -> None:
    """The improved configuration is first and delta is primary minus baseline."""
    _ = write_run(tmp_path, RunFixture(config="old_skill", pass_rate=0.4))
    _ = write_run(tmp_path, RunFixture(config="with_skill", pass_rate=0.9))

    benchmark = generate_benchmark(tmp_path)
    run_summary = benchmark["run_summary"]

    assert list(run_summary)[:2] == ["with_skill", "old_skill"]
    delta = cast("DeltaSummary", run_summary["delta"])
    assert delta == {"pass_rate": "+0.50", "time_seconds": "+0.0", "tokens": "+0"}
    assert "| Metric | With Skill | Old Skill | Delta |" in generate_markdown(benchmark)


def test_new_skill_is_primary_even_when_baseline_is_inserted_first() -> None:
    """The new_skill/old_skill naming pair keeps the same delta orientation."""
    summary = aggregate_results(
        {
            "old_skill": [run_result(0.4)],
            "new_skill": [run_result(0.9)],
        }
    )

    assert list(summary)[:2] == ["new_skill", "old_skill"]
    delta = cast("DeltaSummary", summary["delta"])
    assert delta == {"pass_rate": "+0.50", "time_seconds": "+0.0", "tokens": "+0"}


def test_runs_per_configuration_is_the_maximum_observed_run_count(
    tmp_path: Path,
) -> None:
    """The metadata reflects the deepest repeated config/eval pair, not a constant."""
    _ = write_run(tmp_path, RunFixture(config="with_skill", run_number=1))
    _ = write_run(tmp_path, RunFixture(config="with_skill", run_number=2))
    _ = write_run(tmp_path, RunFixture(config="without_skill", run_number=1))

    benchmark = generate_benchmark(tmp_path)

    assert (
        benchmark["metadata"]["runs_per_configuration"]
        == EXPECTED_RUNS_PER_CONFIGURATION
    )


def test_timing_json_supplies_tokens_even_when_grading_has_duration(
    tmp_path: Path,
) -> None:
    """timing.json is authoritative for tokens while grading keeps its duration."""
    _ = write_run(
        tmp_path,
        RunFixture(
            duration=12.0,
            output_chars=9999,
            timing={"total_duration_seconds": 99.0, "total_tokens": 1234},
        ),
    )

    result = first_run_result(generate_benchmark(tmp_path))

    assert result["tokens"] == EXPECTED_TOKENS
    assert result["time_seconds"] == EXPECTED_DURATION


def test_output_chars_are_never_reported_as_tokens(tmp_path: Path) -> None:
    """Unknown token usage stays zero instead of being invented from output size."""
    _ = write_run(tmp_path, RunFixture(output_chars=9999))

    result = first_run_result(generate_benchmark(tmp_path))

    assert result["tokens"] == 0


def test_expectation_warning_requires_exactly_the_viewer_contract_keys(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Missing evidence and extra keys both make an expectation non-contractual."""
    _ = write_run(
        tmp_path,
        RunFixture(
            expectations=[
                {"text": "Valid", "passed": True, "evidence": "present"},
                {"text": "Missing evidence", "passed": True},
                {
                    "text": "Extra key",
                    "passed": True,
                    "evidence": "present",
                    "extra": "not in schema",
                },
            ]
        ),
    )

    _ = generate_benchmark(tmp_path)

    output = capsys.readouterr().out
    assert output.count("Warning: expectation in") == EXPECTED_WARNING_COUNT


def test_eval_workflow_documents_run_numbered_output_layout() -> None:
    """The workflow tells executors to write inside config/run-N directories."""
    text = (SKILL_DIR / "references" / "eval-workflow.md").read_text(encoding="utf-8")

    assert "eval-<ID>/with_skill/run-1/outputs/" in text
    assert "eval-<ID>/with_skill/outputs/" not in text


def test_schemas_document_improvement_configuration_labels() -> None:
    """The benchmark schema names both supported configuration label pairs."""
    text = (SKILL_DIR / "references" / "schemas.md").read_text(encoding="utf-8")

    assert '"new_skill"' in text
    assert '"old_skill"' in text


def test_delta_is_unavailable_without_a_baseline() -> None:
    """A lone primary configuration has no comparison to subtract from."""
    summary = aggregate_results(
        {"with_skill": [run_result(0.9)], "new_skill": [run_result(0.4)]}
    )
    assert summary["delta"] == DeltaSummary(
        pass_rate=DELTA_UNAVAILABLE,
        time_seconds=DELTA_UNAVAILABLE,
        tokens=DELTA_UNAVAILABLE,
    )


def test_undecodable_timing_file_keeps_grading_timing(tmp_path: Path) -> None:
    """A corrupt optional timing.json falls back like malformed JSON."""
    run_dir = write_run(tmp_path, RunFixture())
    _ = (run_dir / "timing.json").write_bytes(b"\xff")
    result = first_run_result(generate_benchmark(tmp_path))
    assert result["time_seconds"] == RunFixture().duration
    assert result["tokens"] == 0


def test_boolean_token_count_is_not_a_number(tmp_path: Path) -> None:
    """JSON true is not a token count."""
    _ = write_run(tmp_path, RunFixture(timing={"total_tokens": True}))
    assert first_run_result(generate_benchmark(tmp_path))["tokens"] == 0


def test_non_object_expectations_warn(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Every expectation entry that is not a three-key object is flagged."""
    expectations = cast("list[dict[str, object]]", [None, "oops"])
    _ = write_run(tmp_path, RunFixture(expectations=expectations))
    _ = generate_benchmark(tmp_path)
    assert capsys.readouterr().out.count("must use exactly") == EXPECTED_WARNING_COUNT


def test_files_named_like_eval_directories_are_ignored(tmp_path: Path) -> None:
    """A note file beside eval directories does not crash discovery."""
    _ = write_run(tmp_path, RunFixture())
    _ = (tmp_path / "eval-notes.md").write_text("notes\n", encoding="utf-8")
    assert len(generate_benchmark(tmp_path)["runs"]) == 1
