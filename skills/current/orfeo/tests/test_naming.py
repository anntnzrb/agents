"""Test file names, titles, and time parsing."""

import pytest

from lib.orfeo.naming import parse_time, safe_name, time_label, version_title


@pytest.mark.parametrize(
    ("title", "expected"),
    [
        ("Song", "Song (Instrumental)"),
        ("Song (feat. Guest)", "Song (feat. Guest) [Instrumental]"),
    ],
)
def test_version_title(title: str, expected: str) -> None:
    """The first extra goes in parentheses and the next one in brackets."""
    assert version_title(title, "Instrumental") == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [("AC/DC: Live?", "AC_DC_ Live_"), ("CON", "_CON"), ("Wait...", "Wait")],
)
def test_safe_name(text: str, expected: str) -> None:
    """Names are valid on Windows too."""
    assert safe_name(text) == expected


@pytest.mark.parametrize(
    ("text", "seconds", "label"),
    [
        ("90", 90, "1m30s"),
        ("1:30", 90, "1m30s"),
        ("1:02:03.5", 3723.5, "62m03.5s"),
        ("7.25", 7.25, "0m07.25s"),
    ],
)
def test_time(text: str, seconds: float, label: str) -> None:
    """Every accepted form parses, and labels keep fractions."""
    assert parse_time(text) == pytest.approx(seconds)
    assert time_label(seconds) == label
