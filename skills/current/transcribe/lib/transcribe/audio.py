"""Decode any audio or video file with ffmpeg."""

import subprocess
from typing import TYPE_CHECKING

from .errors import MissingToolError, TranscribeError, UsageError

if TYPE_CHECKING:
    from pathlib import Path

RATE = 16_000
_SAMPLE_BYTES = 4


def _ffmpeg(*args: str, name: str, data: bytes | None = None) -> bytes:
    try:
        done = subprocess.run(
            ["ffmpeg", "-v", "error", *args, "-"],
            input=data,
            stdin=subprocess.DEVNULL if data is None else None,
            capture_output=True,
            check=False,
        )
    except FileNotFoundError as err:
        raise MissingToolError("ffmpeg is not installed") from err
    if done.returncode != 0:
        reason = done.stderr.decode("utf-8", "replace").strip().splitlines()
        raise TranscribeError(f"cannot convert {name}: {reason[-1] if reason else ''}")
    return done.stdout


def samples(source: Path) -> bytes:
    """Return the first audio track as mono 16 kHz float32 samples."""
    if not source.is_file():
        raise UsageError(f"no such file: {source}")
    track = ("-map", "0:a:0", "-ac", "1", "-ar", str(RATE), "-f", "f32le")
    pcm = _ffmpeg("-i", str(source.resolve()), *track, name=str(source))
    if not pcm:
        raise TranscribeError(f"{source} has an empty audio track")
    return pcm


def seconds(pcm: bytes) -> float:
    """Return the length of decoded samples."""
    return len(pcm) / _SAMPLE_BYTES / RATE


def upload_copy(pcm: bytes) -> bytes:
    """Return a small Opus copy of decoded samples, which carry no metadata."""
    raw = ("-f", "f32le", "-ar", str(RATE), "-ac", "1", "-i", "pipe:0")
    encoder = ("-c:a", "libopus", "-b:a", "24k", "-application", "voip", "-f", "ogg")
    return _ffmpeg(*raw, *encoder, name="the audio for upload", data=pcm)
