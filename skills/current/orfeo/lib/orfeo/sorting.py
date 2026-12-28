"""Put songs into their own cleanly named folders."""

from typing import TYPE_CHECKING

from .media import probe, publish, read_tags, require_file
from .naming import song_name

if TYPE_CHECKING:
    from pathlib import Path


def sorted_path(source: Path, scratch: Path) -> Path:
    """Return the path a song gets: `Artist - Title/Artist - Title.ext`."""
    _ = probe(source)
    name = song_name(read_tags(source, scratch), source)
    folder = source.parent if source.parent.name == name else source.parent / name
    return folder / f"{name}{source.suffix.lower()}"


def sort_song(path: Path, scratch: Path, *, dry_run: bool) -> Path:
    """Move one song to its sorted path and return that path."""
    source = require_file(path)
    target = sorted_path(source, scratch)
    if dry_run or target == source:
        return target
    return publish(source, target)
