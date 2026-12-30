"""Decode real files with ffmpeg."""

import subprocess
from typing import TYPE_CHECKING

import pytest

from lib.transcribe.audio import samples, seconds, upload_copy
from lib.transcribe.errors import TranscribeError, UsageError

from .helpers import make_audio

if TYPE_CHECKING:
    from pathlib import Path


@pytest.mark.parametrize("suffix", ["opus", "mp3", "m4a", "wav", "flac"])
def test_every_format_becomes_mono_samples(tmp_path: Path, suffix: str) -> None:
    """The models need 16 kHz mono, whatever the source is."""
    pcm = samples(make_audio(tmp_path / f"note.{suffix}"))
    assert seconds(pcm) == pytest.approx(2, abs=0.15)


def test_a_video_uses_its_audio_track(tmp_path: Path) -> None:
    """Pictures are ignored."""
    video = tmp_path / "clip.mp4"
    _ = subprocess.run(
        [
            *("ffmpeg", "-v", "error"),
            *("-f", "lavfi", "-i", "color=size=64x64:duration=2"),
            *("-f", "lavfi", "-i", "sine=duration=2", "-shortest", str(video)),
        ],
        check=True,
    )
    assert seconds(samples(video)) == pytest.approx(2, abs=0.15)


def test_the_upload_has_no_tags(tmp_path: Path) -> None:
    """Titles and other tags stay on this computer."""
    source = make_audio(tmp_path / "note.mp3")
    assert b"Private title" in source.read_bytes()
    upload = upload_copy(samples(source))
    assert upload.startswith(b"OggS")
    assert b"Private title" not in upload


def test_unreadable_input_is_an_error(tmp_path: Path) -> None:
    """A missing file is a usage error, and a broken one a runtime error."""
    with pytest.raises(UsageError):
        _ = samples(tmp_path / "missing.opus")
    broken = tmp_path / "broken.opus"
    _ = broken.write_text("not audio", encoding="utf-8")
    with pytest.raises(TranscribeError):
        _ = samples(broken)
