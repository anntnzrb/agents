"""Probe, decode, and tag media files with ffmpeg and mutagen."""

import json
import shutil
import subprocess
from dataclasses import dataclass
from typing import TYPE_CHECKING, Protocol, cast

from mutagen.flac import FLAC
from mutagen.mp4 import MP4

from .errors import MissingToolError, OrfeoError, UsageError

if TYPE_CHECKING:
    from collections.abc import Sequence
    from pathlib import Path

type Json = bool | int | float | str | list[Json] | dict[str, Json] | None

SAMPLE_RATE = 44_100
# These describe the original release, so a derived file must not claim them.
_IDENTITY_TAGS = ("isrc", "tidal_", "musicbrainz_", "acoustid_", "spotify_")
# Ogg containers keep their tags on the audio stream, not on the file.
_STREAM_TAG_SUFFIXES = frozenset({".ogg", ".opus", ".oga"})


class Picture(Protocol):
    """An embedded picture, such as a cover."""

    data: bytes


class FlacFile(Protocol):
    """The part of mutagen's untyped FLAC class that Orfeo uses."""

    tags: list[tuple[str, str]] | None
    pictures: list[Picture]

    def add_tags(self) -> None:
        """Create an empty tag block."""
        ...

    def add_picture(self, picture: Picture) -> None:
        """Embed one picture."""
        ...

    def save(self) -> None:
        """Write the changes to disk."""
        ...


class Mp4File(Protocol):
    """The part of mutagen's untyped MP4 class that Orfeo uses."""

    def __setitem__(self, key: str, value: list[int]) -> None:
        """Set one atom."""
        ...

    def save(self) -> None:
        """Write the changes to disk."""
        ...


@dataclass(frozen=True, slots=True, kw_only=True)
class Probe:
    """Facts that ffprobe reports about one media file."""

    container: str
    codec: str
    duration_s: float
    sample_rate_hz: int
    channels: int
    bit_depth: int | None
    bit_rate: int | None
    has_video: bool
    tags: dict[str, str]


@dataclass(frozen=True, slots=True, kw_only=True)
class Tags:
    """Tags and pictures of a source file, in Vorbis comment form."""

    items: tuple[tuple[str, str], ...]
    pictures: tuple[Picture, ...]

    def first(self, *names: str) -> str:
        """Return the first nonempty value among the named tags."""
        for name in names:
            for key, value in self.items:
                if key.lower() == name and value.strip():
                    return value.strip()
        return ""


def run_tool(tool: str, args: Sequence[str]) -> str:
    """Run an external tool and return its stdout."""
    executable = shutil.which(tool)
    if executable is None:
        raise MissingToolError(f"{tool} is not on PATH; install ffmpeg")
    result = subprocess.run(
        [executable, *args],
        check=False,
        capture_output=True,
        encoding="utf-8",
        errors="replace",
    )
    if result.returncode != 0:
        detail = result.stderr.strip().splitlines()
        raise OrfeoError(f"{tool} failed: {detail[-1] if detail else 'no output'}")
    return result.stdout


def ffmpeg(*args: str) -> None:
    """Run ffmpeg quietly and never overwrite an existing file."""
    _ = run_tool("ffmpeg", ["-v", "error", "-nostdin", "-n", *args])


def require_file(path: Path) -> Path:
    """Return the resolved path of an existing file."""
    if not path.is_file():
        raise UsageError(f"not a file: {path}")
    return path.resolve()


def _table(value: Json) -> dict[str, Json]:
    return value if isinstance(value, dict) else {}


def _rows(value: Json) -> list[dict[str, Json]]:
    return [_table(item) for item in value] if isinstance(value, list) else []


def _number(value: Json) -> float:
    try:
        return float(value) if isinstance(value, str | int | float) else 0.0
    except ValueError:
        return 0.0


def _tag_table(value: Json) -> dict[str, str]:
    return {key.lower(): str(item) for key, item in _table(value).items()}


def probe(path: Path) -> Probe:
    """Read the container, first audio stream, and tags of a media file."""
    raw = run_tool(
        "ffprobe",
        ["-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)],
    )
    data = _table(cast("Json", json.loads(raw)))
    streams = _rows(data.get("streams"))
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if audio is None:
        raise UsageError(f"no audio stream: {path}")
    container = _table(data.get("format"))
    video = any(
        s.get("codec_type") == "video"
        and not _table(s.get("disposition")).get("attached_pic")
        for s in streams
    )
    depth = _number(audio.get("bits_per_raw_sample")) or _number(
        audio.get("bits_per_sample")
    )
    return Probe(
        container=str(container.get("format_name", "")),
        codec=str(audio.get("codec_name", "")),
        duration_s=_number(container.get("duration")),
        sample_rate_hz=int(_number(audio.get("sample_rate"))),
        channels=int(_number(audio.get("channels"))),
        bit_depth=int(depth) or None,
        bit_rate=int(_number(container.get("bit_rate"))) or None,
        has_video=video,
        tags=_tag_table(container.get("tags")) | _tag_table(audio.get("tags")),
    )


def open_flac(path: Path) -> FlacFile:
    """Open a FLAC file for reading or writing tags."""
    return cast("FlacFile", cast("object", FLAC(str(path))))


def read_tags(source: Path, scratch: Path) -> Tags:
    """Read tags and pictures from any media file.

    FLAC is read directly. Other formats go through a short FLAC copy, so that
    ffmpeg maps their tag names to Vorbis comments.
    """
    flac = source
    if source.suffix.lower() != ".flac":
        flac = scratch / "tags.flac"
        flac.unlink(missing_ok=True)
        origin = "0:s:a:0" if source.suffix.lower() in _STREAM_TAG_SUFFIXES else "0"
        ffmpeg(
            *("-i", str(source), "-t", "0.1"),
            *("-map", "0:a:0", "-map", "0:v?", "-map", "-0:V?"),
            *("-map_metadata", origin, "-c:v", "copy"),
            *("-disposition:v", "attached_pic", str(flac)),
        )
    opened = open_flac(flac)
    return Tags(items=tuple(opened.tags or ()), pictures=tuple(opened.pictures))


def write_tags(path: Path, source: Tags, changes: dict[str, str]) -> None:
    """Copy source tags and pictures onto a derived FLAC and apply changes."""
    replaced = {key.lower() for key in changes}
    kept = [
        (key, value)
        for key, value in source.items
        if not key.lower().startswith(_IDENTITY_TAGS) and key.lower() not in replaced
    ]
    flac = open_flac(path)
    if flac.tags is None:
        flac.add_tags()
    if flac.tags is None:
        raise OrfeoError(f"cannot create tags: {path}")
    flac.tags[:] = [*kept, *changes.items()]
    for picture in source.pictures:
        flac.add_picture(picture)
    flac.save()


def write_advisory(path: Path, value: int) -> None:
    """Set the explicit-content mark of an M4A, which ffmpeg does not write."""
    file = cast("Mp4File", cast("object", MP4(str(path))))
    file["rtng"] = [value]
    file.save()


def publish(source: Path, target: Path) -> Path:
    """Move a finished file into place without replacing anything."""
    if target.exists():
        raise UsageError(f"already exists: {target}")
    target.parent.mkdir(parents=True, exist_ok=True)
    return source.move(target)
