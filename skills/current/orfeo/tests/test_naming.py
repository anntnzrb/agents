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

