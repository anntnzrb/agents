"""Count how many words of a transcript differ from a reference."""

import re
import unicodedata
from dataclasses import dataclass
from statistics import median
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Callable

    type Speller = Callable[[str, str], str]

_FILLERS = frozenset(
    [
        "eh",
        "e",
        "em",
        "ehm",
        "mm",
        "mhm",
        "este",
        "ah",
        "um",
        "uh",
        "ehh",
        "hmm",
        "mmm",
        "mhmm",
        "oh",
        "aha",
    ]
)
_SAME = {"un": "uno", "una": "uno", "okay": "ok", "pa": "para"}
_ANCHOR = 3
_BEFORE = 150
_AFTER = 250


@dataclass(frozen=True, slots=True)
class Score:
    """Errors against the matched part of the reference."""

    errors: int = 0
    words: int = 0
    missing: int = 0
    added: int = 0

    def __add__(self, other: Score) -> Score:
        """Add up clips."""
        return Score(
            self.errors + other.errors,
            self.words + other.words,
            self.missing + other.missing,
            self.added + other.added,
        )

    @property
    def rate(self) -> float:
        """Return the word error rate in percent."""
        return 100 * self.errors / self.words if self.words else 0.0


def normalize(text: str, language: str, spell: Speller) -> list[str]:
    """Reduce text to comparable words.

    Case, accents, punctuation, fillers, repeated words, and the choice between
    digits and number words say nothing about what an engine heard.
    """
    english = language == "en"
    text = text.lower().replace("\u2019", "'")
    text = re.sub(r"(\d),(\d{3})\b", r"\1\2", text)
    text = re.sub(r"(\d):00", r"\1", text)
    zero = r"\1 point zero" if english else r"\1 punto cero"
    text = re.sub(r"(\d)\.0\b", zero, text)
    text = text.replace("%", " percent " if english else " por ciento ")
    text = re.sub(r"\d+\.\d+|\d+", lambda m: f" {spell(m.group(), language)} ", text)
    letters = unicodedata.normalize("NFD", text).replace("'", "")
    text = "".join(c for c in letters if unicodedata.category(c) != "Mn")
    words: list[str] = []
    for raw in re.sub(r"[\W_]+", " ", text).split():
        word = _SAME.get(raw, raw)
        if word not in _FILLERS and (not words or words[-1] != word):
            words.append(word)
    return words


def _near(reference: list[str], heard: list[str]) -> list[str]:
    """Cut a long reference down to the passage around the clip."""
    places: dict[tuple[str, ...], list[int]] = {}
    for index in range(len(reference) - _ANCHOR + 1):
        key = tuple(reference[index : index + _ANCHOR])
        places.setdefault(key, []).append(index)
    offsets = [
        found[0] - index
        for index in range(len(heard) - _ANCHOR + 1)
        if len(found := places.get(tuple(heard[index : index + _ANCHOR]), [])) == 1
    ]
    if not offsets:
        return reference
    center = int(median(offsets))
    return reference[max(0, center - _BEFORE) : center + len(heard) + _AFTER]


def _rank(score: Score) -> tuple[int, int]:
    return score.errors, -score.words


def align(reference: list[str], heard: list[str], *, excerpt: bool) -> Score:
    """Compare two word lists with the fewest edits.

    With `excerpt`, the clip matches the best stretch of a longer reference, so
    reference words before and after it cost nothing.
    """
    if excerpt:
        reference = _near(reference, heard)
    row = [Score(count, 0, 0, count) for count in range(len(heard) + 1)]
    best = row[-1]
    for expected in reference:
        start = Score() if excerpt else row[0] + Score(1, 1, 1, 0)
        following = [start]
        for index, word in enumerate(heard, 1):
            following.append(
                min(
                    row[index - 1] + Score(int(expected != word), 1),
                    row[index] + Score(1, 1, 1, 0),
                    following[index - 1] + Score(1, 0, 0, 1),
                    key=_rank,
                )
            )
        row = following
        best = min(best, row[-1], key=_rank)
    return best if excerpt else row[-1]
