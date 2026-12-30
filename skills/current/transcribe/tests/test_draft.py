"""Format timed text."""

from lib.transcribe.draft import Line, clock, paragraphs, render


def test_clock() -> None:
    """Hours appear only when they exist."""
    assert [clock(5.9), clock(65), clock(3725)] == ["0:05", "1:05", "1:02:05"]


def test_paragraphs_join_short_lines() -> None:
    """A new paragraph starts about every 30 seconds, and empty lines vanish."""
    lines = [Line(0, " a "), Line(10, ""), Line(20, "b"), Line(31, "c")]
    assert paragraphs(lines) == [Line(0, "a b"), Line(31, "c")]


def test_silence_is_stated() -> None:
    """An empty draft must not look like a missing one."""
    assert render("cohere", []) == "## cohere\n\n(no speech found)\n"
