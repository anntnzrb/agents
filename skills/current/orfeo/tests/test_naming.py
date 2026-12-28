"""Test file names, titles, and time parsing."""

import pytest

from lib.orfeo.naming import parse_time, slug, time_label, version_title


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
    [
        ("AC/DC: Don't Stop!", "ac-dc-dont-stop"),
        ("Canción Ñandú", "cancion-nandu"),
        ("がんばれ Привет", "がんばれ-привет"),
        ("Drums -6 dB", "drums-minus-6-db"),
        ("Drums +3 dB", "drums-plus-3-db"),
        ("CON", "file-con"),
        ("???", "untitled"),
    ],
)
def test_slug(text: str, expected: str) -> None:
    """Names are lowercase and valid on every system."""
    assert slug(text) == expected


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
