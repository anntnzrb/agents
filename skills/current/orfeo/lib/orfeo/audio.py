"""Read audio files and write the finished formats."""

from typing import TYPE_CHECKING, cast

import numpy as np
import soundfile as sf  # pyright: ignore[reportMissingTypeStubs]

from .media import SAMPLE_RATE, Tags, ffmpeg, write_advisory, write_tags

if TYPE_CHECKING:
    from pathlib import Path

    from numpy.typing import NDArray

    type Audio = NDArray[np.float32]

_STEP_16 = 1 / 32768


def read_audio(path: Path) -> Audio:
    """Read a file as float samples, one column per channel."""
    # soundfile leaves the array type partly unknown.
    return cast("Audio", sf.read(path, dtype="float32", always_2d=True)[0])


def write_audio(path: Path, audio: Audio, subtype: str) -> None:
    """Write samples without tags."""
    sf.write(path, audio, SAMPLE_RATE, subtype=subtype)


def peak(audio: Audio) -> float:
    """Return the largest absolute sample."""
    return float(cast("float", np.max(np.abs(audio), initial=0.0)))


def write_layer(path: Path, audio: Audio, tags: Tags, changes: dict[str, str]) -> None:
    """Write a tagged 16-bit FLAC, which can be mixed again without wear."""
    # Dither turns the rounding error into a faint, even noise.
    random = np.random.default_rng(0)
    noise = random.random(audio.shape, np.float32) - random.random(
        audio.shape, np.float32
    )
    dithered = (audio + noise * _STEP_16).astype(np.float32)
    write_audio(path, dithered, "PCM_16")
    write_tags(path, tags, changes)


def write_song(path: Path, audio: Audio, tags: Tags, changes: dict[str, str]) -> None:
    """Write a tagged M4A for listening."""
    master = path.with_suffix(".flac")
    write_audio(master, audio, "PCM_24")
    write_tags(master, tags, changes)
    advisory = changes.get("ITUNESADVISORY") or tags.first("itunesadvisory")
    ffmpeg(
        *("-i", str(master), "-map", "0:a", "-map", "0:v?"),
        *("-c:v", "copy", "-disposition:v", "attached_pic"),
        *("-c:a", "aac", "-b:a", "256k"),
        *("-movflags", "+faststart", str(path)),
    )
    if advisory.isdecimal():
        write_advisory(path, int(advisory))
