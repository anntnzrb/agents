"""Timed text that two engines can be compared by."""

from dataclasses import dataclass

_MINUTE = 60
_HOUR = 3600


@dataclass(frozen=True, slots=True)
class Line:
    """Text that starts at a second of the recording."""

    start: float
    text: str


def clock(seconds: float) -> str:
    """Format a position as `1:05` or `1:02:03`."""
    whole = int(seconds)
    if whole >= _HOUR:
        return f"{whole // _HOUR}:{whole // _MINUTE % _MINUTE:02}:{whole % _MINUTE:02}"
    return f"{whole // _MINUTE}:{whole % _MINUTE:02}"


def paragraphs(lines: list[Line], span: float = 30) -> list[Line]:
    """Join short lines until a paragraph covers about `span` seconds."""
    joined: list[Line] = []
    for line in lines:
        text = line.text.strip()
        if not text:
            continue
        if joined and line.start - joined[-1].start < span:
            joined[-1] = Line(joined[-1].start, f"{joined[-1].text} {text}")
        else:
            joined.append(Line(line.start, text))
    return joined


def render(engine: str, lines: list[Line]) -> str:
    """Return one engine's draft as a Markdown section."""
    body = [f"[{clock(line.start)}] {line.text}" for line in paragraphs(lines)]
    return "\n\n".join([f"## {engine}", *(body or ["(no speech found)"])]) + "\n"
