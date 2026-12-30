"""Score transcripts against references."""

from lib.transcribe.scoring import Score, align, normalize

NUMBERS = {"2": "dos", "20": "veinte", "2.6": "two point six"}


def words(text: str, language: str = "es") -> list[str]:
    """Normalize with a tiny number speller."""
    return normalize(text, language, lambda number, _: NUMBERS[number])


def test_formatting_is_not_an_error() -> None:
    """Accents, case, fillers, repeats, and digits are ignored."""
    assert words("Eh, ¿qué, qué pasó con las 2?") == words("que paso con las dos")
    assert words("Up 2.6%", "en") == words("up two point six percent", "en")


def test_each_kind_of_error() -> None:
    """One replaced, one missing, and one added word."""
    score = align(list("abcd"), list("axc"), excerpt=False)
    assert score == Score(errors=2, words=4, missing=1, added=0)
    assert score.rate == 50
    assert align(["a"], ["a", "b"], excerpt=False) == Score(1, 1, 0, 1)
    assert align(["a", "b"], [], excerpt=False) == Score(2, 2, 2, 0)


def test_an_excerpt_ignores_the_rest_of_the_reference() -> None:
    """A clip from the middle is compared with the matching passage only."""
    reference = [f"w{index}" for index in range(2000)]
    heard = reference[900:1000]
    assert align(reference, heard, excerpt=True) == Score(0, 100, 0, 0)
    assert align(reference, [*heard[:50], *heard[51:]], excerpt=True).missing == 1


def test_an_empty_total_has_no_rate() -> None:
    """Scenarios without finished clips do not divide by zero."""
    assert Score().rate == 0
