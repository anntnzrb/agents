"""Run the CLI and create small real media files."""

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import TYPE_CHECKING, cast

if TYPE_CHECKING:
    from lib.orfeo.media import Json

ROOT = Path(__file__).resolve().parents[1]
TAGS = {
    "title": "Song",
    "artist": "Artist",
    "album": "Album",
    "track": "2",
    "isrc": "UKELY1700052",
    "itunesadvisory": "1",
}


def orfeo(*args: str, runs: Path | None = None) -> subprocess.CompletedProcess[str]:
    """Run the public command."""
    env = dict(os.environ)
    if runs is not None:
        env["ORFEO_RUNS_DIR"] = str(runs)
    return subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "cli.py"), *args],
        check=False,
        capture_output=True,
        encoding="utf-8",
        env=env,
    )


def ffmpeg(*args: str) -> None:
    """Run ffmpeg and fail the test on an error."""
    _ = subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True)


def make_song(
    path: Path,
    *,
    source: str = "sine=frequency=440:duration=4",
    tags: dict[str, str] | None = None,
) -> Path:
    """Create a tagged stereo file at 44.1 kHz."""
    values = TAGS if tags is None else tags
    pairs = [
        part
        for key, value in values.items()
        for part in ("-metadata", f"{key}={value}")
    ]
    ffmpeg("-f", "lavfi", "-i", source, "-ar", "44100", "-ac", "2", *pairs, str(path))
    return path


def make_video(path: Path) -> Path:
    """Create a four second video with a tone."""
    ffmpeg(
        *("-f", "lavfi", "-i", "testsrc=size=160x120:rate=25:duration=4"),
        *("-f", "lavfi", "-i", "sine=frequency=440:duration=4"),
        *("-metadata", "title=Clip", "-metadata", "artist=Artist"),
        *("-pix_fmt", "yuv420p", "-ac", "2", str(path)),
    )
    return path


def probe(path: Path) -> dict[str, Json]:
    """Return ffprobe's view of a file."""
    result = subprocess.run(
        [
            *("ffprobe", "-v", "error", "-show_format", "-show_streams"),
            *("-of", "json", str(path)),
        ],
        check=True,
        capture_output=True,
        encoding="utf-8",
    )
    return cast("dict[str, Json]", json.loads(result.stdout))


def seconds(path: Path) -> float:
    """Return the duration of a file."""
    container = cast("dict[str, str]", probe(path)["format"])
    return float(container["duration"])


def codecs(path: Path) -> list[str]:
    """Return the codec of every stream."""
    streams = cast("list[dict[str, str]]", probe(path)["streams"])
    return [stream["codec_name"] for stream in streams]
