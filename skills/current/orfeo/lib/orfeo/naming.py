"""File names, version titles, and time labels."""

import re
import unicodedata
from typing import TYPE_CHECKING

from .errors import UsageError

if TYPE_CHECKING:
    from pathlib import Path

    from .media import Tags

_SEPARATORS = re.compile(r"[\W_]+")
_APOSTROPHES = re.compile(r"['\u2019]")
# A volume change keeps its direction in a file name.
_SIGN = re.compile(r"(?<=\s)[-+](?=\d)")
_SIGN_WORDS = {"-": "minus ", "+": "plus "}
_RESERVED = re.compile(r"(?i)^(con|prn|aux|nul|com\d|lpt\d)$")
_TRACK_NUMBER = re.compile(r"^\d{1,3}\s*[-.]\s+")
_TIME = re.compile(r"^(?:(?:(\d+):)?([0-5]?\d):)?(\d+(?:\.\d+)?)$")
_MINUTE = 60
_COMPILATIONS = frozenset({"various artists", "various", "va"})


def slug(text: str) -> str:
    """Return a portable file name part, such as `dont-stop` for `Don't Stop!`.

    Accents on Latin letters are dropped. Other alphabets keep their letters.
    """
    signed = _SIGN.sub(lambda match: _SIGN_WORDS[match[0]], text)
    letters: list[str] = []
    for letter in unicodedata.normalize("NFC", signed):
        plain = unicodedata.normalize("NFKD", letter)
        letters.append(plain[0] if plain[0].isascii() else letter)
    words = _APOSTROPHES.sub("", "".join(letters)).casefold()
    name = _SEPARATORS.sub("-", words).strip("-")
    if not name:
        return "untitled"
    return f"file-{name}" if _RESERVED.match(name) else name


def song_title(tags: Tags, source: Path) -> str:
    """Return the tagged title, or the file name without a track number."""
    return tags.first("title") or _TRACK_NUMBER.sub("", source.stem)


def song_artist(tags: Tags) -> str:
    """Return the album artist, or the song's artist on a compilation."""
    artist = tags.first("albumartist", "album_artist", "artist")
    if artist.casefold() in _COMPILATIONS:
        return tags.first("artist")
    return artist


def song_name(tags: Tags, source: Path, title: str | None = None) -> str:
    """Return the file name of a song, such as `artist-title`."""
    title = title or song_title(tags, source)
    artist = song_artist(tags)
    has_title = bool(tags.first("title"))
    return slug(f"{artist} {title}" if artist and has_title else title)


def version_title(title: str, version: str) -> str:
    """Append version information.

    The Apple Music Style Guide puts the first extra in parentheses and every
    further one in brackets.
    """
    return f"{title} [{version}]" if "(" in title else f"{title} ({version})"


def parse_time(text: str) -> float:
    """Parse `90`, `1:30`, or `1:02:03.5` as seconds."""
    match = _TIME.match(text.strip())
    if match is None:
        raise UsageError(f"invalid time {text!r}; use 90, 1:30, or 1:02:03.5")
    hours, minutes, seconds = match.groups(default="0")
    if ":" in text and float(seconds) >= _MINUTE:
        raise UsageError(f"invalid time {text!r}; seconds must be below 60")
    return int(hours) * _MINUTE**2 + int(minutes) * _MINUTE + float(seconds)


def time_label(seconds: float) -> str:
    """Format seconds for a file name, such as `1m30s` or `0m07.25s`."""
    minutes, rest = divmod(round(seconds, 3), _MINUTE)
    whole = f"{rest:06.3f}".rstrip("0").rstrip(".")
    return f"{int(minutes)}m{whole.zfill(2)}s"
