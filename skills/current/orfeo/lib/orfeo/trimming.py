"""Cut a time range out of an audio or video file."""

from typing import TYPE_CHECKING

from .errors import UsageError
from .media import ffmpeg, probe, publish, require_file
from .naming import time_label

if TYPE_CHECKING:
    from pathlib import Path

_LOSSLESS_SUFFIXES = frozenset({".flac", ".wav", ".aif", ".aiff"})


def _codec_args(suffix: str, *, video: bool, copy: bool) -> list[str]:
    """Choose codecs: exact cuts for video and lossless audio, copies otherwise."""
    if copy or (not video and suffix not in _LOSSLESS_SUFFIXES):
        return ["-c", "copy"]
    if not video:
        return ["-c:v", "copy"]
    if suffix == ".webm":
        encoder = ["-c:v", "libvpx-vp9", "-crf", "24", "-b:v", "0"]
        return [*encoder, "-c:a", "libopus", "-b:a", "192k"]
    encoder = ["-c:v", "libx264", "-crf", "18", "-preset", "medium"]
    return [*encoder, "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "320k"]


def trim(  # noqa: PLR0913 - keyword-only options of one command
    path: Path,
    scratch: Path,
    *,
    start: float,
    end: float | None,
    copy: bool,
    out: Path | None,
) -> Path:
    """Write the range from start to end next to the source and return its path."""
    source = require_file(path)
    facts = probe(source)
    stop = facts.duration_s if end is None else end
    if not 0 <= start < stop <= facts.duration_s + 0.05:
        raise UsageError(
            f"range {start:g}-{stop:g}s is outside 0-{facts.duration_s:g}s"
        )
    label = f"{time_label(start)}-{time_label(stop)}"
    target = out or source.with_name(f"{source.stem} [{label}]{source.suffix}")
    if target.exists():
        raise UsageError(f"already exists: {target}")
    suffix = target.suffix.lower()
    if suffix != source.suffix.lower():
        raise UsageError(f"--out must keep the {source.suffix} extension")
    streams = ["-map", "0:v?", "-map", "0:a"]
    if facts.has_video:
        streams = ["-map", "0:V:0", "-map", "0:a"]
    work = scratch / f"trim{suffix}"
    ffmpeg(
        *("-ss", f"{start:.6f}", "-i", str(source), "-t", f"{stop - start:.6f}"),
        *streams,
        *("-map_metadata", "0"),
        *_codec_args(suffix, video=facts.has_video, copy=copy),
        str(work),
    )
    return publish(work, target)
